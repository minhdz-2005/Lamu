import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { ConfirmChannel } from "amqplib";
import { paymentConfig } from "../services/payment-service/src/config";
import { startPaymentCheckoutWorker } from "../services/payment-service/src/messaging/checkout-worker";
import { consumePaymentQueue } from "../services/payment-service/src/messaging/consumer";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresCancellationRepository } from "../services/payment-service/src/infrastructure/cancellation.repository";
import { createCancellationHandler } from "../services/payment-service/src/application/cancel-event-payments";
import { eventFixture } from "./payment-event-fixtures";
import { isolatedDatabase, prisma } from "./payment-database-helpers";
import { eventually, IsolatedPaymentBroker } from "./payment-broker-helpers";

const reservation = () => {
  const original = eventFixture("ReservationCreated");
  const id = randomUUID();
  return {
    ...original,
    event_id: randomUUID(),
    aggregate_id: id,
    payload: {
      ...original.payload,
      reservation_id: id,
      event_id: randomUUID(),
    },
  };
};
type Reservation = ReturnType<typeof reservation>;
const cancellationOf = (source: Reservation) => {
  const original = eventFixture("EventCancelled");
  return {
    ...original,
    event_id: randomUUID(),
    aggregate_id: source.payload.event_id,
    payload: {
      ...original.payload,
      event_id: source.payload.event_id,
      organization_id: source.payload.organization_id,
    },
  };
};
type Envelope = { event_id: string; event_type: string; occurred_at: string };

