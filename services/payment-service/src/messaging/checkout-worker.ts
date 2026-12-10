import { connect, type Channel, type ChannelModel } from "amqplib";
import type { PaymentConfig } from "../config";
import {
  createPaymentDatabase,
  type PaymentDatabase,
} from "../infrastructure/database";
import { PostgresPaymentRepository } from "../infrastructure/payment.repository";
import { createPaymentHandler } from "../application/create-payment";
import { declarePaymentTopology } from "./topology";
import { consumePaymentQueue } from "./consumer";

type Outcome = "stopped" | "transport" | "cleanup-failed";
export interface CheckoutWorker {
  readonly completion: Promise<Outcome>;
  stop(): Promise<void>;
}

export async function startPaymentCheckoutWorker(
  config: PaymentConfig,
): Promise<CheckoutWorker> {
  let database: PaymentDatabase | undefined;
  let connection: ChannelModel | undefined;
  let channel: Channel | undefined;
  let subscription: Awaited<ReturnType<typeof consumePaymentQueue>> | undefined;
  let started = false;
  let closing = false;
  let transportFailed = false;
  let stopping: Promise<Outcome> | undefined;
  let complete!: (outcome: Outcome) => void;
  const completion = new Promise<Outcome>((resolve) => {
    complete = resolve;
  });

  async function release(): Promise<void> {
    let failed = false;
    const operations = [
      () => subscription?.stop(),
      () => channel?.close(),
      () => connection?.close(),
      () => database?.$disconnect(),
    ];
    for (const operation of operations) {
      try {
        await operation();
      } catch {
        failed = true;
      }
    }
    if (failed) throw new Error("Payment checkout worker shutdown failed");
  }

  function stop(): Promise<Outcome> {
    closing = true;
    stopping ??= release()
      .then(
        () => (transportFailed ? ("transport" as const) : ("stopped" as const)),
        () => "cleanup-failed" as const,
      )
      .then((outcome) => {
        complete(outcome);
        return outcome;
      });
    return stopping;
  }
  function lostTransport() {
    if (closing) return;
    transportFailed = true;
    if (started) void stop();
  }
  function requireTransport() {
    if (transportFailed)
      throw new Error("Payment checkout worker transport failed");
  }

  try {
    database = createPaymentDatabase(config.databaseUrl);
    await database.$connect();
    connection = await connect(config.rabbitUrl, {
      timeout: config.probeTimeoutMs,
    });
    connection.on("error", lostTransport);
    connection.on("close", lostTransport);
    channel = await connection.createChannel();
    channel.on("error", lostTransport);
    channel.on("close", lostTransport);
    requireTransport();
    await declarePaymentTopology(channel);
    requireTransport();
    const repository = new PostgresPaymentRepository(database);
    subscription = await consumePaymentQueue(
      channel,
      "payment.checkout",
      createPaymentHandler(repository, config),
      {
        report(failure) {
          console.error(JSON.stringify(failure));
          if (failure.kind !== "rejected") lostTransport();
        },
      },
    );
    requireTransport();
    started = true;
    return {
      completion,
      async stop() {
        if ((await stop()) === "cleanup-failed")
          throw new Error("Payment checkout worker shutdown failed");
      },
    };
  } catch {
    await stop();
    throw new Error("Payment checkout worker startup failed");
  }
}
