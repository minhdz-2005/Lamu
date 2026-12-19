// PAY-19 gaps closed after PAY-21, on real PostgreSQL and RabbitMQ:
// TC-PAY-23 (worker down across the due time, and across expiry),
// TC-PAY-37 (Payment part: settled before expiry while the broker is down,
// published after recovery with its original identity, never auto-refunded),
// TC-PAY-41 (schema-invalid EventCancelled through the real worker → DLQ).
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { ChannelModel, ConfirmChannel } from "amqplib";
import { paymentConfig } from "../services/payment-service/src/config";
import { startPaymentCheckoutWorker } from "../services/payment-service/src/messaging/checkout-worker";
import { startMockSettlementPoller } from "../services/payment-service/src/messaging/mock-settlement.worker";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresSettlementRepository } from "../services/payment-service/src/infrastructure/settlement.repository";
import { eventFixture } from "./payment-event-fixtures";
import { isolatedDatabase, prisma } from "./payment-database-helpers";
import {
  eventually,
  getEventually,
  IsolatedPaymentBroker,
} from "./payment-broker-helpers";

const wholeSeconds = (date: Date) =>
  date.toISOString().replace(/\.\d{3}Z$/, "Z");
const reservation = (expiresInSeconds: number) => {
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
      expires_at: wholeSeconds(
        new Date(Date.now() + expiresInSeconds * 1000 + 1000),
      ),
    },
  };
};
type Reservation = ReturnType<typeof reservation>;
const sleepUntil = async (moment: Date, marginMs: number) => {
  const wait = moment.getTime() + marginMs - Date.now();
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
};

