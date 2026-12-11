import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { ConfirmChannel } from "amqplib";
import { paymentConfig } from "../services/payment-service/src/config";
import { startPaymentCheckoutWorker } from "../services/payment-service/src/messaging/checkout-worker";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresPaymentRepository } from "../services/payment-service/src/infrastructure/payment.repository";
import { eventLockKey } from "../services/payment-service/src/infrastructure/event-lock";
import { createPaymentHandler } from "../services/payment-service/src/application/create-payment";
import { consumePaymentQueue } from "../services/payment-service/src/messaging/consumer";
import { eventFixture } from "./payment-event-fixtures";
import { isolatedDatabase, prisma } from "./payment-database-helpers";
import {
  eventually,
  getEventually,
  IsolatedPaymentBroker,
} from "./payment-broker-helpers";

const fresh = () => {
  const original = eventFixture("ReservationCreated");
  const reservation = randomUUID();
  return {
    ...original,
    event_id: randomUUID(),
    aggregate_id: reservation,
    payload: {
      ...original.payload,
      reservation_id: reservation,
      event_id: randomUUID(),
    },
  };
};
type Reservation = ReturnType<typeof fresh>;
const cancellationOf = (reservation: Reservation) => {
  const original = eventFixture("EventCancelled");
  return {
    ...original,
    event_id: randomUUID(),
    aggregate_id: reservation.payload.event_id,
    payload: {
      ...original.payload,
      event_id: reservation.payload.event_id,
      organization_id: reservation.payload.organization_id,
    },
  };
};
type Cancellation = ReturnType<typeof cancellationOf>;

