import { logLine } from "../logging";
import {
  connect,
  type Channel,
  type ChannelModel,
  type ConfirmChannel,
} from "amqplib";
import type { PaymentConfig } from "../config";
import {
  createPaymentDatabase,
  type PaymentDatabase,
} from "../infrastructure/database";
import { PostgresPaymentRepository } from "../infrastructure/payment.repository";
import { createPaymentHandler } from "../application/create-payment";
import { declarePaymentTopology } from "./topology";
import { consumePaymentQueue } from "./consumer";
import { PostgresSettlementRepository } from "../infrastructure/settlement.repository";
import {
  startMockSettlementPoller,
  type MockSettlementPoller,
} from "./mock-settlement.worker";
import { PostgresOutboxRepository } from "../infrastructure/outbox.repository";
import { startOutboxRelay, type OutboxRelay } from "./outbox.worker";
import { confirmPublisher } from "./confirm-publisher";
import { PostgresCancellationRepository } from "../infrastructure/cancellation.repository";
import { createCancellationHandler } from "../application/cancel-event-payments";
import { PostgresSepayRepository } from "../infrastructure/sepay.repository";
import { SepayHttpClient } from "../infrastructure/sepay.client";
import { startSepayReconciler } from "./sepay-reconciler.worker";

// PAY-07: due payments are found within a second of settlement_due_at.
const MOCK_POLL_INTERVAL_MS = 1000;
const MOCK_BATCH_SIZE = 50;
// PAY-10 (DEC-14): this worker owns the single active outbox relay.
const RELAY_INTERVAL_MS = 500;
const RELAY_BATCH_SIZE = 100;
const RELAY_CONFIRM_TIMEOUT_MS = 10_000;
// PAY-23: each pass asks SePay only about orders unchecked for the poll interval.
const SEPAY_PASS_INTERVAL_MS = 1000;
const SEPAY_BATCH_SIZE = 20;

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
  // PAY-15: EventCancelled has its own channel and consumer.
  let cancelChannel: Channel | undefined;
  let cancelSubscription:
    | Awaited<ReturnType<typeof consumePaymentQueue>>
    | undefined;
  // The mock poller, or the SePay reconciler in sepay_sandbox mode.
  let poller: MockSettlementPoller | undefined;
  let relayChannel: ConfirmChannel | undefined;
  let relay: OutboxRelay | undefined;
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
      () => poller?.stop(),
      () => relay?.stop(),
      () => subscription?.stop(),
      () => cancelSubscription?.stop(),
      () => relayChannel?.close(),
      () => cancelChannel?.close(),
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
    const consumerReport = {
      report(failure: { kind: string }) {
        console.error(
          logLine("payment-worker", "error", "consumer_failure", failure),
        );
        if (failure.kind !== "rejected") lostTransport();
      },
    };
    const repository = new PostgresPaymentRepository(database);
    subscription = await consumePaymentQueue(
      channel,
      "payment.checkout",
      createPaymentHandler(repository, config),
      consumerReport,
    );
    requireTransport();
    cancelChannel = await connection.createChannel();
    cancelChannel.on("error", lostTransport);
    cancelChannel.on("close", lostTransport);
    requireTransport();
    cancelSubscription = await consumePaymentQueue(
      cancelChannel,
      "payment.event-cancelled",
      createCancellationHandler(new PostgresCancellationRepository(database)),
      consumerReport,
    );
    requireTransport();
    relayChannel = await connection.createConfirmChannel();
    relayChannel.on("error", lostTransport);
    relayChannel.on("close", lostTransport);
    requireTransport();
    relay = startOutboxRelay(
      new PostgresOutboxRepository(database),
      confirmPublisher(relayChannel, {
        confirmTimeoutMs: RELAY_CONFIRM_TIMEOUT_MS,
      }),
      {
        intervalMs: RELAY_INTERVAL_MS,
        batchSize: RELAY_BATCH_SIZE,
        report(failure) {
          console.error(
            logLine("payment-worker", "error", "outbox_relay_failure", failure),
          );
        },
      },
    );
    if (config.providerMode === "mock")
      poller = startMockSettlementPoller(
        new PostgresSettlementRepository(database),
        {
          intervalMs: MOCK_POLL_INTERVAL_MS,
          batchSize: MOCK_BATCH_SIZE,
          report(failure) {
            console.error(
              logLine(
                "payment-worker",
                "error",
                "mock_settlement_failure",
                failure,
              ),
            );
          },
        },
      );
    if (config.sepay)
      poller = startSepayReconciler(
        {
          store: new PostgresSepayRepository(database),
          gateway: new SepayHttpClient(config.sepay),
          report(failure) {
            console.error(
              logLine(
                "payment-worker",
                "error",
                "sepay_reconcile_failure",
                failure,
              ),
            );
          },
        },
        {
          intervalMs: SEPAY_PASS_INTERVAL_MS,
          batchSize: SEPAY_BATCH_SIZE,
          intervalSeconds: config.sepay.pollIntervalSeconds,
        },
      );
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
