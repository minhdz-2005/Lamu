import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresOutboxRepository } from "../services/payment-service/src/infrastructure/outbox.repository";
import {
  isolatedDatabase,
  outbox,
  payment,
  prisma,
} from "./payment-database-helpers";

// PAY-10 relay storage (DEC-14): read the immutable snapshot outside a long
// transaction, then mark published in a short one after confirm.
describe("PAY-10 outbox storage on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const repository = new PostgresOutboxRepository(database);
  const ids = async () =>
    (
      await db.pool.query("SELECT id::text FROM outbox_events ORDER BY id")
    ).rows.map((row) => row.id as string);

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
  });
  afterAll(async () => {
    await database.$disconnect();
    await db.close();
  });

  it("lists unpublished rows in id order, up to the limit, with the stored snapshot", async () => {
    const owner = await payment(db.pool);
    const first = await outbox(db.pool, owner);
    const second = await outbox(db.pool, owner);
    const third = await outbox(db.pool, owner);
    const [firstId, secondId] = await ids();
    await db.pool.query(
      "UPDATE outbox_events SET published_at=clock_timestamp() WHERE event_id=$1",
      [second],
    );

    const rows = await repository.unpublished(5);
    expect(rows.map((row) => row.eventId)).toEqual([first, third]);
    expect(rows[0].id).toBe(firstId);
    expect(rows[0].id).not.toBe(secondId);
    const stored = (
      await db.pool.query(
        "SELECT payload, correlation_id, causation_id::text FROM outbox_events WHERE event_id=$1",
        [first],
      )
    ).rows[0];
    expect(rows[0]).toMatchObject({
      envelope: stored.payload,
      correlationId: stored.correlation_id,
      causationId: stored.causation_id,
    });
    expect(await repository.unpublished(1)).toHaveLength(1);
  });

  it("omits absent correlation and causation", async () => {
    const owner = await payment(db.pool);
    const eventId = await outbox(db.pool, owner);
    await db.pool.query(
      "DELETE FROM outbox_events WHERE event_id=$1 RETURNING payload",
      [eventId],
    );
    await db.pool.query(
      `INSERT INTO outbox_events(event_id,event_type,aggregate_id,aggregate_type,payload)
       VALUES($1,'PaymentSucceeded',$2,'payment','{"a":1}')`,
      [eventId, owner],
    );
    const [row] = await repository.unpublished(1);
    expect(row.correlationId).toBeUndefined();
    expect(row.causationId).toBeUndefined();
  });

  it("marks a row published once and never moves published_at", async () => {
    const owner = await payment(db.pool);
    await outbox(db.pool, owner);
    const [row] = await repository.unpublished(1);
    expect(await repository.markPublished(row.id)).toBe(true);
    const at = (await db.pool.query("SELECT published_at FROM outbox_events"))
      .rows[0].published_at;
    expect(at).toBeInstanceOf(Date);
    expect(await repository.markPublished(row.id)).toBe(false);
    expect(
      (await db.pool.query("SELECT published_at FROM outbox_events")).rows[0]
        .published_at,
    ).toEqual(at);
    expect(await repository.unpublished(5)).toEqual([]);
  });

  it.each([0, 1001, 1.5])("rejects batch size %p", async (limit) => {
    await expect(repository.unpublished(limit)).rejects.toThrow(
      "Invalid outbox batch size",
    );
  });

  it("rejects a malformed outbox id", async () => {
    await expect(repository.markPublished("1; DROP")).rejects.toThrow(
      "Invalid outbox id",
    );
  });
});