describe("PAY-05 real PostgreSQL/RabbitMQ checkout", () => {
  const db = isolatedDatabase();
  const broker = new IsolatedPaymentBroker();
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
  const send = (event: Reservation) =>
    new Promise<void>((resolve, reject) => {
      channel.publish(
        "luma.registration",
        "reservation.created.v1",
        Buffer.from(JSON.stringify(event)),
        {
          persistent: true,
          contentType: "application/json",
          messageId: event.event_id,
          type: event.event_type,
          timestamp: Math.floor(Date.parse(event.occurred_at) / 1000),
          correlationId: "checkout-context",
        },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  const sendCancellation = (event: Cancellation) =>
    new Promise<void>((resolve, reject) => {
      channel.publish(
        "luma.event",
        "event.cancelled.v1",
        Buffer.from(JSON.stringify(event)),
        {
          persistent: true,
          contentType: "application/json",
          messageId: event.event_id,
          type: event.event_type,
          timestamp: Math.floor(Date.parse(event.occurred_at) / 1000),
          correlationId: "cancel-context",
        },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  const count = async (
    table: "payments" | "processed_messages" | "outbox_events",
  ) =>
    Number(
      (await db.pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count,
    );
  const waitCount = (
    table: "payments" | "processed_messages",
    expected: number,
  ) =>
    eventually(async () =>
      (await count(table)) === expected ? true : undefined,
    );
  const snapshot = async () =>
    (
      await db.pool.query(
        "SELECT id,amount::text,status,origin_message_id,correlation_id,expires_at::text,settlement_due_at::text FROM payments",
      )
    ).rows;
  const locksReleased = async () => {
    const locks = await db.pool.query(
      "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())",
    );
    expect(locks.rows[0].n).toBe(0);
  };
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
    await channel.purgeQueue("payment.checkout");
    await channel.purgeQueue("payment.checkout.dlq");
    await channel.purgeQueue("payment.event-cancelled");
    await channel.purgeQueue("payment.event-cancelled.dlq");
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

  it("holds an unacked delivery behind the event lock and ACKs only durable creation", async () => {
    const event = fresh(),
      blocker = await db.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      eventLockKey(event.payload.event_id).toString(),
    ]);
    try {
      worker = await startPaymentCheckoutWorker(config());
      await send(event);
      await eventually(async () => {
        const waiting = await db.pool.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'",
        );
        return waiting.rows[0].n > 0 ? true : undefined;
      });
      expect(await count("payments")).toBe(0);
      expect(await count("processed_messages")).toBe(0);
      expect(await channel.get("payment.checkout")).toBe(false);
      await blocker.query("COMMIT");
      await waitCount("payments", 1);
      await worker.stop();
      worker = undefined;
      expect(await count("processed_messages")).toBe(1);
      expect(await channel.get("payment.checkout")).toBe(false);
      expect(await count("outbox_events")).toBe(0);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
  });

  it("deduplicates same/new message IDs across worker restart without resetting durable context", async () => {
    const event = fresh();
    worker = await startPaymentCheckoutWorker(config());
    await Promise.all([send(event), send(event), send(event)]);
    await waitCount("payments", 1);
    await worker.stop();
    worker = undefined;
    const original = await snapshot();
    worker = await startPaymentCheckoutWorker(config());
    await Promise.all([
      send(event),
      send({ ...event, event_id: randomUUID() }),
    ]);
    await waitCount("processed_messages", 2);
    await worker.stop();
    worker = undefined;
    expect(await snapshot()).toEqual(original);
    expect(await count("payments")).toBe(1);
    expect(await channel.get("payment.checkout")).toBe(false);
  });

  it("quarantines conflicting reservation context after four attempts without persisting its marker", async () => {
    const event = fresh();
    // The fixture reservation is already expired, and since PAY-14 the mock
    // poller settles late payments (SUCCEEDED + full refund). Keep it out of
    // the ~31 s retry window so only the consumer's effect is observed.
    worker = await startPaymentCheckoutWorker(
      config({ PAYMENT_MOCK_DELAY_SECONDS: "90" }),
    );
    await send(event);
    await waitCount("payments", 1);
    const original = await snapshot();
    const conflict = {
      ...event,
      event_id: randomUUID(),
      payload: { ...event.payload, total_amount: "1.00" },
    };
    await send(conflict);
    const dead = await getEventually(channel, "payment.checkout.dlq", 45000);
    expect(JSON.parse(dead.content.toString())).toEqual(conflict);
    expect(dead.properties.messageId).toBe(conflict.event_id);
    expect(dead.properties.headers?.["x-death"]?.[0]?.reason).toBe("rejected");
    expect(await snapshot()).toEqual(original);
    expect(await count("processed_messages")).toBe(1);
    await locksReleased();
    channel.ack(dead);
  }, 60000);

  it("consumes EventCancelled: PENDING fails, SUCCEEDED is refunded, then ACK (PAY-15)", async () => {
    const first = fresh();
    const second = {
      ...fresh(),
      payload: {
        ...fresh().payload,
        event_id: first.payload.event_id,
        organization_id: first.payload.organization_id,
      },
    };
    second.aggregate_id = second.payload.reservation_id;
    // Keep the mock poller out of the way: the fixture is already expired.
    worker = await startPaymentCheckoutWorker(
      config({ PAYMENT_MOCK_DELAY_SECONDS: "90" }),
    );
    await send(first);
    await send(second);
    await waitCount("payments", 2);
    await db.pool.query(
      "UPDATE payments SET status='SUCCEEDED', provider_reference='MOCK-test' WHERE reservation_id=$1",
      [second.payload.reservation_id],
    );
    const cancellation = cancellationOf(first);
    await sendCancellation(cancellation);
    const state = () =>
      db.pool
        .query(
          `SELECT p.reservation_id::text, p.status, p.failure_reason,
             (SELECT COALESCE(SUM(amount),0)::text FROM refunds r WHERE r.payment_id=p.id) AS refunded
           FROM payments p ORDER BY p.status`,
        )
        .then((result) => result.rows);
    await eventually(async () =>
      (await count("processed_messages")) === 3 ? true : undefined,
    );
    expect(await state()).toEqual([
      {
        reservation_id: first.payload.reservation_id,
        status: "FAILED",
        failure_reason: "EVENT_CANCELLED",
        refunded: "0",
      },
      {
        reservation_id: second.payload.reservation_id,
        status: "SUCCEEDED",
        failure_reason: null,
        refunded: "300000.00",
      },
    ]);
    // ACKed: nothing left ready or unacked once the handler committed.
    await eventually(async () => {
      const queue = await channel.checkQueue("payment.event-cancelled");
      return queue.messageCount === 0 ? true : undefined;
    });
    // A redelivered duplicate changes nothing.
    const before = await state();
    await sendCancellation(cancellation);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await state()).toEqual(before);
    expect(await count("processed_messages")).toBe(3);
    const refunds = await db.pool.query(
      "SELECT causation_id::text FROM outbox_events WHERE event_type='RefundCompleted'",
    );
    expect(refunds.rows).toEqual([{ causation_id: cancellation.event_id }]);
    await locksReleased();
  }, 30000);

  it("dead-letters an EventCancelled whose organization contradicts the tombstone (PAY-15)", async () => {
    const reservation = fresh();
    worker = await startPaymentCheckoutWorker(
      config({ PAYMENT_MOCK_DELAY_SECONDS: "90" }),
    );
    const first = cancellationOf(reservation);
    await sendCancellation(first);
    await eventually(async () =>
      (await count("processed_messages")) === 1 ? true : undefined,
    );
    const conflict = {
      ...cancellationOf(reservation),
      payload: { ...first.payload, organization_id: randomUUID() },
    };
    await sendCancellation(conflict);
    const dead = await getEventually(
      channel,
      "payment.event-cancelled.dlq",
      45000,
    );
    expect(JSON.parse(dead.content.toString())).toEqual(conflict);
    expect(dead.properties.headers?.["x-death"]?.[0]?.reason).toBe("rejected");
    expect(await count("processed_messages")).toBe(1);
    const tombstones = await db.pool.query(
      "SELECT organization_id::text FROM cancelled_events",
    );
    expect(tombstones.rows).toEqual([
      { organization_id: first.payload.organization_id },
    ]);
    await locksReleased();
    channel.ack(dead);
  }, 60000);

  it("rolls back domain and marker before retry delay, then can commit successfully", async () => {
    const event = fresh(),
      database = createPaymentDatabase(db.url);
    await db.pool.query(
      "CREATE FUNCTION checkout_test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected checkout fault'; END $$",
    );
    await db.pool.query(
      "CREATE TRIGGER checkout_test_fault AFTER INSERT ON payments FOR EACH ROW EXECUTE FUNCTION checkout_test_fault()",
    );
    const attempts: number[] = [];
    const consumerChannel = await (await broker.connection()).createChannel();
    const subscription = await consumePaymentQueue(
      consumerChannel,
      "payment.checkout",
      createPaymentHandler(new PostgresPaymentRepository(database), config()),
      {
        sleep: async (milliseconds) => {
          attempts.push(milliseconds);
          expect(await count("payments")).toBe(0);
          expect(await count("processed_messages")).toBe(0);
          await locksReleased();
          await db.pool.query("DROP TRIGGER checkout_test_fault ON payments");
        },
        report: () => {},
      },
    );
    try {
      await send(event);
      await waitCount("payments", 1);
      await subscription.stop();
      expect(attempts).toEqual([1000]);
      expect(await count("processed_messages")).toBe(1);
      expect(await channel.get("payment.checkout")).toBe(false);
    } finally {
      await subscription.stop();
      await consumerChannel.close();
      await database.$disconnect();
      await db.pool.query(
        "DROP TRIGGER IF EXISTS checkout_test_fault ON payments; DROP FUNCTION checkout_test_fault()",
      );
    }
  });

  it("recovers a lost handler result after commit using the durable marker", async () => {
    const event = fresh(),
      database = createPaymentDatabase(db.url);
    const handler = createPaymentHandler(
      new PostgresPaymentRepository(database),
      config(),
    );
    let calls = 0;
    let original: Awaited<ReturnType<typeof snapshot>> | undefined;
    const consumerChannel = await (await broker.connection()).createChannel();
    const subscription = await consumePaymentQueue(
      consumerChannel,
      "payment.checkout",
      async (delivery) => {
        await handler(delivery);
        calls++;
        if (calls === 1) {
          original = await snapshot();
          throw new Error("simulated lost outcome after commit");
        }
      },
      {
        sleep: async () => {
          expect(await count("processed_messages")).toBe(1);
          await locksReleased();
        },
        report: () => {},
      },
    );
    try {
      await send(event);
      await eventually(async () => (calls === 2 ? true : undefined));
      await subscription.stop();
      expect(await snapshot()).toEqual(original);
      expect(await count("payments")).toBe(1);
      expect(await count("processed_messages")).toBe(1);
      expect(await channel.get("payment.checkout")).toBe(false);
    } finally {
      await subscription.stop();
      await consumerChannel.close();
      await database.$disconnect();
    }
  });

  it("acknowledges a free reservation without creating financial rows", async () => {
    const event = fresh();
    worker = await startPaymentCheckoutWorker(config());
    await send({
      ...event,
      payload: { ...event.payload, total_amount: "0.00" },
    });
    await waitCount("processed_messages", 1);
    await worker.stop();
    worker = undefined;
    expect(await count("payments")).toBe(0);
    expect(await count("outbox_events")).toBe(0);
    expect(await channel.get("payment.checkout")).toBe(false);
  });

  const launch = async (extraEnv: Record<string, string> = {}) => {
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
          PAYMENT_MOCK_DELAY_SECONDS: "5",
          RESERVATION_HOLD_TTL_SECONDS: "120",
          ...extraEnv,
        },
      },
    );
    // A failed spawn emits "error" without "exit"; either ends this child.
    const exited = new Promise<void>((done) => {
      child.once("exit", () => done());
      child.once("error", () => done());
    });
    const stop = async () => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
    };
    try {
      await new Promise<void>((ready, reject) => {
        const deadline = setTimeout(
          () =>
            reject(new Error("Compiled checkout worker readiness timed out")),
          10000,
        );
        let output = "";
        child.stdout.on("data", (bytes) => {
          output += bytes.toString();
          if (output.includes("Payment checkout worker ready")) {
            clearTimeout(deadline);
            ready();
          }
        });
        child.once("error", () => {
          clearTimeout(deadline);
          reject(new Error("Compiled checkout worker failed to start"));
        });
        child.once("exit", () => {
          clearTimeout(deadline);
          reject(new Error("Compiled checkout worker exited before readiness"));
        });
        // Drain static worker diagnostics without exposing environment values.
        child.stderr.resume();
      });
    } catch (error) {
      await stop();
      throw error;
    }
    return { stop };
  };

  it("keeps the same payment and due after killing and restarting the compiled worker process", async () => {
    const event = fresh();
    const first = await launch();
    let original: Awaited<ReturnType<typeof snapshot>>;
    try {
      await send(event);
      await waitCount("payments", 1);
      original = await snapshot();
    } finally {
      await first.stop();
    }
    const second = await launch();
    try {
      await send({ ...event, event_id: randomUUID() });
      await waitCount("processed_messages", 2);
      expect(await snapshot()).toEqual(original!);
      expect(await count("payments")).toBe(1);
    } finally {
      await second.stop();
    }
  });

  it("honors a pre-existing cancellation tombstone without emitting PaymentFailed", async () => {
    const event = fresh();
    await db.pool.query(
      "INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at) VALUES($1,$2,'cancelled fixture',clock_timestamp())",
      [event.payload.event_id, event.payload.organization_id],
    );
    worker = await startPaymentCheckoutWorker(config());
    await send(event);
    await waitCount("payments", 1);
    await worker.stop();
    worker = undefined;
    const row = (
      await db.pool.query(
        "SELECT status,failure_reason,settlement_due_at FROM payments",
      )
    ).rows[0];
    expect(row).toEqual({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
      settlement_due_at: null,
    });
    expect(await count("processed_messages")).toBe(1);
    expect(await count("outbox_events")).toBe(0);
  });
  // PAY-07/08: the mock provider settles from the persisted due time only.
  const unexpired = () => {
    const event = fresh();
    const expiresAt = new Date(Date.now() + 120_000);
    expiresAt.setMilliseconds(0);
    return {
      ...event,
      payload: {
        ...event.payload,
        expires_at: expiresAt.toISOString().replace(".000Z", "Z"),
      },
    };
  };
  const settledRow = async () =>
    (
      await db.pool.query(
        "SELECT status,settlement_due_at,updated_at FROM payments",
      )
    ).rows[0];
  const settledOutbox = async () =>
    (await db.pool.query("SELECT event_type,payload FROM outbox_events")).rows;

  it("settles a due payment in-process with one PaymentSucceeded and stops polling on stop()", async () => {
    const event = unexpired();
    worker = await startPaymentCheckoutWorker(
      paymentConfig({
        DATABASE_URL: db.url,
        RABBITMQ_URL: broker.url,
        IDENTITY_URL: "http://127.0.0.1:1",
        PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
        PAYMENT_MOCK_DELAY_SECONDS: "1",
      }),
    );
    await send(event);
    await eventually(async () =>
      (await settledRow())?.status === "SUCCEEDED" ? true : undefined,
    );
    const row = await settledRow();
    expect(row.updated_at.getTime()).toBeGreaterThanOrEqual(
      row.settlement_due_at.getTime(),
    );
    const events = await settledOutbox();
    expect(events.map((e) => e.event_type)).toEqual(["PaymentSucceeded"]);
    expect(events[0].payload.payload.reservation_id).toBe(
      event.payload.reservation_id,
    );
    await worker.stop();
    worker = undefined;
    const later = unexpired();
    await db.pool.query(
      `INSERT INTO payments(reservation_id,event_id,organization_id,user_id,amount,currency,status,
        idempotency_key,origin_message_id,expires_at,settlement_due_at)
       VALUES($1,$2,$3,$4,'100.00','VND','PENDING',$1,$5,$6,clock_timestamp()-interval '1 second')`,
      [
        later.payload.reservation_id,
        later.payload.event_id,
        later.payload.organization_id,
        later.payload.user_id,
        later.event_id,
        later.payload.expires_at,
      ],
    );
    await new Promise((done) => setTimeout(done, 1500));
    expect(
      (
        await db.pool.query(
          "SELECT status FROM payments WHERE reservation_id=$1",
          [later.payload.reservation_id],
        )
      ).rows[0].status,
    ).toBe("PENDING");
    expect(await count("outbox_events")).toBe(1);
  });

  it("relays the settled PaymentSucceeded to RabbitMQ after commit and marks it published (PAY-10)", async () => {
    const observer = await (await broker.connection()).createChannel();
    const { queue } = await observer.assertQueue("", {
      exclusive: true,
      autoDelete: true,
    });
    await observer.bindQueue(queue, "luma.payment", "payment.succeeded.v1");
    const event = unexpired();
    worker = await startPaymentCheckoutWorker(
      paymentConfig({
        DATABASE_URL: db.url,
        RABBITMQ_URL: broker.url,
        IDENTITY_URL: "http://127.0.0.1:1",
        PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
        PAYMENT_MOCK_DELAY_SECONDS: "1",
      }),
    );
    try {
      await send(event);
      const delivered = await getEventually(observer, queue, 15000);
      const stored = (
        await db.pool.query(
          "SELECT event_id::text, payload, published_at FROM outbox_events",
        )
      ).rows;
      expect(stored).toHaveLength(1);
      expect(delivered.properties).toMatchObject({
        messageId: stored[0].event_id,
        type: "PaymentSucceeded",
        correlationId: "checkout-context",
        headers: { causation_id: event.event_id },
      });
      expect(JSON.parse(delivered.content.toString())).toEqual(
        stored[0].payload,
      );
      await eventually(async () =>
        (
          await db.pool.query(
            "SELECT published_at FROM outbox_events WHERE published_at IS NOT NULL",
          )
        ).rows.length === 1
          ? true
          : undefined,
      );
    } finally {
      await observer.deleteQueue(queue).catch(() => undefined);
      await observer.close();
    }
  });

  it("settles once after a kill before the due time and a redelivery, without resetting due (TC-PAY-04/23/47)", async () => {
    const event = unexpired();
    const env = { PAYMENT_MOCK_DELAY_SECONDS: "3" };
    const first = await launch(env);
    let due: Date;
    try {
      await send(event);
      await waitCount("payments", 1);
      due = (await settledRow()).settlement_due_at;
    } finally {
      await first.stop();
    }
    expect((await settledRow()).status).toBe("PENDING");
    const second = await launch(env);
    try {
      await send({ ...event, event_id: randomUUID() });
      await eventually(async () =>
        (await settledRow())?.status === "SUCCEEDED" ? true : undefined,
      );
      await waitCount("processed_messages", 2);
      await new Promise((done) => setTimeout(done, 1500));
    } finally {
      await second.stop();
    }
    const row = await settledRow();
    expect(row.settlement_due_at).toEqual(due!);
    expect(row.updated_at.getTime()).toBeGreaterThanOrEqual(due!.getTime());
    expect(await count("payments")).toBe(1);
    const events = await settledOutbox();
    expect(events.map((e) => e.event_type)).toEqual(["PaymentSucceeded"]);
    await locksReleased();
  }, 60000);
});
