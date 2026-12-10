import { randomUUID } from "node:crypto";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { eventLockKey } from "../services/payment-service/src/infrastructure/event-lock";
import { PostgresCancellationRepository } from "../services/payment-service/src/infrastructure/cancellation.repository";
import { PostgresSettlementRepository } from "../services/payment-service/src/infrastructure/settlement.repository";
import { PostgresRefundRepository } from "../services/payment-service/src/infrastructure/refund.repository";
import { PostgresPaymentRepository } from "../services/payment-service/src/infrastructure/payment.repository";
import { validatePaymentEvent } from "../services/payment-service/src/messaging/contracts";
import type { EventCancellation } from "../services/payment-service/src/application/cancel-event-payments";
import { isolatedDatabase, prisma } from "./payment-database-helpers";

type Queryable = { query: (text: string, values?: unknown[]) => Promise<any> };

// PAY-15 on a real PostgreSQL: event lock -> dedupe -> tombstone -> every
// payment of the event FOR UPDATE -> clock_timestamp() once -> PENDING fails
// as EVENT_CANCELLED (no event) and SUCCEEDED refunds its remainder with
// RefundCompleted, all in one transaction (BR-PAY-05/06, DEC-13/19/21).
describe("PAY-15 EventCancelled on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const repository = new PostgresCancellationRepository(database);
  const settlements = new PostgresSettlementRepository(database);
  const refundsRepository = new PostgresRefundRepository(database);
  const creations = new PostgresPaymentRepository(database);
  const EVENT = "50000000-0000-4000-8000-0000000000aa";
  const ORG = "30000000-0000-4000-8000-0000000000aa";

  const cancellation = (
    overrides: Partial<EventCancellation> = {},
  ): EventCancellation => ({
    messageId: randomUUID(),
    eventId: EVENT,
    organizationId: ORG,
    cancelledReason: "Speaker unavailable",
    cancelledAt: "2026-11-23T00:00:00Z",
    ...overrides,
  });
  async function pay(
    status = "PENDING",
    amount = "100.00",
    options: { event?: string; org?: string; client?: Queryable } = {},
  ) {
    const id = randomUUID(),
      reservation = randomUUID(),
      client = options.client ?? db.pool;
    await client.query(
      `INSERT INTO payments(id,reservation_id,event_id,organization_id,user_id,amount,currency,
        status,idempotency_key,origin_message_id,expires_at,settlement_due_at,correlation_id,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,'VND','PENDING',$2,$7,now()+interval '120 seconds',
         now()+interval '1 second',$8,'2000-01-01T00:00:00Z')`,
      [
        id,
        reservation,
        options.event ?? EVENT,
        options.org ?? ORG,
        randomUUID(),
        amount,
        randomUUID(),
        "corr-" + id,
      ],
    );
    if (status !== "PENDING")
      await client.query(
        `UPDATE payments SET status=$2, failure_reason=$3, provider_reference=$4
         WHERE id=$1`,
        [
          id,
          status,
          status === "FAILED" ? "MOCK_DECLINED" : null,
          status === "SUCCEEDED" ? "MOCK-" + id : null,
        ],
      );
    return id;
  }
  const row = async (id: string) =>
    (
      await db.pool.query(
        "SELECT status, failure_reason, provider_reference FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const refunds = async (id?: string) =>
    (
      await db.pool.query(
        `SELECT id::text, payment_id::text, amount::text, status, currency, reason,
           actor_user_id::text, created_at
         FROM refunds ${id ? "WHERE payment_id=$1" : ""} ORDER BY created_at, id`,
        id ? [id] : [],
      )
    ).rows;
  const refundedTotal = async (id: string) =>
    (
      await db.pool.query(
        "SELECT COALESCE(SUM(amount),0)::text AS total FROM refunds WHERE payment_id=$1 AND status='SUCCEEDED'",
        [id],
      )
    ).rows[0].total;
  const outbox = async () =>
    (
      await db.pool.query(
        `SELECT event_type, aggregate_id::text, aggregate_type, payload, correlation_id,
           causation_id::text, created_at
         FROM outbox_events ORDER BY id`,
      )
    ).rows;
  const tombstones = async () =>
    (
      await db.pool.query(
        `SELECT event_id::text, cancelled_reason, organization_id::text,
           to_char(cancelled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS cancelled_at
         FROM cancelled_events`,
      )
    ).rows;
  const markers = async () =>
    (
      await db.pool.query(
        "SELECT message_id::text FROM processed_messages ORDER BY message_id",
      )
    ).rows.map((r: { message_id: string }) => r.message_id);
  const idleInTransaction = async () =>
    (
      await db.pool.query(
        `SELECT count(*)::int AS count FROM pg_stat_activity
         WHERE datname=current_database() AND state LIKE 'idle in transaction%'`,
      )
    ).rows[0].count;
  const waitingOnAdvisory = async () => {
    for (let i = 0; i < 200; i++) {
      const { rows } = await db.pool.query(
        "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted",
      );
      if (rows[0].n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("cancellation never waited for the event lock");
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

  it("refunds 100% of a SUCCEEDED payment with one contract-valid RefundCompleted (TC-PAY-10)", async () => {
    const id = await pay("SUCCEEDED", "150000.00");
    const input = cancellation();
    expect(await repository.cancelEvent(input)).toEqual({
      kind: "APPLIED",
      failed: 0,
      refunded: 1,
    });
    expect(await row(id)).toEqual({
      status: "SUCCEEDED",
      failure_reason: null,
      provider_reference: "MOCK-" + id,
    });
    const [refund] = await refunds(id);
    expect(refund).toMatchObject({
      amount: "150000.00",
      status: "SUCCEEDED",
      currency: "VND",
      reason: "EVENT_CANCELLED",
      actor_user_id: null,
    });
    const [event] = await outbox();
    expect(event).toMatchObject({
      event_type: "RefundCompleted",
      aggregate_type: "refund",
      aggregate_id: refund.id,
      correlation_id: "corr-" + id,
      // DEC-17: the action comes from the cancellation message.
      causation_id: input.messageId,
    });
    expect(validatePaymentEvent(event.payload)).toBe(true);
    expect(event.payload.payload).toMatchObject({
      refund_id: refund.id,
      payment_id: id,
      event_id: EVENT,
      amount: "150000.00",
      currency: "VND",
    });
    expect(new Date(event.payload.occurred_at)).toEqual(refund.created_at);
    expect(await outbox()).toHaveLength(1);
  });

  it("refunds only the remaining 70.00 after an earlier 30.00 refund (TC-PAY-44)", async () => {
    const id = await pay("SUCCEEDED", "100.00");
    await refundsRepository.refund({
      paymentId: id,
      amountMinor: 3000n,
      reason: "OPS_REFUND",
      actorUserId: null,
    });
    await repository.cancelEvent(cancellation());
    expect((await refunds(id)).map((r) => [r.amount, r.reason])).toEqual([
      ["30.00", "OPS_REFUND"],
      ["70.00", "EVENT_CANCELLED"],
    ]);
    expect(await refundedTotal(id)).toBe("100.00");
  });

  it("fails a PENDING payment as EVENT_CANCELLED without PaymentFailed (TC-PAY-11)", async () => {
    const id = await pay("PENDING");
    expect(await repository.cancelEvent(cancellation())).toEqual({
      kind: "APPLIED",
      failed: 1,
      refunded: 0,
    });
    expect(await row(id)).toEqual({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
      provider_reference: null,
    });
    expect(await refunds()).toEqual([]);
    expect(await outbox()).toEqual([]);
  });

  it("leaves FAILED and fully refunded payments alone", async () => {
    const failed = await pay("FAILED");
    const done = await pay("SUCCEEDED", "100.00");
    await refundsRepository.refund({
      paymentId: done,
      amountMinor: null,
      reason: "OPS_REFUND",
      actorUserId: null,
    });
    await db.pool.query("DELETE FROM outbox_events");
    expect(await repository.cancelEvent(cancellation())).toEqual({
      kind: "APPLIED",
      failed: 0,
      refunded: 0,
    });
    expect(await row(failed)).toMatchObject({
      status: "FAILED",
      failure_reason: "MOCK_DECLINED",
    });
    expect(await refunds(done)).toHaveLength(1);
    expect(await outbox()).toEqual([]);
  });

  it("handles every payment of the event in one transaction and one decision clock", async () => {
    const pending = [await pay("PENDING"), await pay("PENDING", "20.00")];
    const succeeded = [
      await pay("SUCCEEDED", "10.00"),
      await pay("SUCCEEDED", "250.00"),
    ];
    const failed = await pay("FAILED");
    expect(await repository.cancelEvent(cancellation())).toEqual({
      kind: "APPLIED",
      failed: 2,
      refunded: 2,
    });
    for (const id of pending)
      expect((await row(id)).failure_reason).toBe("EVENT_CANCELLED");
    expect((await row(failed)).failure_reason).toBe("MOCK_DECLINED");
    const all = await refunds();
    expect(all.map((r) => r.payment_id).sort()).toEqual([...succeeded].sort());
    // DEC-21: clock_timestamp() is read once for the whole cancellation.
    expect(new Set(all.map((r) => r.created_at.getTime())).size).toBe(1);
    expect(
      new Set((await outbox()).map((e) => e.created_at.getTime())).size,
    ).toBe(1);
  });

  it("does not touch payments of another event", async () => {
    const other = await pay("PENDING", "100.00", { event: randomUUID() });
    const otherPaid = await pay("SUCCEEDED", "100.00", {
      event: randomUUID(),
    });
    await repository.cancelEvent(cancellation());
    expect((await row(other)).status).toBe("PENDING");
    expect(await refunds(otherPaid)).toEqual([]);
    expect(await outbox()).toEqual([]);
  });

  it("stores the tombstone, the full reason and the dedupe marker", async () => {
    const input = cancellation();
    await repository.cancelEvent(input);
    expect(await tombstones()).toEqual([
      {
        event_id: EVENT,
        cancelled_reason: "Speaker unavailable",
        organization_id: ORG,
        cancelled_at: "2026-11-23T00:00:00Z",
      },
    ]);
    expect(await markers()).toEqual([input.messageId]);
  });

  it("keeps a 300-character reason whole on the tombstone and short on the payment (TC-PAY-43)", async () => {
    const id = await pay("PENDING");
    const reason = "Hủy vì bão ".repeat(30).slice(0, 300);
    expect([...reason]).toHaveLength(300);
    await repository.cancelEvent(cancellation({ cancelledReason: reason }));
    expect((await tombstones())[0].cancelled_reason).toBe(reason);
    expect((await row(id)).failure_reason).toBe("EVENT_CANCELLED");
  });

  it("replays the same message as a duplicate without a second refund (TC-PAY-12)", async () => {
    const id = await pay("SUCCEEDED", "100.00");
    const input = cancellation();
    await repository.cancelEvent(input);
    expect(await repository.cancelEvent(input)).toEqual({
      kind: "DUPLICATE",
    });
    expect(await refunds(id)).toHaveLength(1);
    expect(await outbox()).toHaveLength(1);
  });

  it("re-applies a second cancellation message idempotently and keeps the first tombstone", async () => {
    const id = await pay("SUCCEEDED", "100.00");
    const first = cancellation();
    const second = cancellation({
      cancelledReason: "Another reason",
      cancelledAt: "2026-11-24T00:00:00Z",
    });
    await repository.cancelEvent(first);
    expect(await repository.cancelEvent(second)).toEqual({
      kind: "APPLIED",
      failed: 0,
      refunded: 0,
    });
    expect(await refundedTotal(id)).toBe("100.00");
    expect(await outbox()).toHaveLength(1);
    expect(await tombstones()).toEqual([
      expect.objectContaining({
        cancelled_reason: "Speaker unavailable",
        cancelled_at: "2026-11-23T00:00:00Z",
      }),
    ]);
    expect(await markers()).toEqual([first.messageId, second.messageId].sort());
  });

  it("rejects a second cancellation from another organization and writes nothing", async () => {
    const first = cancellation();
    await repository.cancelEvent(first);
    const pending = await pay("PENDING");
    const mismatch = cancellation({ organizationId: randomUUID() });
    await expect(repository.cancelEvent(mismatch)).rejects.toMatchObject({
      code: "CANCELLATION_MISMATCH",
    });
    expect(await markers()).toEqual([first.messageId]);
    expect(await tombstones()).toEqual([
      expect.objectContaining({ organization_id: ORG }),
    ]);
    expect((await row(pending)).status).toBe("PENDING");
  });

  it("rejects a contradicting cancellation even when the event has no payments", async () => {
    const first = cancellation();
    await repository.cancelEvent(first);
    await expect(
      repository.cancelEvent(cancellation({ organizationId: randomUUID() })),
    ).rejects.toMatchObject({ code: "CANCELLATION_MISMATCH" });
    expect(await markers()).toEqual([first.messageId]);
    expect(await tombstones()).toEqual([
      expect.objectContaining({ organization_id: ORG }),
    ]);
  });

  it("rejects a cancellation whose organization does not own the event's payments", async () => {
    const id = await pay("SUCCEEDED", "100.00", { org: randomUUID() });
    await expect(repository.cancelEvent(cancellation())).rejects.toMatchObject({
      code: "CANCELLATION_MISMATCH",
    });
    expect(await markers()).toEqual([]);
    expect(await tombstones()).toEqual([]);
    expect(await refunds(id)).toEqual([]);
  });

  it("fails a reservation that arrives after the cancellation (TC-PAY-31)", async () => {
    await repository.cancelEvent(cancellation());
    const reservationId = randomUUID();
    await creations.createReservation(
      {
        messageId: randomUUID(),
        reservationId,
        eventId: EVENT,
        organizationId: ORG,
        userId: randomUUID(),
        amount: "100.00",
        currency: "VND",
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
      { providerMode: "mock", mockDelaySeconds: 5 },
    );
    const { rows } = await db.pool.query(
      "SELECT status, failure_reason, settlement_due_at FROM payments WHERE reservation_id=$1",
      [reservationId],
    );
    expect(rows).toEqual([
      {
        status: "FAILED",
        failure_reason: "EVENT_CANCELLED",
        settlement_due_at: null,
      },
    ]);
    expect(await outbox()).toEqual([]);
  });

  it("waits for a concurrent create and then fails the payment it committed (TC-PAY-35, DEC-13)", async () => {
    const blocker = await db.pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        eventLockKey(EVENT).toString(),
      ]);
      const id = await pay("PENDING", "100.00", { client: blocker });
      const pending = repository.cancelEvent(cancellation());
      await waitingOnAdvisory();
      expect(await tombstones()).toEqual([]);
      await blocker.query("COMMIT");
      expect(await pending).toEqual({
        kind: "APPLIED",
        failed: 1,
        refunded: 0,
      });
      expect((await row(id)).failure_reason).toBe("EVENT_CANCELLED");
    } finally {
      await blocker.query("ROLLBACK").catch(() => {});
      blocker.release();
    }
  });

  it("never over-refunds when settle wins before the cancellation (TC-PAY-27)", async () => {
    const id = await pay("PENDING");
    expect(
      await settlements.settle(
        { paymentId: id, eventId: EVENT },
        { outcome: "SUCCEEDED" },
        "MANUAL",
      ),
    ).toBe("SUCCEEDED");
    await repository.cancelEvent(cancellation());
    expect((await row(id)).status).toBe("SUCCEEDED");
    expect(await refundedTotal(id)).toBe("100.00");
    expect((await outbox()).map((e) => e.event_type)).toEqual([
      "PaymentSucceeded",
      "RefundCompleted",
    ]);
  });

  it("never charges when the cancellation wins before settle (TC-PAY-27)", async () => {
    const id = await pay("PENDING");
    await repository.cancelEvent(cancellation());
    expect(
      await settlements.settle(
        { paymentId: id, eventId: EVENT },
        { outcome: "SUCCEEDED" },
        "MANUAL",
      ),
    ).toBe("ALREADY_FINAL");
    expect(await row(id)).toMatchObject({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
    });
    expect(await refunds()).toEqual([]);
    expect(await outbox()).toEqual([]);
  });

  it("keeps money consistent under a concurrent settle and cancellation (TC-PAY-27, 10 rounds)", async () => {
    for (let round = 0; round < 10; round++) {
      await db.pool.query(
        "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
      );
      const id = await pay("PENDING");
      await Promise.all([
        settlements.settle(
          { paymentId: id, eventId: EVENT },
          { outcome: "SUCCEEDED" },
          "MANUAL",
        ),
        repository.cancelEvent(cancellation()),
      ]);
      const state = await row(id);
      const events = (await outbox()).map((e) => e.event_type);
      if (state.status === "FAILED") {
        expect(state.failure_reason).toBe("EVENT_CANCELLED");
        expect(await refunds()).toEqual([]);
        expect(events).toEqual([]);
      } else {
        expect(await refundedTotal(id)).toBe("100.00");
        expect(events).toEqual(["PaymentSucceeded", "RefundCompleted"]);
      }
    }
  }, 30000);

  it("keeps the refund sum within the payment under a concurrent ops refund (TC-PAY-44 race, 10 rounds)", async () => {
    for (let round = 0; round < 10; round++) {
      await db.pool.query(
        "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
      );
      const id = await pay("SUCCEEDED", "100.00");
      await Promise.all([
        refundsRepository.refund({
          paymentId: id,
          amountMinor: 3000n,
          reason: "OPS_REFUND",
          actorUserId: null,
        }),
        repository.cancelEvent(cancellation()),
      ]);
      expect(await refundedTotal(id)).toBe("100.00");
      expect(await outbox()).toHaveLength((await refunds(id)).length);
    }
  }, 30000);

  it("rolls back the tombstone, the marker and every payment when RefundCompleted cannot be written (TC-PAY-48)", async () => {
    const pending = await pay("PENDING");
    const paid = await pay("SUCCEEDED", "100.00");
    const input = cancellation();
    await db.pool.query(
      "ALTER TABLE outbox_events ADD CONSTRAINT test_block_refund CHECK (event_type <> 'RefundCompleted')",
    );
    try {
      await expect(repository.cancelEvent(input)).rejects.toThrow();
    } finally {
      await db.pool.query(
        "ALTER TABLE outbox_events DROP CONSTRAINT test_block_refund",
      );
    }
    expect((await row(pending)).status).toBe("PENDING");
    expect(await refunds(paid)).toEqual([]);
    expect(await tombstones()).toEqual([]);
    expect(await markers()).toEqual([]);
    // The redelivered message then applies cleanly.
    expect(await repository.cancelEvent(input)).toEqual({
      kind: "APPLIED",
      failed: 1,
      refunded: 1,
    });
  });
});
