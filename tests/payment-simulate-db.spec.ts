import { randomUUID } from "node:crypto";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresSettlementRepository } from "../services/payment-service/src/infrastructure/settlement.repository";
import type { Settlement } from "../services/payment-service/src/domain/payment";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

// PAY-11 storage: the manual trigger reuses the PAY-07 protocol but waits for
// the row lock (a caller needs an answer) and ignores the mock schedule.
describe("PAY-11 manual settlement on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const repository = new PostgresSettlementRepository(database);
  const success: Settlement = { outcome: "SUCCEEDED" };
  const failure: Settlement = { outcome: "FAILED", reason: "MOCK_DECLINED" };
  const eventOf = async (id: string) =>
    (
      await db.pool.query("SELECT event_id::text FROM payments WHERE id=$1", [
        id,
      ])
    ).rows[0].event_id as string;
  const state = async (id: string) =>
    (
      await db.pool.query(
        "SELECT status, failure_reason, provider_reference FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const outbox = async () =>
    (
      await db.pool.query(
        "SELECT event_type, aggregate_id::text FROM outbox_events ORDER BY id",
      )
    ).rows;
  const manual = async (id: string, settlement: Settlement) =>
    repository.settle(
      { paymentId: id, eventId: await eventOf(id) },
      settlement,
      "MANUAL",
    );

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

  it("finds the event of a payment, and nothing for an unknown or malformed id", async () => {
    const id = await payment(db.pool);
    expect(await repository.findEventId(id)).toBe(await eventOf(id));
    expect(await repository.findEventId(id.toUpperCase())).toBe(
      await eventOf(id),
    );
    expect(await repository.findEventId(randomUUID())).toBeNull();
    expect(await repository.findEventId("not-a-uuid")).toBeNull();
  });

  it("settles a payment before its mock due time and records the mock provider reference", async () => {
    const id = await payment(db.pool);
    expect(await manual(id, success)).toBe("SUCCEEDED");
    expect(await state(id)).toEqual({
      status: "SUCCEEDED",
      failure_reason: null,
      provider_reference: `MOCK-${id}`,
    });
    expect(await outbox()).toEqual([
      { event_type: "PaymentSucceeded", aggregate_id: id },
    ]);
  });

  it("settles a payment that has no schedule (manual provider mode)", async () => {
    const id = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET settlement_due_at=NULL WHERE id=$1",
      [id],
    );
    expect(await manual(id, failure)).toBe("FAILED");
    expect(await state(id)).toMatchObject({
      status: "FAILED",
      failure_reason: "MOCK_DECLINED",
      provider_reference: `MOCK-${id}`,
    });
    expect((await outbox())[0].event_type).toBe("PaymentFailed");
  });

  it("the scheduled path records the same provider reference", async () => {
    const id = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET settlement_due_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [id],
    );
    expect(
      await repository.settle(
        { paymentId: id, eventId: await eventOf(id) },
        success,
      ),
    ).toBe("SUCCEEDED");
    expect((await state(id)).provider_reference).toBe(`MOCK-${id}`);
  });

  it("fails a payment of a cancelled event without a provider reference or outbox", async () => {
    const id = await payment(db.pool);
    await db.pool.query(
      `INSERT INTO cancelled_events(event_id,cancelled_reason,cancelled_at,organization_id)
       VALUES($1,'Organizer cancelled',clock_timestamp(),gen_random_uuid())`,
      [await eventOf(id)],
    );
    expect(await manual(id, success)).toBe("CANCELLED");
    expect(await state(id)).toEqual({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
      provider_reference: null,
    });
    expect(await outbox()).toEqual([]);
  });

  it("reports ALREADY_FINAL for a second manual settlement and changes nothing", async () => {
    const id = await payment(db.pool);
    await manual(id, failure);
    expect(await manual(id, success)).toBe("ALREADY_FINAL");
    expect((await state(id)).status).toBe("FAILED");
    expect(await outbox()).toHaveLength(1);
  });

  // PAY-14 changes this on purpose: a late success is settled and refunded.
  it("settles a late success with a full refund and still accepts a late failure", async () => {
    const late = await payment(db.pool);
    const lateFailure = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET expires_at=clock_timestamp()-interval '1 second' WHERE id = ANY($1::uuid[])",
      [[late, lateFailure]],
    );
    expect(await manual(late, success)).toBe("LATE_SUCCEEDED");
    expect(await state(late)).toMatchObject({
      status: "SUCCEEDED",
      provider_reference: `MOCK-${late}`,
    });
    expect(
      (
        await db.pool.query(
          "SELECT amount::text, reason FROM refunds WHERE payment_id=$1",
          [late],
        )
      ).rows,
    ).toEqual([{ amount: "100.00", reason: "LATE_SUCCESS" }]);
    expect(await manual(lateFailure, failure)).toBe("FAILED");
  });

  it("waits for a row held by another transaction instead of skipping it", async () => {
    const id = await payment(db.pool);
    const holder = await db.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM payments WHERE id=$1 FOR UPDATE", [
        id,
      ]);
      let settled = false;
      const pending = manual(id, success).then((result) => {
        settled = true;
        return result;
      });
      await new Promise((done) => setTimeout(done, 300));
      expect(settled).toBe(false);
      await holder.query("COMMIT");
      expect(await pending).toBe("SUCCEEDED");
    } finally {
      holder.release();
    }
  });

  it("lets exactly one of a manual and a scheduled settler win, with one matching outbox row", async () => {
    for (let round = 0; round < 10; round++) {
      await db.pool.query("TRUNCATE payments, outbox_events CASCADE");
      const id = await payment(db.pool);
      await db.pool.query(
        "UPDATE payments SET settlement_due_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [id],
      );
      const eventId = await eventOf(id);
      const results = await Promise.all([
        repository.settle({ paymentId: id, eventId }, failure, "MANUAL"),
        repository.settle({ paymentId: id, eventId }, success),
      ]);
      const winners = results.filter(
        (r) => r === "SUCCEEDED" || r === "FAILED",
      );
      expect(winners).toHaveLength(1);
      expect(results.filter((r) => r === winners[0])).toHaveLength(1);
      const events = await outbox();
      expect(events).toHaveLength(1);
      expect(events[0].event_type).toBe(
        winners[0] === "SUCCEEDED" ? "PaymentSucceeded" : "PaymentFailed",
      );
      expect((await state(id)).status).toBe(winners[0]);
    }
  });
});
