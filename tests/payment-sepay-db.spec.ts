import { randomUUID } from "node:crypto";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresSepayRepository } from "../services/payment-service/src/infrastructure/sepay.repository";
import { PostgresRefundRepository } from "../services/payment-service/src/infrastructure/refund.repository";
import { sepayInvoiceNumber } from "../services/payment-service/src/domain/sepay";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

// PAY-23 / ADR-0012 on a real PostgreSQL: checkout bookkeeping (DEC-35/36),
// reconciliation candidates and provider settlement (DEC-38), manual refunds
// (DEC-40) and the additive migration (DEC-41).
describe("PAY-23 SePay storage on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const repository = new PostgresSepayRepository(database);
  const refunds = new PostgresRefundRepository(database);
  const row = async (id: string) =>
    (
      await db.pool.query(
        `SELECT status, failure_reason, provider, provider_order_ref, provider_reference,
           provider_payment_method, provider_paid_at, provider_order_id,
           checkout_started_at, provider_checked_at, user_id::text, reservation_id::text,
           settlement_due_at
         FROM payments WHERE id=$1`,
        [id],
      )
    ).rows[0];
  const outbox = async () =>
    (
      await db.pool.query(
        "SELECT event_type, aggregate_id::text, payload FROM outbox_events ORDER BY id",
      )
    ).rows;
  const checkout = async (id: string) => {
    const { reservation_id, user_id } = await row(id);
    return repository.startCheckout(reservation_id, user_id);
  };
  const paid = {
    kind: "PAID" as const,
    transactionId: "7a2d3c4b-8d4e-11f0-9a1b-0242ac120002",
    paymentMethod: "BANK_TRANSFER",
    paidAt: "2026-12-11 21:10:05",
    sepayOrderId: "SEPAY-68B01673A77FF",
  };

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE provider_captures, refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
  });
  afterAll(async () => {
    await database.$disconnect();
    await db.close();
  });

  it("migrates additively: existing payments stay mock, refunds accept PENDING_MANUAL", async () => {
    const id = await payment(db.pool);
    expect(await row(id)).toMatchObject({
      provider: "mock",
      provider_order_ref: null,
      checkout_started_at: null,
    });
    await expect(
      db.pool.query("UPDATE payments SET provider='stripe' WHERE id=$1", [id]),
    ).rejects.toThrow(/payments_provider_check/);
    // A SePay payment always carries its order reference.
    await expect(
      db.pool.query("UPDATE payments SET provider='sepay' WHERE id=$1", [id]),
    ).rejects.toThrow(/payments_sepay_order_check/);
    await db.pool.query("UPDATE payments SET status='SUCCEEDED' WHERE id=$1", [
      id,
    ]);
    await db.pool.query(
      "INSERT INTO refunds(payment_id,amount,status,currency,reason) VALUES($1,1,'PENDING_MANUAL','VND','x')",
      [id],
    );
    await expect(
      db.pool.query(
        "INSERT INTO refunds(payment_id,amount,status,currency,reason) VALUES($1,1,'REFUNDED','VND','x')",
        [id],
      ),
    ).rejects.toThrow(/refunds_status_check/);
  });

  it("starts a checkout once for the owner and keeps the same SePay order", async () => {
    const id = await payment(db.pool, "150000.00");
    const first = await checkout(id);
    expect(first).toEqual({
      kind: "READY",
      paymentId: id,
      reservationId: (await row(id)).reservation_id,
      amount: "150000.00",
      currency: "VND",
      expiresAt: expect.any(Date),
      invoiceNumber: sepayInvoiceNumber(id),
    });
    const started = await row(id);
    expect(started).toMatchObject({
      provider: "sepay",
      provider_order_ref: sepayInvoiceNumber(id),
      settlement_due_at: null,
    });
    expect(started.checkout_started_at).toBeInstanceOf(Date);
    const second = await checkout(id);
    expect(second).toEqual(first);
    expect((await row(id)).checkout_started_at).toEqual(
      started.checkout_started_at,
    );
  });

  it("hides other users' reservations and refuses final or expired payments", async () => {
    const id = await payment(db.pool);
    const { reservation_id } = await row(id);
    expect(
      await repository.startCheckout(reservation_id, randomUUID()),
    ).toEqual({
      kind: "NOT_FOUND",
    });
    expect(await repository.startCheckout(randomUUID(), randomUUID())).toEqual({
      kind: "NOT_FOUND",
    });
    expect(await repository.startCheckout("nope", "nope")).toEqual({
      kind: "NOT_FOUND",
    });
    expect((await row(id)).provider).toBe("mock");
    const expired = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [expired],
    );
    expect(await checkout(expired)).toEqual({ kind: "EXPIRED" });
    const final = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET status='FAILED', failure_reason='X' WHERE id=$1",
      [final],
    );
    expect(await checkout(final)).toEqual({ kind: "FINAL", status: "FAILED" });
  });

  it("lists checked-out payments to poll and expired ones that never reached SePay", async () => {
    const polled = await payment(db.pool);
    await checkout(polled);
    const fresh = await payment(db.pool);
    await checkout(fresh);
    await repository.markChecked(fresh);
    const idle = await payment(db.pool); // still waiting for the buyer
    const abandoned = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [abandoned],
    );
    const candidates = await repository.pollCandidates(10, 5);
    const byId = new Map(candidates.map((c) => [c.paymentId, c]));
    expect([...byId.keys()].sort()).toEqual([abandoned, polled].sort());
    expect(byId.get(polled)).toMatchObject({
      invoiceNumber: sepayInvoiceNumber(polled),
      amount: "100.00",
      currency: "VND",
      expired: false,
    });
    expect(byId.get(abandoned)).toMatchObject({
      invoiceNumber: null,
      expired: true,
    });
    expect(byId.has(idle)).toBe(false);
    expect(await repository.pollCandidates(1, 5)).toHaveLength(1);
    await expect(repository.pollCandidates(0, 5)).rejects.toThrow();
  });

  it("settles a paid SePay order once, with the transaction as provider reference", async () => {
    const id = await payment(db.pool, "150000.00");
    await checkout(id);
    expect(await repository.applyOrder(id, paid)).toBe("SUCCEEDED");
    expect(await row(id)).toMatchObject({
      status: "SUCCEEDED",
      provider_reference: paid.transactionId,
      provider_payment_method: "BANK_TRANSFER",
      provider_paid_at: "2026-12-11 21:10:05",
      provider_order_id: "SEPAY-68B01673A77FF",
    });
    const events = await outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "PaymentSucceeded",
      aggregate_id: id,
    });
    expect(events[0].payload.payload).toMatchObject({
      payment_id: id,
      amount: "150000.00",
      currency: "VND",
    });
    // Polling again after commit is a no-op, never a second event.
    expect(await repository.applyOrder(id, paid)).toBe("ALREADY_FINAL");
    expect(await outbox()).toHaveLength(1);
  });

  it("fails cancelled or abandoned orders with PaymentFailed", async () => {
    const cancelled = await payment(db.pool);
    await checkout(cancelled);
    expect(await repository.applyOrder(cancelled, { kind: "CANCELLED" })).toBe(
      "FAILED",
    );
    expect(await row(cancelled)).toMatchObject({
      status: "FAILED",
      failure_reason: "PROVIDER_CANCELLED",
      provider_reference: null,
    });
    const abandoned = await payment(db.pool);
    expect(await repository.applyOrder(abandoned, { kind: "EXPIRED" })).toBe(
      "FAILED",
    );
    expect((await row(abandoned)).failure_reason).toBe("PAYMENT_EXPIRED");
    expect((await outbox()).map((e) => e.event_type)).toEqual([
      "PaymentFailed",
      "PaymentFailed",
    ]);
    expect(await repository.applyOrder(randomUUID(), { kind: "EXPIRED" })).toBe(
      "NOT_FOUND",
    );
  });

  it("records a late SePay payment as a manual refund, never as returned money", async () => {
    const id = await payment(db.pool, "150000.00");
    await checkout(id);
    await db.pool.query(
      "UPDATE payments SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [id],
    );
    expect(await repository.applyOrder(id, paid)).toBe("LATE_SUCCEEDED");
    expect((await row(id)).status).toBe("SUCCEEDED");
    const [refund] = (
      await db.pool.query("SELECT status, amount::text, reason FROM refunds")
    ).rows;
    expect(refund).toEqual({
      status: "PENDING_MANUAL",
      amount: "150000.00",
      reason: "LATE_SUCCESS",
    });
    // No RefundCompleted and no PaymentSucceeded until ops really pays back.
    expect(await outbox()).toEqual([]);
  });

  it("keeps reconciling a checked-out payment failed by event cancellation and refunds its later capture once", async () => {
    const id = await payment(db.pool, "150000.00");
    await checkout(id);
    await db.pool.query(
      "UPDATE payments SET status='FAILED',failure_reason='EVENT_CANCELLED' WHERE id=$1",
      [id],
    );
    expect(
      (await repository.pollCandidates(20, 5)).map((x) => x.paymentId),
    ).toContain(id);
    await repository.applyOrder(id, paid);
    expect((await row(id)).status).toBe("FAILED");
    expect(
      (
        await db.pool.query(
          "SELECT transaction_id,payment_id::text FROM provider_captures",
        )
      ).rows,
    ).toEqual([{ transaction_id: paid.transactionId, payment_id: id }]);
    expect(
      (await db.pool.query("SELECT status,amount::text FROM refunds")).rows,
    ).toEqual([{ status: "PENDING_MANUAL", amount: "150000.00" }]);
    await repository.applyOrder(id, paid);
    expect(
      (await db.pool.query("SELECT count(*)::int AS n FROM refunds")).rows[0].n,
    ).toBe(1);
    expect(await outbox()).toEqual([]);
    expect(
      (await repository.pollCandidates(20, 5)).map((x) => x.paymentId),
    ).not.toContain(id);
  });

  it("does not lose a capture when a cancellation tombstone wins before settlement", async () => {
    const id = await payment(db.pool, "150000.00");
    await checkout(id);
    await db.pool.query(
      `INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at)
      SELECT event_id,organization_id,'cancel',clock_timestamp() FROM payments WHERE id=$1`,
      [id],
    );
    await repository.applyOrder(id, paid);
    expect(
      (await db.pool.query("SELECT status,amount::text FROM refunds")).rows,
    ).toEqual([{ status: "PENDING_MANUAL", amount: "150000.00" }]);
    expect(await outbox()).toEqual([]);
  });

  it("rejects reuse of one SePay transaction for another payment atomically", async () => {
    const a = await payment(db.pool, "150000.00");
    const b = await payment(db.pool, "150000.00");
    await checkout(a);
    await checkout(b);
    await repository.applyOrder(a, paid);
    await expect(repository.applyOrder(b, paid)).rejects.toThrow();
    expect((await row(b)).status).toBe("PENDING");
    expect(await outbox()).toHaveLength(1);
  });

  it("caps ops refunds on a SePay payment by pending manual refunds too", async () => {
    const id = await payment(db.pool, "100.00");
    await checkout(id);
    await repository.applyOrder(id, paid);
    const actor = randomUUID();
    const first = await refunds.refund({
      paymentId: id,
      amountMinor: 6000n,
      reason: "OPS",
      actorUserId: actor,
    });
    expect(first).toMatchObject({
      kind: "REFUNDED",
      refund: { status: "PENDING_MANUAL", amount: "60.00" },
    });
    const second = await refunds.refund({
      paymentId: id,
      amountMinor: 5000n,
      reason: "OPS",
      actorUserId: actor,
    });
    expect(second).toMatchObject({ kind: "REJECTED" });
    expect((await outbox()).map((e) => e.event_type)).toEqual([
      "PaymentSucceeded",
    ]);
  });
});
