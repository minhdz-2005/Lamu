import type { SettleResult } from "../application/settle-payment";
import type { Settlement } from "../domain/payment";
import type { CancellationTarget } from "../application/cancel-sepay-payment";
import { sepayInvoiceNumber } from "../domain/sepay";
import { cancelUnopenedCheckout } from "./cancel-unopened-checkout";
import type { PaymentDatabase } from "./database";
import {
  PostgresSettlementRepository,
  type ProviderSettlement,
} from "./settlement.repository";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// PAY-23 / ADR-0012: the database side of the SePay sandbox provider. No
// method here talks to SePay; the reconciler calls SePay first, with no lock
// held, and only then hands the outcome to applyOrder (one short transaction).
export type CheckoutStart =
  | {
      readonly kind: "READY";
      readonly paymentId: string;
      readonly reservationId: string;
      readonly amount: string;
      readonly currency: string;
      readonly expiresAt: Date;
      readonly invoiceNumber: string;
    }
  | { readonly kind: "NOT_FOUND" }
  | { readonly kind: "EXPIRED" }
  | { readonly kind: "FINAL"; readonly status: string };

export interface PollCandidate {
  readonly paymentId: string;
  readonly eventId: string;
  // null: the buyer never opened SePay checkout, so there is no order to ask about.
  readonly invoiceNumber: string | null;
  readonly amount: string;
  readonly currency: string;
  readonly expired: boolean;
}

export type SepayOutcome =
  | {
      readonly kind: "PAID";
      readonly transactionId: string;
      readonly paymentMethod: string;
      readonly paidAt: string | null;
      readonly sepayOrderId: string | null;
    }
  | { readonly kind: "CANCELLED" }
  | { readonly kind: "EXPIRED" };

interface CheckoutRow {
  id: string;
  reservation_id: string;
  amount: string;
  currency: string;
  expires_at: Date;
  provider_order_ref: string;
}

export class PostgresSepayRepository {
  private readonly settlements: PostgresSettlementRepository;

  constructor(private readonly database: PaymentDatabase) {
    this.settlements = new PostgresSettlementRepository(database);
  }

  cancelBeforeCheckout(paymentId: string, userId: string) {
    return cancelUnopenedCheckout(this.database, paymentId, userId);
  }

  async findOwnedCancellation(
    reservationId: string,
    userId: string,
  ): Promise<CancellationTarget | null> {
    if (!UUID.test(reservationId) || !UUID.test(userId)) return null;
    const [row] = await this.database.$queryRaw<
      {
        payment_id: string;
        reservation_id: string;
        provider_order_ref: string | null;
        amount: string;
        currency: string;
        status: string;
        provider_closed: boolean;
        captured: boolean;
      }[]
    >`
      SELECT id::text AS payment_id,reservation_id::text,provider_order_ref,amount::text,currency,status,
        provider_closed_at IS NOT NULL AS provider_closed,
        EXISTS(SELECT 1 FROM provider_captures c WHERE c.payment_id=payments.id) AS captured
      FROM payments WHERE reservation_id=${reservationId.toLowerCase()}::uuid
        AND user_id=${userId.toLowerCase()}::uuid`;
    return row
      ? Object.freeze({
          paymentId: row.payment_id,
          reservationId: row.reservation_id,
          invoiceNumber: row.provider_order_ref,
          amount: row.amount,
          currency: row.currency,
          status: row.status,
          providerClosed: row.provider_closed,
          captured: row.captured,
        })
      : null;
  }

