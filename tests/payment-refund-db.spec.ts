import { randomUUID } from "node:crypto";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { eventLockKey } from "../services/payment-service/src/infrastructure/event-lock";
import { PostgresRefundRepository } from "../services/payment-service/src/infrastructure/refund.repository";
import { PostgresPaymentLookup } from "../services/payment-service/src/infrastructure/payment.repository";
import { validatePaymentEvent } from "../services/payment-service/src/messaging/contracts";
import type {
  RefundCommand,
  RefundResult,
} from "../services/payment-service/src/application/refund-payment";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

// PAY-13 on a real PostgreSQL: event lock -> payment FOR UPDATE -> SUM of
// SUCCEEDED refunds -> clock_timestamp() once -> refunds + RefundCompleted
// outbox + payments.updated_at, all in one transaction (BR-PAY-07, DEC-13/21).
describe("PAY-13 refund on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const repository = new PostgresRefundRepository(database);
  const lookup = new PostgresPaymentLookup(database);
  const ACTOR = "e0000000-0000-4000-8000-00000000000e";

  const command = (
    paymentId: string,
    amountMinor: bigint | null,
    overrides: Partial<RefundCommand> = {},
  ): RefundCommand => ({
    paymentId,
    amountMinor,
    reason: "OPS_REFUND",
    actorUserId: ACTOR,
    ...overrides,
  });
  async function settled(amount = "100.00", status = "SUCCEEDED") {
    const id = await payment(db.pool, amount);
    await db.pool.query(
      "UPDATE payments SET status=$2, failure_reason=$3 WHERE id=$1",
      [id, status, status === "FAILED" ? "MOCK_DECLINED" : null],
    );
    return id;
  }
  const paymentRow = async (id: string) =>
    (
      await db.pool.query(
        "SELECT status, failure_reason, updated_at FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const refunds = async (id?: string) =>
    (
      await db.pool.query(
        `SELECT id::text, payment_id::text, amount::text, status, currency, reason,
           actor_user_id::text, provider_reference, created_at
         FROM refunds ${id ? "WHERE payment_id=$1" : ""} ORDER BY created_at, id`,
        id ? [id] : [],
      )
    ).rows;
  const outbox = async () =>
    (
      await db.pool.query(
        `SELECT event_id::text, event_type, aggregate_id::text, aggregate_type, payload,
           correlation_id, causation_id::text, created_at, published_at
         FROM outbox_events ORDER BY id`,
      )
    ).rows;
  const refundedTotal = async (id: string) =>
    (
      await db.pool.query(
        "SELECT COALESCE(SUM(amount),0)::text AS total FROM refunds WHERE payment_id=$1 AND status='SUCCEEDED'",
        [id],
      )
    ).rows[0].total;
  const idleInTransaction = async () =>
    (
      await db.pool.query(
        `SELECT count(*)::int AS count FROM pg_stat_activity
         WHERE datname=current_database() AND state LIKE 'idle in transaction%'`,
      )
    ).rows[0].count;
  const refunded = (result: RefundResult) => {
    if (result.kind !== "REFUNDED")
      throw new Error("expected REFUNDED, got " + JSON.stringify(result));
    return result.refund;
  };

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
  });
  afterEach(async () => {
    expect(await idleInTransaction()).toBe(0);
  });
  afterAll(async () => {
    await database.$disconnect();
    await db.close();
  });

  it("refunds 30.00 of 100.00 with one contract-valid RefundCompleted (TC-PAY-13)", async () => {
    const id = await settled("100.00");
    const source = (
      await db.pool.query(
        `SELECT reservation_id::text, event_id::text, organization_id::text, correlation_id
         FROM payments WHERE id=$1`,
        [id],
      )
    ).rows[0];
    const before = (await paymentRow(id)).updated_at as Date;

    const refund = refunded(
      await repository.refund(
        command(id, 3000n, { reason: "Customer request" }),
      ),
    );
    expect(refund).toEqual({
      refundId: expect.any(String),
      paymentId: id,
      status: "SUCCEEDED",
      amount: "30.00",
      currency: "VND",
    });

    const [row, ...others] = await refunds(id);
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      id: refund.refundId,
      payment_id: id,
      amount: "30.00",
      status: "SUCCEEDED",
      currency: "VND",
      reason: "Customer request",
      actor_user_id: ACTOR,
      provider_reference: null,
    });

    const after = await paymentRow(id);
    expect(after.status).toBe("SUCCEEDED");
    expect(after.failure_reason).toBeNull();
    expect((after.updated_at as Date).getTime()).toBeGreaterThan(
      before.getTime(),
    );

    const [event, ...rest] = await outbox();
    expect(rest).toEqual([]);
    expect(validatePaymentEvent(event.payload)).toBe(true);
    expect(event).toMatchObject({
      event_type: "RefundCompleted",
      aggregate_id: refund.refundId,
      aggregate_type: "refund",
      correlation_id: source.correlation_id,
      // An HTTP command has no incoming event to cite (DEC-17).
      causation_id: null,
      published_at: null,
    });
    // One clock read (DEC-21): the refund row and the envelope share it.
    expect(event.created_at.toISOString()).toBe(row.created_at.toISOString());
    expect(event.payload).toEqual({
      event_id: event.event_id,
      event_type: "RefundCompleted",
      version: 1,
      occurred_at: row.created_at.toISOString(),
      aggregate_type: "refund",
      aggregate_id: refund.refundId,
      producer: "payment",
      payload: {
        refund_id: refund.refundId,
        payment_id: id,
        reservation_id: source.reservation_id,
        event_id: source.event_id,
        organization_id: source.organization_id,
        amount: "30.00",
        currency: "VND",
      },
    });
    expect((await lookup.findById(id))?.refundedAmount).toBe("30.00");
  });

  it("refunds the remaining 70.00 when no amount is given, then reports nothing left (TC-PAY-44)", async () => {
    const id = await settled("100.00");
    refunded(await repository.refund(command(id, 3000n)));
    const rest = refunded(await repository.refund(command(id, null)));
    expect(rest.amount).toBe("70.00");
    expect(await refundedTotal(id)).toBe("100.00");

    expect(await repository.refund(command(id, null))).toEqual({
      kind: "REJECTED",
      reason: "NOTHING_TO_REFUND",
    });
    expect(await repository.refund(command(id, 1n))).toEqual({
      kind: "REJECTED",
      reason: "REFUND_EXCEEDS_REMAINING",
    });
    expect(await refunds(id)).toHaveLength(2);
    expect(
      (await outbox()).map((event) => event.payload.payload.amount),
    ).toEqual(["30.00", "70.00"]);
    expect((await paymentRow(id)).status).toBe("SUCCEEDED");
  });

  it("rejects 71.00 when 70.00 remains and changes nothing (TC-PAY-14)", async () => {
    const id = await settled("100.00");
    refunded(await repository.refund(command(id, 3000n)));
    const before = await paymentRow(id);
    const outboxBefore = await outbox();

    expect(await repository.refund(command(id, 7100n))).toEqual({
      kind: "REJECTED",
      reason: "REFUND_EXCEEDS_REMAINING",
    });
    expect(await refunds(id)).toHaveLength(1);
    expect(await outbox()).toEqual(outboxBefore);
    expect(await paymentRow(id)).toEqual(before);
  });

  it("ignores FAILED refunds when computing the remaining amount", async () => {
    const id = await settled("100.00");
    await db.pool.query(
      `INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,90.00,'FAILED','PROVIDER_ERROR')`,
      [id],
    );
    const refund = refunded(await repository.refund(command(id, null)));
    expect(refund.amount).toBe("100.00");
    expect(await refundedTotal(id)).toBe("100.00");
  });

  it.each([
    ["PENDING", "PENDING"],
    ["FAILED", "FAILED"],
  ])("refuses a %s payment without any write", async (_label, status) => {
    const id = await settled("100.00", status);
    const before = await paymentRow(id);
    expect(await repository.refund(command(id, null))).toEqual({
      kind: "REJECTED",
      reason: "PAYMENT_NOT_SUCCEEDED",
    });
    expect(await refunds()).toEqual([]);
    expect(await outbox()).toEqual([]);
    expect(await paymentRow(id)).toEqual(before);
  });

  it.each([
    ["an unknown payment", () => randomUUID()],
    ["a malformed id", () => "nope"],
  ])("reports %s as NOT_FOUND", async (_label, id) => {
    expect(await repository.refund(command(id(), null))).toEqual({
      kind: "NOT_FOUND",
    });
    expect(await refunds()).toEqual([]);
  });

  it("accepts an upper-case payment id and records an automatic refund without actor", async () => {
    const id = await settled("100.00");
    const refund = refunded(
      await repository.refund(
        command(id.toUpperCase(), null, {
          actorUserId: null,
          reason: "LATE_SUCCESS",
        }),
      ),
    );
    expect(refund.paymentId).toBe(id);
    expect(await refunds(id)).toEqual([
      expect.objectContaining({ actor_user_id: null, reason: "LATE_SUCCESS" }),
    ]);
  });

  it("waits for the event lock before reading the payment (DEC-13)", async () => {
    const id = await settled("100.00");
    const eventId = (
      await db.pool.query("SELECT event_id::text FROM payments WHERE id=$1", [
        id,
      ])
    ).rows[0].event_id;
    const holder = await db.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        eventLockKey(eventId).toString(),
      ]);
      let done = false;
      const pending = repository.refund(command(id, null)).then((result) => {
        done = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(done).toBe(false);
      expect(await refunds()).toEqual([]);
      // While it waits, another writer refunds part of the payment; the
      // waiting refund must see it after the lock, not a stale balance.
      await holder.query(
        `INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,40.00,'SUCCEEDED','OPS_REFUND')`,
        [id],
      );
      await holder.query("COMMIT");
      expect(refunded(await pending).amount).toBe("60.00");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
    expect(await refundedTotal(id)).toBe("100.00");
  });

  it("never refunds more than was collected under concurrent 70.00 + 70.00 (TC-PAY-16)", async () => {
    for (let round = 0; round < 10; round++) {
      await db.pool.query("TRUNCATE refunds, outbox_events, payments CASCADE");
      const id = await settled("100.00");
      const results = await Promise.all([
        repository.refund(command(id, 7000n)),
        repository.refund(command(id, 7000n)),
      ]);
      expect(results.filter((r) => r.kind === "REFUNDED")).toHaveLength(1);
      expect(results.filter((r) => r.kind === "REJECTED")).toEqual([
        { kind: "REJECTED", reason: "REFUND_EXCEEDS_REMAINING" },
      ]);
      expect(await refundedTotal(id)).toBe("70.00");
      expect(await outbox()).toHaveLength(1);
      expect((await paymentRow(id)).status).toBe("SUCCEEDED");
    }
  }, 30000);

  it("keeps the sum within the payment under a concurrent full and partial refund (TC-PAY-44 race)", async () => {
    for (let round = 0; round < 10; round++) {
      await db.pool.query("TRUNCATE refunds, outbox_events, payments CASCADE");
      const id = await settled("100.00");
      const results = await Promise.all([
        repository.refund(command(id, null, { actorUserId: null })),
        repository.refund(command(id, 3000n)),
      ]);
      const done = results.filter((r) => r.kind === "REFUNDED");
      expect(done.length).toBeGreaterThanOrEqual(1);
      expect(await refundedTotal(id)).toBe("100.00");
      expect(await outbox()).toHaveLength(done.length);
    }
  }, 30000);

  it("rolls back the refund and updated_at when the outbox insert fails (TC-PAY-48)", async () => {
    const id = await settled("100.00");
    const before = await paymentRow(id);
    await db.pool.query(
      "ALTER TABLE outbox_events ADD CONSTRAINT test_block_refund CHECK (event_type <> 'RefundCompleted')",
    );
    try {
      await expect(repository.refund(command(id, 3000n))).rejects.toThrow();
    } finally {
      await db.pool.query(
        "ALTER TABLE outbox_events DROP CONSTRAINT test_block_refund",
      );
    }
    expect(await refunds()).toEqual([]);
    expect(await outbox()).toEqual([]);
    expect(await paymentRow(id)).toEqual(before);
    // The same request then succeeds cleanly.
    expect(refunded(await repository.refund(command(id, 3000n))).amount).toBe(
      "30.00",
    );
  });

  it("rolls back everything when the payment touch fails after the refund insert (TC-PAY-48)", async () => {
    const id = await settled("100.00");
    const before = await paymentRow(id);
    await db.pool.query(
      `CREATE FUNCTION test_block_touch() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'blocked' USING ERRCODE='23514'; END; $$`,
    );
    await db.pool.query(
      "CREATE TRIGGER test_block_touch BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION test_block_touch()",
    );
    try {
      await expect(repository.refund(command(id, null))).rejects.toThrow();
    } finally {
      await db.pool.query("DROP TRIGGER test_block_touch ON payments");
      await db.pool.query("DROP FUNCTION test_block_touch()");
    }
    expect(await refunds()).toEqual([]);
    expect(await outbox()).toEqual([]);
    expect(await paymentRow(id)).toEqual(before);
  });
});
