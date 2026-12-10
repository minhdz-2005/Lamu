import { Client } from "pg";
import { connect } from "amqplib";
import type { PaymentConfig } from "../config";

export interface Readiness {
  check(): Promise<boolean>;
  close(): Promise<void>;
}
interface DatabaseProbe {
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
  on(event: "error", listener: () => void): unknown;
}
interface BrokerProbe {
  close(): Promise<void>;
  on(event: "error", listener: () => void): unknown;
}
interface ProbeDrivers {
  database(): DatabaseProbe;
  broker(signal: AbortSignal): Promise<BrokerProbe>;
}

export function createReadiness(
  config: PaymentConfig,
  drivers: ProbeDrivers = {
    database: () =>
      new Client({
        connectionString: config.databaseUrl,
        connectionTimeoutMillis: config.probeTimeoutMs,
        query_timeout: config.probeTimeoutMs,
        statement_timeout: config.probeTimeoutMs,
      }),
    broker: (signal) => {
      // amqplib forwards own socket options to net/tls; its types omit Node AbortSignal.
      const options = { timeout: config.probeTimeoutMs, signal };
      return connect(config.rabbitUrl, options);
    },
  },
): Readiness {
  let closed = false;
  const controllers = new Set<AbortController>();
  const active = new Set<Promise<boolean>>();
  const database = async (signal: AbortSignal) => {
    const client = drivers.database();
    let healthy = true;
    let ending: Promise<void> | undefined;
    const end = () => (ending ??= client.end());
    client.on("error", () => {
      healthy = false;
    });
    const abort = () => {
      void end().catch(() => {
        healthy = false;
      });
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      await client.connect();
      if (!signal.aborted) await client.query("SELECT 1");
    } finally {
      signal.removeEventListener("abort", abort);
      await end();
    }
    return healthy && !signal.aborted;
  };
  const broker = async (signal: AbortSignal) => {
    const connection = await drivers.broker(signal);
    let healthy = true;
    connection.on("error", () => {
      healthy = false;
    });
    await connection.close();
    return !signal.aborted && healthy;
  };
  return {
    check() {
      if (closed) return Promise.resolve(false);
      const controller = new AbortController();
      controllers.add(controller);
      let timer: ReturnType<typeof setTimeout>;
      const cancelled = new Promise<boolean>((resolve) => {
        controller.signal.addEventListener("abort", () => resolve(false), {
          once: true,
        });
        timer = setTimeout(() => controller.abort(), config.probeTimeoutMs);
      });
      const operation = Promise.allSettled([
        database(controller.signal),
        broker(controller.signal),
      ]).then((results) =>
        results.every((r) => r.status === "fulfilled" && r.value),
      );
      const check = Promise.race([operation, cancelled]).finally(() => {
        clearTimeout(timer);
        controllers.delete(controller);
        active.delete(check);
      });
      active.add(check);
      return check;
    },
    async close() {
      closed = true;
      for (const controller of controllers) controller.abort();
      await Promise.allSettled([...active]);
    },
  };
}
