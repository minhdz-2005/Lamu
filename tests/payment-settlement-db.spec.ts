import { randomUUID } from "node:crypto";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { eventLockKey } from "../services/payment-service/src/infrastructure/event-lock";
import { PostgresSettlementRepository } from "../services/payment-service/src/infrastructure/settlement.repository";
import { validatePaymentEvent } from "../services/payment-service/src/messaging/contracts";
import type { Settlement } from "../services/payment-service/src/domain/payment";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

// PAY-07/08/09 on a real PostgreSQL: event lock -> row lock -> reread ->
// clock_timestamp() once -> finalizePayment -> outbox only when APPLIED.
describe("PAY-07/08/09 settlement on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const repository = new PostgresSettlementRepository(database);
  const success: Settlement = { outcome: "SUCCEEDED" };
  const failure: Settlement = { outcome: "FAILED", reason: "MOCK_DECLINED" };

  // Times are relative to the database clock, the only decision clock.
  async function schedule(id: string, due: string | null, expires: string) {
    await db.pool.query(
      `UPDATE payments SET settlement_due_at=${due === null ? "NULL" : `clock_timestamp()+interval '${due}'`},
        expires_at=clock_timestamp()+interval '${expires}' WHERE id=$1`,
      [id],
    );
  }
  async function duePayment(amount = "100.00") {
    const id = await payment(db.pool, amount);
    await schedule(id, "-1 second", "120 seconds");
    return id;
  }
  async function candidate(id: string) {
    const row = (
      await db.pool.query(
        "SELECT id AS payment_id, event_id::text FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
    return { paymentId: row.payment_id, eventId: row.event_id };
  }
  const settle = async (id: string, settlement: Settlement) =>
    repository.settle(await candidate(id), settlement);
  const row = async (id: string) =>
    (
      await db.pool.query(
        "SELECT status, failure_reason FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const outbox = async () =>
    (
      await db.pool.query(
        `SELECT event_id::text, event_type, aggregate_id::text, aggregate_type, payload,
           correlation_id, causation_id::text, created_at, published_at FROM outbox_events ORDER BY id`,
      )
    ).rows;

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

  it("settles a due success with one contract-valid PaymentSucceeded in the same transaction (PAY-08)", async () => {
    const id = await duePayment("300000.00");
    const source = (
      await db.pool.query(
        "SELECT reservation_id::text, event_id::text, correlation_id, origin_message_id::text FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
    expect(await settle(id, success)).toBe("SUCCEEDED");
    expect(await row(id)).toEqual({
      status: "SUCCEEDED",
      failure_reason: null,
    });
    const [event, ...rest] = await outbox();
    expect(rest).toEqual([]);
    expect(validatePaymentEvent(event.payload)).toBe(true);
    expect(event).toMatchObject({
      event_type: "PaymentSucceeded",
      aggregate_id: id,
      aggregate_type: "payment",
      correlation_id: source.correlation_id,
      causation_id: source.origin_message_id,
      published_at: null,
    });
    expect(event.payload).toEqual({
      event_id: event.event_id,
      event_type: "PaymentSucceeded",
      version: 1,
      occurred_at: event.created_at.toISOString(),
      aggregate_type: "payment",
      aggregate_id: id,
      producer: "payment",
      payload: {
        payment_id: id,
        reservation_id: source.reservation_id,
        event_id: source.event_id,
        amount: "300000.00",
        currency: "VND",
      },
    });
  });

  it("settles a failure with a PaymentFailed carrying the reason (PAY-09)", async () => {
    const id = await duePayment();
    expect(await settle(id, failure)).toBe("FAILED");
    expect(await row(id)).toEqual({
      status: "FAILED",
      failure_reason: "MOCK_DECLINED",
    });
    const events = await outbox();
    expect(events.map((event) => event.event_type)).toEqual(["PaymentFailed"]);
    expect(validatePaymentEvent(events[0].payload)).toBe(true);
    expect(events[0].payload.payload.failure_reason).toBe("MOCK_DECLINED");
  });

  it("leaves a payment that is not yet due untouched", async () => {
    const id = await payment(db.pool);
    await schedule(id, "30 seconds", "120 seconds");
    expect(await settle(id, success)).toBe("NOT_DUE");
    expect((await row(id)).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
  });

  it("keeps a late success PENDING without PaymentSucceeded (BR-PAY-04, PAY-14 pending)", async () => {
    const id = await payment(db.pool);
    await schedule(id, "-10 seconds", "-1 second");
    expect(await settle(id, success)).toBe("EXPIRED");
    expect((await row(id)).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
  });

  it("fails a payment of a cancelled event with EVENT_CANCELLED and no outbox", async () => {
    const id = await duePayment();
    await db.pool.query(
      `INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at)
       SELECT event_id, organization_id, 'Venue closed', clock_timestamp() FROM payments WHERE id=$1`,
      [id],
    );
    expect(await settle(id, success)).toBe("CANCELLED");
    expect(await row(id)).toEqual({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
    });
    expect(await outbox()).toEqual([]);
  });

  it("is a no-op for a final payment and writes no second outbox row", async () => {
    const id = await duePayment();
    expect(await settle(id, success)).toBe("SUCCEEDED");
    expect(await settle(id, failure)).toBe("ALREADY_FINAL");
    expect(await settle(id, success)).toBe("ALREADY_FINAL");
    expect(await row(id)).toEqual({
      status: "SUCCEEDED",
      failure_reason: null,
    });
    expect(await outbox()).toHaveLength(1);
  });

  it.each([
    [
      "an unknown payment",
      () => ({ paymentId: randomUUID(), eventId: randomUUID() }),
    ],
    ["a malformed id", () => ({ paymentId: "nope", eventId: randomUUID() })],
  ])("reports %s as NOT_FOUND", async (_label, input) => {
    expect(await repository.settle(input(), success)).toBe("NOT_FOUND");
    expect(await outbox()).toEqual([]);
  });

  it("reports NOT_FOUND when the candidate's event does not match the row", async () => {
    const id = await duePayment();
    expect(
      await repository.settle(
        { paymentId: id, eventId: randomUUID() },
        success,
      ),
    ).toBe("NOT_FOUND");
    expect((await row(id)).status).toBe("PENDING");
  });

  it("waits for the event lock before touching the payment (DEC-13)", async () => {
    const id = await duePayment();
    const target = await candidate(id);
    const holder = await db.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        eventLockKey(target.eventId).toString(),
      ]);
      let done = false;
      const pending = repository.settle(target, success).then((result) => {
        done = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(done).toBe(false);
      expect((await row(id)).status).toBe("PENDING");
      await holder.query("COMMIT");
      expect(await pending).toBe("SUCCEEDED");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });

  it("skips a row locked by another transaction instead of waiting (SKIP LOCKED)", async () => {
    const id = await duePayment();
    const holder = await db.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM payments WHERE id=$1 FOR UPDATE", [
        id,
      ]);
      const started = Date.now();
      expect(await settle(id, success)).toBe("LOCKED");
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect((await row(id)).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
  });

  it("lets exactly one of two concurrent settlers win, with one outbox row", async () => {
    for (let round = 0; round < 10; round++) {
      await db.pool.query("TRUNCATE outbox_events, payments CASCADE");
      const id = await duePayment();
      const target = await candidate(id);
      const results = await Promise.all([
        repository.settle(target, success),
        repository.settle(target, failure),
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
      expect((await row(id)).status).toBe(winners[0]);
    }
  }, 30000);

  it("rolls back the status when the outbox insert fails", async () => {
    const id = await duePayment();
    await db.pool.query(
      "ALTER TABLE outbox_events ADD CONSTRAINT test_block_outbox CHECK (event_type <> 'PaymentSucceeded')",
    );
    try {
      await expect(settle(id, success)).rejects.toThrow();
    } finally {
      await db.pool.query(
        "ALTER TABLE outbox_events DROP CONSTRAINT test_block_outbox",
      );
    }
    expect((await row(id)).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
  });

  describe("due candidates", () => {
    it("lists due, unexpired PENDING payments by due time, up to the limit", async () => {
      const first = await payment(db.pool);
      await schedule(first, "-3 seconds", "120 seconds");
      const second = await payment(db.pool);
      await schedule(second, "-2 seconds", "120 seconds");
      const third = await payment(db.pool);
      await schedule(third, "-1 seconds", "120 seconds");
      const notDue = await payment(db.pool);
      await schedule(notDue, "60 seconds", "120 seconds");
      const manual = await payment(db.pool);
      await schedule(manual, null, "120 seconds");
      const expired = await payment(db.pool);
      await schedule(expired, "-5 seconds", "-1 second");
      const done = await duePayment();
      await settle(done, success);

      const listed = await repository.dueCandidates(2);
      expect(listed).toEqual([await candidate(first), await candidate(second)]);
      expect(
        (await repository.dueCandidates(50)).map((c) => c.paymentId),
      ).toEqual([first, second, third]);
    });

    it("rejects a non-positive limit", async () => {
      await expect(repository.dueCandidates(0)).rejects.toThrow(
        "Invalid settlement batch size",
      );
    });
  });
});