describe("PAY-19 gaps: TC-PAY-23, TC-PAY-37, TC-PAY-41 on a real broker", () => {
  const db = isolatedDatabase();
  const broker = new IsolatedPaymentBroker();
  let connection: ChannelModel;
  let channel: ConfirmChannel;
  let worker:
    | Awaited<ReturnType<typeof startPaymentCheckoutWorker>>
    | undefined;
  const config = (overrides: Record<string, string> = {}) =>
    paymentConfig({
      DATABASE_URL: db.url,
      RABBITMQ_URL: broker.url,
      IDENTITY_URL: "http://127.0.0.1:1",
      PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
      ...overrides,
    });
  const publish = (
    exchange: string,
    routingKey: string,
    event: { event_id: string; event_type: string; occurred_at: string },
  ) =>
    new Promise<void>((done, reject) => {
      channel.publish(
        exchange,
        routingKey,
        Buffer.from(JSON.stringify(event)),
        {
          persistent: true,
          contentType: "application/json",
          messageId: event.event_id,
          type: event.event_type,
          timestamp: Math.floor(Date.parse(event.occurred_at) / 1000),
          correlationId: "gaps-context",
        },
        (error) => (error ? reject(error) : done()),
      );
    });
  const send = (event: Reservation) =>
    publish("luma.registration", "reservation.created.v1", event);
  const rows = async (sql: string) => (await db.pool.query(sql)).rows;
  const payment = async () =>
    (
      await rows(
        "SELECT id::text,status,amount::text,expires_at,settlement_due_at,updated_at FROM payments",
      )
    )[0];
  const outbox = () =>
    rows(
      "SELECT event_id::text,event_type,payload,published_at FROM outbox_events ORDER BY id",
    );
  const refunds = () =>
    rows("SELECT amount::text,status,reason FROM refunds ORDER BY created_at");
  const locksReleased = async () => {
    const locks = await rows(
      "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())",
    );
    expect(locks[0].n).toBe(0);
  };
  const launch = async (extraEnv: Record<string, string>) => {
    const child = spawn(
      process.execPath,
      [resolve("services/payment-service/dist/messaging/worker.main.js")],
      {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          DATABASE_URL: db.url,
          RABBITMQ_URL: broker.url,
          IDENTITY_URL: "http://127.0.0.1:1",
          PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
          PAYMENT_PROVIDER_MODE: "mock",
          RESERVATION_HOLD_TTL_SECONDS: "120",
          ...extraEnv,
        },
      },
    );
    const exited = new Promise<void>((done) => {
      child.once("exit", () => done());
      child.once("error", () => done());
    });
    const kill = async () => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
    };
    try {
      await new Promise<void>((ready, reject) => {
        const deadline = setTimeout(
          () => reject(new Error("Compiled worker readiness timed out")),
          10000,
        );
        let output = "";
        child.stdout.on("data", (bytes) => {
          output += bytes.toString();
          if (output.includes("worker_ready")) {
            clearTimeout(deadline);
            ready();
          }
        });
        child.once("exit", () => {
          clearTimeout(deadline);
          reject(new Error("Compiled worker exited before readiness"));
        });
        child.stderr.resume();
      });
    } catch (error) {
      await kill();
      throw error;
    }
    return { kill };
  };
  const openChannel = async () => {
    connection = await broker.connection();
    channel = await connection.createConfirmChannel();
  };

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    await broker.start();
    await openChannel();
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

  it("TC-PAY-23: a worker down across the due time settles once on restart, without redelivery or a new due", async () => {
    const first = await launch({ PAYMENT_MOCK_DELAY_SECONDS: "3" });
    let due: Date;
    try {
      await send(reservation(120));
      await eventually(async () => (await payment()) ?? undefined);
      due = (await payment()).settlement_due_at;
    } finally {
      await first.kill();
    }
    await sleepUntil(due!, 1500);
    expect((await payment()).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
    const second = await launch({ PAYMENT_MOCK_DELAY_SECONDS: "3" });
    try {
      await eventually(
        async () =>
          (await payment()).status === "SUCCEEDED" ? true : undefined,
        15000,
      );
      await new Promise((done) => setTimeout(done, 1500));
    } finally {
      await second.kill();
    }
    const settled = await payment();
    expect(settled.settlement_due_at).toEqual(due!);
    expect(settled.updated_at.getTime()).toBeGreaterThan(due!.getTime() + 1500);
    expect((await outbox()).map((e) => e.event_type)).toEqual([
      "PaymentSucceeded",
    ]);
    expect(await refunds()).toEqual([]);
    expect(Number((await rows("SELECT count(*) FROM payments"))[0].count)).toBe(
      1,
    );
    await locksReleased();
  }, 60000);

  it("TC-PAY-23: a worker down past expiry settles late on restart with a full refund and no PaymentSucceeded", async () => {
    const first = await launch({ PAYMENT_MOCK_DELAY_SECONDS: "2" });
    let created: Awaited<ReturnType<typeof payment>>;
    try {
      await send(reservation(4));
      await eventually(async () => (await payment()) ?? undefined);
      created = await payment();
    } finally {
      await first.kill();
    }
    expect(created!.settlement_due_at.getTime()).toBeLessThan(
      created!.expires_at.getTime(),
    );
    await sleepUntil(created!.expires_at, 1500);
    expect((await payment()).status).toBe("PENDING");
    const second = await launch({ PAYMENT_MOCK_DELAY_SECONDS: "2" });
    try {
      await eventually(
        async () =>
          (await payment()).status === "SUCCEEDED" ? true : undefined,
        15000,
      );
      await new Promise((done) => setTimeout(done, 1500));
    } finally {
      await second.kill();
    }
    expect(await refunds()).toEqual([
      { amount: created!.amount, status: "SUCCEEDED", reason: "LATE_SUCCESS" },
    ]);
    expect((await outbox()).map((e) => e.event_type)).toEqual([
      "RefundCompleted",
    ]);
    await locksReleased();
  }, 60000);

  it("TC-PAY-41: a schema-invalid EventCancelled goes through four attempts to the DLQ without any mutation", async () => {
    worker = await startPaymentCheckoutWorker(
      config({ PAYMENT_MOCK_DELAY_SECONDS: "90" }),
    );
    const checkout = reservation(120);
    await send(checkout);
    await eventually(async () => (await payment()) ?? undefined);
    const original = eventFixture("EventCancelled");
    const invalid = {
      ...original,
      event_id: randomUUID(),
      aggregate_id: checkout.payload.event_id,
      payload: {
        ...original.payload,
        event_id: checkout.payload.event_id,
        organization_id: checkout.payload.organization_id,
        unexpected_field: "not in event-cancelled.v1",
      },
    };
    const started = Date.now();
    await publish("luma.event", "event.cancelled.v1", invalid);
    const dead = await getEventually(
      channel,
      "payment.event-cancelled.dlq",
      60000,
    );
    // Three in-process retries (1s, 5s, 25s) before the rejection.
    expect(Date.now() - started).toBeGreaterThanOrEqual(30000);
    expect(JSON.parse(dead.content.toString())).toEqual(invalid);
    expect(dead.properties.messageId).toBe(invalid.event_id);
    expect(dead.properties.headers?.["x-death"]?.[0]?.reason).toBe("rejected");
    channel.ack(dead);
    expect(await rows("SELECT * FROM cancelled_events")).toEqual([]);
    expect(
      await rows("SELECT message_id::text FROM processed_messages"),
    ).toEqual([{ message_id: checkout.event_id }]);
    expect((await payment()).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
    expect(await refunds()).toEqual([]);
    expect(await channel.checkQueue("payment.event-cancelled")).toMatchObject({
      messageCount: 0,
    });
    await locksReleased();
  }, 90000);

  // Last: it takes the broker down and back up.
  it("TC-PAY-37 (Payment): settled before expiry while the broker is down, published after expiry with the original event_id and occurred_at, never auto-refunded", async () => {
    const observed = "payment-gaps-observer";
    await channel.assertQueue(observed, { durable: true });
    await channel.bindQueue(observed, "luma.payment", "payment.succeeded.v1");
    worker = await startPaymentCheckoutWorker(
      config({ PAYMENT_MOCK_DELAY_SECONDS: "3" }),
    );
    await send(reservation(8));
    await eventually(async () => (await payment()) ?? undefined);
    await worker.stop();
    worker = undefined;
    const created = await payment();
    expect(created.status).toBe("PENDING");

    await broker.stop();
    // The mock provider needs only PostgreSQL: settle while RabbitMQ is gone.
    const database = createPaymentDatabase(db.url);
    const poller = startMockSettlementPoller(
      new PostgresSettlementRepository(database),
      { intervalMs: 200, batchSize: 10, report: () => undefined },
    );
    try {
      await eventually(
        async () =>
          (await payment()).status === "SUCCEEDED" ? true : undefined,
        15000,
      );
    } finally {
      await poller.stop();
      await database.$disconnect();
    }
    const [stored] = await outbox();
    expect(stored.event_type).toBe("PaymentSucceeded");
    expect(stored.published_at).toBeNull();
    const occurredAt = new Date(stored.payload.occurred_at);
    expect(occurredAt.getTime()).toBeLessThan(created.expires_at.getTime());

    await sleepUntil(created.expires_at, 1000);
    await broker.resume();
    await openChannel();
    worker = await startPaymentCheckoutWorker(
      config({ PAYMENT_MOCK_DELAY_SECONDS: "3" }),
    );
    const delivered = await getEventually(channel, observed, 20000);
    channel.ack(delivered);
    expect(Date.now()).toBeGreaterThan(created.expires_at.getTime());
    expect(delivered.properties.messageId).toBe(stored.event_id);
    expect(JSON.parse(delivered.content.toString())).toEqual(stored.payload);
    await eventually(async () =>
      (await outbox())[0].published_at ? true : undefined,
    );
    await new Promise((done) => setTimeout(done, 1500));
    expect((await payment()).status).toBe("SUCCEEDED");
    expect(await refunds()).toEqual([]);
    expect((await outbox()).map((e) => e.event_type)).toEqual([
      "PaymentSucceeded",
    ]);
    await channel.deleteQueue(observed);
    await locksReleased();
  }, 120000);
});
