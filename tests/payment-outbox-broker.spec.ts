import { randomUUID } from "node:crypto";
import type { Channel, ChannelModel } from "amqplib";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresOutboxRepository } from "../services/payment-service/src/infrastructure/outbox.repository";
import { PostgresSettlementRepository } from "../services/payment-service/src/infrastructure/settlement.repository";
import { confirmPublisher } from "../services/payment-service/src/messaging/confirm-publisher";
import {
  startOutboxRelay,
  type RelayFailure,
} from "../services/payment-service/src/messaging/outbox.worker";
import { declarePaymentTopology } from "../services/payment-service/src/messaging/topology";
import { eventFixture } from "./payment-event-fixtures";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";
import {
  eventually,
  getEventually,
  IsolatedPaymentBroker,
} from "./payment-broker-helpers";

// PAY-10 on real PostgreSQL and RabbitMQ: publish after commit, confirm
// before mark, same event_id on every retry (TC-PAY-19/20/39/42).
describe("PAY-10 outbox relay on real PostgreSQL/RabbitMQ", () => {
  const db = isolatedDatabase();
  const broker = new IsolatedPaymentBroker();
  const database = createPaymentDatabase(db.url);
  const outboxRepository = new PostgresOutboxRepository(database);
  const settlements = new PostgresSettlementRepository(database);
  let connection: ChannelModel;
  let observer: Channel;
  let relays: { stop(): Promise<void> }[] = [];
  let observed: string[] = [];

  async function settledPayment(outcome: "SUCCEEDED" | "FAILED") {
    const id = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET correlation_id='checkout-context', settlement_due_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [id],
    );
    const eventId = (
      await db.pool.query("SELECT event_id::text FROM payments WHERE id=$1", [
        id,
      ])
    ).rows[0].event_id;
    await settlements.settle(
      { paymentId: id, eventId },
      outcome === "SUCCEEDED"
        ? { outcome }
        : { outcome, reason: "MOCK_DECLINED" },
    );
    return (
      await db.pool.query(
        "SELECT id::text, event_id::text, payload, causation_id::text FROM outbox_events WHERE aggregate_id=$1",
        [id],
      )
    ).rows[0];
  }
  async function start(
    model: ChannelModel = connection,
    reports: RelayFailure[] = [],
  ) {
    const channel = await model.createConfirmChannel();
    channel.on("error", () => undefined);
    const relay = startOutboxRelay(
      outboxRepository,
      confirmPublisher(channel, { confirmTimeoutMs: 2000 }),
      { intervalMs: 50, batchSize: 10, report: (f) => reports.push(f) },
    );
    relays.push({
      async stop() {
        await relay.stop();
        await channel.close().catch(() => undefined);
      },
    });
    return reports;
  }
  const publishedAt = async (eventId: string) =>
    (
      await db.pool.query(
        "SELECT published_at FROM outbox_events WHERE event_id=$1",
        [eventId],
      )
    ).rows[0].published_at as Date | null;
  async function observe(route: string) {
    const { queue } = await observer.assertQueue("", {
      exclusive: true,
      autoDelete: true,
    });
    await observer.bindQueue(queue, "luma.payment", route);
    observed.push(queue);
    return queue;
  }

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    await broker.start();
    connection = await broker.connection();
    const setup = await connection.createChannel();
    await declarePaymentTopology(setup);
    await setup.close();
  }, 120000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
    observer = await connection.createChannel();
  });
  afterEach(async () => {
    for (const relay of relays) await relay.stop();
    relays = [];
    // Exclusive queues outlive their channel until the connection closes.
    for (const queue of observed)
      await observer.deleteQueue(queue).catch(() => undefined);
    observed = [];
    await observer.close().catch(() => undefined);
  });
  afterAll(async () => {
    await database.$disconnect();
    try {
      await broker.dispose();
    } finally {
      await db.close();
    }
  }, 30000);

  it("publishes committed results in id order with exact bytes and metadata, then marks them", async () => {
    const succeeded = await observe("payment.succeeded.v1");
    const failed = await observe("payment.failed.v1");
    const first = await settledPayment("SUCCEEDED");
    const second = await settledPayment("FAILED");
    await start();

    const delivered = await getEventually(observer, succeeded);
    expect(JSON.parse(delivered.content.toString())).toEqual(first.payload);
    expect(delivered.properties).toMatchObject({
      messageId: first.event_id,
      type: "PaymentSucceeded",
      deliveryMode: 2,
      contentType: "application/json",
      correlationId: "checkout-context",
      headers: { causation_id: first.causation_id },
      timestamp: Math.floor(Date.parse(first.payload.occurred_at) / 1000),
    });
    const failure = await getEventually(observer, failed);
    expect(failure.properties.messageId).toBe(second.event_id);
    await eventually(async () =>
      (await publishedAt(second.event_id)) ? true : undefined,
    );
    expect(await publishedAt(first.event_id)).toBeInstanceOf(Date);
    expect((await publishedAt(first.event_id))!.getTime()).toBeLessThanOrEqual(
      (await publishedAt(second.event_id))!.getTime(),
    );
  });

  it("keeps an unroutable PaymentSucceeded unpublished until a consumer queue exists, then sends the same event_id", async () => {
    const row = await settledPayment("SUCCEEDED");
    const reports = await start();
    await eventually(async () =>
      reports.some((r) => r.kind === "unroutable") ? true : undefined,
    );
    expect(await publishedAt(row.event_id)).toBeNull();
    const queue = await observe("payment.succeeded.v1");
    const delivered = await getEventually(observer, queue);
    expect(delivered.properties.messageId).toBe(row.event_id);
    await eventually(async () =>
      (await publishedAt(row.event_id)) ? true : undefined,
    );
    expect(reports).toContainEqual({ kind: "unroutable", outbox_id: row.id });
  });

  it("publishes RefundCompleted without any consumer (mandatory=false) and marks it", async () => {
    const owner = await payment(db.pool);
    const envelope = {
      ...eventFixture("RefundCompleted"),
      event_id: randomUUID(),
    };
    await db.pool.query(
      `INSERT INTO outbox_events(event_id,event_type,aggregate_id,aggregate_type,payload)
       VALUES($1,'RefundCompleted',$2,'refund',$3)`,
      [envelope.event_id, owner, JSON.stringify(envelope)],
    );
    const reports = await start();
    await eventually(async () =>
      (await publishedAt(envelope.event_id)) ? true : undefined,
    );
    expect(reports).toEqual([]);
  });

  it("leaves rows unpublished while the broker is down and publishes them after recovery (TC-PAY-19/20)", async () => {
    const queue = "payment-outbox-recovery";
    const setup = await connection.createChannel();
    await setup.assertQueue(queue, { durable: true });
    await setup.bindQueue(queue, "luma.payment", "payment.succeeded.v1");
    await setup.close();
    const doomed = await broker.connection();
    const reports = await start(doomed);
    await broker.restart();
    const row = await settledPayment("SUCCEEDED");
    await eventually(async () =>
      reports.some((r) => r.kind === "publish-failed") ? true : undefined,
    );
    expect(await publishedAt(row.event_id)).toBeNull();
    connection = await broker.connection();
    observer = await connection.createChannel();
    await start(connection);
    const delivered = await getEventually(observer, queue);
    expect(delivered.properties.messageId).toBe(row.event_id);
    await eventually(async () =>
      (await publishedAt(row.event_id)) ? true : undefined,
    );
    await observer.deleteQueue(queue);
  }, 120000);

  it("republishes with the same event_id when the mark fails after the confirm (TC-PAY-39)", async () => {
    const queue = await observe("payment.succeeded.v1");
    const row = await settledPayment("SUCCEEDED");
    await db.pool.query(
      "ALTER TABLE outbox_events ADD CONSTRAINT test_block_mark CHECK (published_at IS NULL) NOT VALID",
    );
    const reports = await start();
    try {
      const first = await getEventually(observer, queue);
      expect(first.properties.messageId).toBe(row.event_id);
      await eventually(async () =>
        reports.some((r) => r.kind === "mark-failed") ? true : undefined,
      );
      expect(await publishedAt(row.event_id)).toBeNull();
    } finally {
      await db.pool.query(
        "ALTER TABLE outbox_events DROP CONSTRAINT test_block_mark",
      );
    }
    const again = await getEventually(observer, queue);
    expect(again.properties.messageId).toBe(row.event_id);
    expect(again.content).toEqual(Buffer.from(JSON.stringify(row.payload)));
    await eventually(async () =>
      (await publishedAt(row.event_id)) ? true : undefined,
    );
  });

  it("holds no database lock or transaction while waiting for the broker", async () => {
    await observe("payment.succeeded.v1");
    const row = await settledPayment("SUCCEEDED");
    await start();
    await eventually(async () =>
      (await publishedAt(row.event_id)) ? true : undefined,
    );
    const open = await db.pool.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname=current_database() AND state LIKE 'idle in transaction%'`,
    );
    expect(open.rows[0].n).toBe(0);
  });
});