  // DEC-35: only the buyer may open checkout, and only while the hold is
  // live by the database clock (DEC-21). Idempotent: one SePay order per payment.
  async startCheckout(
    reservationId: string,
    userId: string,
  ): Promise<CheckoutStart> {
    if (!UUID.test(reservationId) || !UUID.test(userId))
      return { kind: "NOT_FOUND" };
    const found = await this.database.$queryRaw<
      { id: string; status: string }[]
    >`
      SELECT id::text, status FROM payments
      WHERE reservation_id=${reservationId.toLowerCase()}::uuid
        AND user_id=${userId.toLowerCase()}::uuid`;
    // Someone else's reservation looks exactly like a missing one.
    if (!found.length) return { kind: "NOT_FOUND" };
    const { id, status } = found[0];
    if (status !== "PENDING") return { kind: "FINAL", status };
    const invoiceNumber = sepayInvoiceNumber(id);
    const rows = await this.database.$queryRaw<CheckoutRow[]>`
      UPDATE payments SET provider='sepay',
        provider_order_ref=COALESCE(provider_order_ref, ${invoiceNumber}),
        checkout_started_at=COALESCE(checkout_started_at, clock_timestamp()),
        settlement_due_at=NULL
      WHERE id=${id}::uuid AND status='PENDING' AND expires_at > clock_timestamp()
      RETURNING id::text, reservation_id::text, amount::text, currency, expires_at,
        provider_order_ref`;
    if (!rows.length) {
      const [now] = await this.database.$queryRaw<{ status: string }[]>`
        SELECT status FROM payments WHERE id=${id}::uuid`;
      return now.status === "PENDING"
        ? { kind: "EXPIRED" }
        : { kind: "FINAL", status: now.status };
    }
    const row = rows[0];
    return Object.freeze({
      kind: "READY",
      paymentId: row.id,
      reservationId: row.reservation_id,
      amount: row.amount,
      currency: row.currency,
      expiresAt: row.expires_at,
      invoiceNumber: row.provider_order_ref,
    });
  }

  // DEC-38: checked-out orders that were not asked about for intervalSeconds,
  // plus expired payments that never reached SePay (they fail without a call).
  async pollCandidates(
    limit: number,
    intervalSeconds: number,
  ): Promise<readonly PollCandidate[]> {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error("Invalid poll batch size");
    if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 1)
      throw new Error("Invalid poll interval");
    const rows = await this.database.$queryRaw<
      {
        id: string;
        event_id: string;
        provider_order_ref: string | null;
        amount: string;
        currency: string;
        expired: boolean;
      }[]
    >`
      SELECT id::text, event_id::text, provider_order_ref, amount::text, currency,
        expires_at < clock_timestamp() AS expired
      FROM payments
      WHERE (
        (provider='sepay' AND provider_closed_at IS NULL AND (provider_checked_at IS NULL OR
          provider_checked_at <= clock_timestamp() - make_interval(secs => ${intervalSeconds})))
        OR (provider='mock' AND status='PENDING' AND expires_at < clock_timestamp()))
      ORDER BY provider_checked_at NULLS FIRST, id LIMIT ${limit}`;
    return rows.map((row) =>
      Object.freeze({
        paymentId: row.id,
        eventId: row.event_id,
        invoiceNumber: row.provider_order_ref,
        amount: row.amount,
        currency: row.currency,
        expired: row.expired,
      }),
    );
  }

  async markChecked(paymentId: string): Promise<void> {
    if (!UUID.test(paymentId)) return;
    await this.database.$executeRaw`
      UPDATE payments SET provider_checked_at=clock_timestamp()
      WHERE id=${paymentId}::uuid AND provider_closed_at IS NULL`;
  }

  // One short transaction through the PAY-07 protocol (event lock, row lock,
  // tombstone, clock once): SUCCEEDED + PaymentSucceeded, a late success with
  // a PENDING_MANUAL refund, or FAILED + PaymentFailed.
  async applyOrder(
    paymentId: string,
    outcome: SepayOutcome,
  ): Promise<SettleResult> {
    const eventId = await this.settlements.findEventId(paymentId);
    if (eventId === null) return "NOT_FOUND";
    let settlement: Settlement;
    let provider: ProviderSettlement;
    if (outcome.kind === "PAID") {
      settlement = { outcome: "SUCCEEDED" };
      provider = {
        reference: outcome.transactionId,
        paymentMethod: outcome.paymentMethod,
        paidAt: outcome.paidAt,
        orderId: outcome.sepayOrderId,
      };
    } else {
      settlement = {
        outcome: "FAILED",
        reason:
          outcome.kind === "CANCELLED"
            ? "PROVIDER_CANCELLED"
            : "PAYMENT_EXPIRED",
      };
      provider = {
        reference: null,
        paymentMethod: null,
        paidAt: null,
        orderId: null,
      };
    }
    const result = await this.settlements.settle(
      { paymentId, eventId },
      settlement,
      "MANUAL",
      provider,
    );
    if (outcome.kind !== "PAID")
      await this.database.$executeRaw`
        UPDATE payments SET provider_closed_at=clock_timestamp()
        WHERE id=${paymentId}::uuid`;
    return result;
  }
}