// PAY-17 on a real RabbitMQ + PostgreSQL: a handler failure is retried
// 1s/5s/25s and dead-lettered; after the fault is fixed the ops CLI replays
// it with the same message ID, and consumer dedupe blocks a second effect.
describe("PAY-17 retry, DLQ and replay on real RabbitMQ", () => {
  const db = isolatedDatabase();
  const broker = new IsolatedPaymentBroker();
  let channel: ConfirmChannel;
  let worker:
    | Awaited<ReturnType<typeof startPaymentCheckoutWorker>>
    | undefined;
  const config = () =>
    paymentConfig({
      DATABASE_URL: db.url,
      RABBITMQ_URL: broker.url,
      IDENTITY_URL: "http://127.0.0.1:1",
      PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
      // The fixture is already expired; keep the mock poller out of the way.
      PAYMENT_MOCK_DELAY_SECONDS: "90",
    });
  const publish = (
    exchange: string,
    routingKey: string,
    event: Envelope,
    extra: { type?: string; headers?: Record<string, unknown> } = {},
  ) =>
    new Promise<void>((done, fail) => {
      channel.publish(
        exchange,
        routingKey,
        Buffer.from(JSON.stringify(event)),
        {
          persistent: true,
          contentType: "application/json",
          messageId: event.event_id,
          type: extra.type ?? event.event_type,
          timestamp: Math.floor(Date.parse(event.occurred_at) / 1000),
          correlationId: "replay-context",
          headers: extra.headers,
        },
        (error) => (error ? fail(error) : done()),
      );
    });
  const sendReservation = (event: Reservation) =>
    publish("luma.registration", "reservation.created.v1", event);
  const depth = async (queue: string) =>
    (await channel.checkQueue(queue)).messageCount;
  const waitDepth = (queue: string, expected: number, timeout = 10000) =>
    eventually(
      async () => ((await depth(queue)) === expected ? true : undefined),
      timeout,
    );
  const count = async (table: string) =>
    Number(
      (await db.pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count,
    );
  const waitCount = (table: string, expected: number) =>
    eventually(async () =>
      (await count(table)) === expected ? true : undefined,
    );
  const fault = async (table: string) => {
    await db.pool.query(
      "CREATE OR REPLACE FUNCTION replay_test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected replay fault'; END $$",
    );
    await db.pool.query(
      `CREATE TRIGGER replay_test_fault AFTER INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION replay_test_fault()`,
    );
    return () =>
      db.pool
        .query(`DROP TRIGGER replay_test_fault ON ${table}`)
        .then(() => db.pool.query("DROP FUNCTION replay_test_fault()"));
  };
  const replay = (queue: string, count = 5) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (done, fail) => {
        const child = spawn(
          process.execPath,
          [
            resolve(
              "services/payment-service/dist/messaging/dlq-replay.main.js",
            ),
            "--queue",
            queue,
            "--count",
            String(count),
          ],
          {
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, RABBITMQ_URL: broker.url },
          },
        );
        let stdout = "",
          stderr = "";
        child.stdout.on("data", (bytes) => (stdout += bytes.toString()));
        child.stderr.on("data", (bytes) => (stderr += bytes.toString()));
        child.once("error", fail);
        child.once("exit", (code) => done({ code, stdout, stderr }));
      },
    );

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    await broker.start();
    channel = await (await broker.connection()).createConfirmChannel();
    worker = await startPaymentCheckoutWorker(config());
    await worker.stop();
    worker = undefined;
  }, 120000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds,payments,processed_messages,outbox_events,cancelled_events",
    );
    for (const queue of [
      "payment.checkout",
      "payment.checkout.dlq",
      "payment.event-cancelled",
      "payment.event-cancelled.dlq",
    ])
      await channel.purgeQueue(queue);
  });
  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
  });
  afterAll(async () => {
    await worker?.stop();
    try {
      await broker.dispose();
    } finally {
      await db.close();
    }
  }, 30000);

  it("dead-letters a failing checkout, then replays it once with the same ID (TC-PAY-21/22)", async () => {
    const event = reservation();
    const repair = await fault("payments");
    worker = await startPaymentCheckoutWorker(config());
    await sendReservation(event);
    await waitDepth("payment.checkout.dlq", 1, 45000);
    expect(await count("payments")).toBe(0);
    expect(await count("processed_messages")).toBe(0);
    await repair();

    const result = await replay("payment.checkout");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      queue: "payment.checkout",
      replayed: 1,
      stopped: "EMPTY",
      message_ids: [event.event_id],
    });
    expect(result.stdout + result.stderr).not.toContain(broker.url);
    await waitCount("payments", 1);
    expect(
      (
        await db.pool.query(
          "SELECT message_id::text AS id FROM processed_messages",
        )
      ).rows,
    ).toEqual([{ id: event.event_id }]);
    await waitDepth("payment.checkout", 0);
    expect(await depth("payment.checkout.dlq")).toBe(0);

    // Replaying the same, already processed message again changes nothing.
    await publish("luma.dead", "payment.checkout", event);
    await waitDepth("payment.checkout.dlq", 1);
    expect(JSON.parse((await replay("payment.checkout")).stdout)).toMatchObject(
      { replayed: 1, message_ids: [event.event_id] },
    );
    await waitDepth("payment.checkout", 0);
    await new Promise((settle) => setTimeout(settle, 1000));
    expect(await count("payments")).toBe(1);
    expect(await count("processed_messages")).toBe(1);
  }, 90000);

  it("replays a dead-lettered EventCancelled once after the fault is fixed (TC-PAY-22)", async () => {
    const source = reservation();
    worker = await startPaymentCheckoutWorker(config());
    await sendReservation(source);
    await waitCount("payments", 1);
    const repair = await fault("cancelled_events");
    const cancellation = cancellationOf(source);
    await publish("luma.event", "event.cancelled.v1", cancellation);
    await waitDepth("payment.event-cancelled.dlq", 1, 45000);
    const status = async () =>
      (await db.pool.query("SELECT status, failure_reason FROM payments"))
        .rows[0];
    expect(await status()).toEqual({ status: "PENDING", failure_reason: null });
    await repair();

    const result = await replay("payment.event-cancelled");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      replayed: 1,
      message_ids: [cancellation.event_id],
    });
    await eventually(async () =>
      (await status()).status === "FAILED" ? true : undefined,
    );
    expect(await status()).toEqual({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
    });
    expect(await count("cancelled_events")).toBe(1);
    expect(await count("processed_messages")).toBe(2);
  }, 90000);

  it("leaves an unreplayable dead letter in its DLQ and exits non-zero", async () => {
    const event = reservation();
    await publish("luma.dead", "payment.checkout", event, { type: "Unknown" });
    await waitDepth("payment.checkout.dlq", 1);
    const result = await replay("payment.checkout");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      queue: "payment.checkout",
      replayed: 0,
      stopped: "UNREPLAYABLE",
      message_ids: [],
    });
    await waitDepth("payment.checkout.dlq", 1);
    expect(await depth("payment.checkout")).toBe(0);
  }, 30000);

  it("rejects an unknown queue without touching the broker", async () => {
    const result = await replay("registration.saga");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({ error: "UNKNOWN_QUEUE" });
  }, 30000);

  it("redelivers a committed cancellation after a lost ACK without a second effect (TC-PAY-38)", async () => {
    const source = reservation();
    worker = await startPaymentCheckoutWorker(config());
    await sendReservation(source);
    await waitCount("payments", 1);
    await db.pool.query(
      "UPDATE payments SET status='SUCCEEDED', provider_reference='MOCK-test'",
    );
    await worker.stop();
    worker = undefined;

    const database = createPaymentDatabase(db.url);
    const handler = createCancellationHandler(
      new PostgresCancellationRepository(database),
    );
    let calls = 0;
    const consumerChannel = await (await broker.connection()).createChannel();
    const subscription = await consumePaymentQueue(
      consumerChannel,
      "payment.event-cancelled",
      async (delivery) => {
        await handler(delivery);
        calls++;
        // The commit happened; the outcome is lost before the ACK.
        if (calls === 1) throw new Error("simulated lost outcome after commit");
      },
      { sleep: async () => {}, report: () => {} },
    );
    try {
      await publish("luma.event", "event.cancelled.v1", cancellationOf(source));
      await eventually(async () => (calls === 2 ? true : undefined));
      await waitDepth("payment.event-cancelled", 0);
      expect(await count("refunds")).toBe(1);
      expect(
        (await db.pool.query("SELECT event_type FROM outbox_events")).rows,
      ).toEqual([{ event_type: "RefundCompleted" }]);
      expect(await depth("payment.event-cancelled.dlq")).toBe(0);
    } finally {
      await subscription.stop();
      await consumerChannel.close();
      await database.$disconnect();
    }
  }, 30000);
});
