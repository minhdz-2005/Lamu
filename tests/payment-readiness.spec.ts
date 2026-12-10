import { EventEmitter } from "node:events";
import { createReadiness } from "../services/payment-service/src/infrastructure/readiness";
import { paymentConfig } from "../services/payment-service/src/config";

const config = () =>
  paymentConfig({
    DATABASE_URL: "postgresql://host/payment",
    RABBITMQ_URL: "amqp://host",
    IDENTITY_URL: "http://identity:8080",
    PAYMENT_SIMULATE_HMAC_SECRET: "fixture-hmac-value-".repeat(3),
    PAYMENT_PROBE_TIMEOUT_MS: "50",
  });
const database = () =>
  Object.assign(new EventEmitter(), {
    connect: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue({ rows: [{ ready: 1 }] }),
    end: jest.fn().mockResolvedValue(undefined),
  });
const broker = () =>
  Object.assign(new EventEmitter(), {
    close: jest.fn().mockResolvedValue(undefined),
  });

describe("PAY-02 dependency readiness", () => {
  it.each(["ok", "db", "broker", "query"])(
    "requires both successful dependencies: %s",
    async (mode) => {
      const db = database(),
        amqp = broker();
      if (mode === "db")
        db.connect.mockRejectedValue(new Error("private credential"));
      if (mode === "query")
        db.query.mockRejectedValue(new Error("private SQL"));
      const probes = createReadiness(config(), {
        database: () => db,
        broker: async () => {
          if (mode === "broker") throw new Error("private AMQP");
          return amqp;
        },
      });
      expect(await probes.check()).toBe(mode === "ok");
      expect(db.end).toHaveBeenCalledTimes(1);
      if (mode !== "broker") expect(amqp.close).toHaveBeenCalledTimes(1);
      if (mode === "ok") expect(db.query).toHaveBeenCalledWith("SELECT 1");
      await probes.close();
    },
  );
  it("bounds a stalled probe, aborts its transport and stays closed after shutdown", async () => {
    const db = database();
    let signal: AbortSignal | undefined;
    const probes = createReadiness(config(), {
      database: () => db,
      broker: async (s) => {
        signal = s;
        return new Promise((_resolve, reject) =>
          s.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          }),
        );
      },
    });
    expect(await probes.check()).toBe(false);
    expect(signal?.aborted).toBe(true);
    await probes.close();
    expect(await probes.check()).toBe(false);
  });
  it("closes a late broker connection even after the readiness deadline", async () => {
    const db = database(),
      amqp = broker();
    let resolve!: (value: typeof amqp) => void;
    const probes = createReadiness(config(), {
      database: () => db,
      broker: () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    expect(await probes.check()).toBe(false);
    resolve(amqp);
    await new Promise((r) => setImmediate(r));
    expect(amqp.close).toHaveBeenCalledTimes(1);
    await probes.close();
  });
  it("does not report broker close failure as healthy", async () => {
    const amqp = broker();
    amqp.close.mockRejectedValue(new Error("private close error"));
    const probes = createReadiness(config(), {
      database,
      broker: async () => amqp,
    });
    expect(await probes.check()).toBe(false);
    await probes.close();
  });
  it("cancels an in-flight probe during shutdown", async () => {
    const db = database();
    const probes = createReadiness(config(), {
      database: () => db,
      broker: async (signal) =>
        new Promise((_r, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("shutdown")),
            { once: true },
          ),
        ),
    });
    const pending = probes.check();
    await new Promise((r) => setImmediate(r));
    await probes.close();
    expect(await pending).toBe(false);
  });
  it("treats a connection error during broker cleanup as unavailable", async () => {
    const amqp = broker();
    amqp.close.mockImplementation(async () => {
      amqp.emit("error", new Error("private transport failure"));
    });
    const probes = createReadiness(config(), {
      database,
      broker: async () => amqp,
    });
    expect(await probes.check()).toBe(false);
    await probes.close();
  });
  it("treats asynchronous database errors as unavailable", async () => {
    const db = database();
    db.query.mockImplementation(async () => {
      db.emit("error", new Error("private database failure"));
      return { rows: [] };
    });
    const probes = createReadiness(config(), {
      database: () => db,
      broker: async () => broker(),
    });
    expect(await probes.check()).toBe(false);
    await probes.close();
  });
  it("does not report healthy when database cleanup emits an error", async () => {
    const db = database();
    db.end.mockImplementation(async () => {
      db.emit("error", new Error("private close failure"));
    });
    const probes = createReadiness(config(), {
      database: () => db,
      broker: async () => broker(),
    });
    expect(await probes.check()).toBe(false);
    await probes.close();
  });
});
