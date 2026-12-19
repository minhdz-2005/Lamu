import { randomUUID } from "node:crypto";
import type {
  DueCandidate,
  SettleResult,
  SettlementRepository,
} from "../application/settle-payment";
import type { Settlement } from "../domain/payment";
import {
  decideSettlement,
  type SettlementEvent,
  type SettlementTrigger,
} from "../domain/settlement";
import type { Prisma } from "../generated/client";
import type { PaymentDatabase } from "./database";
import { lockPaymentEvent } from "./event-lock";
import { finalizePayment } from "./payment-lifecycle";
import { refundLockedPayment } from "./refund.repository";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface LockedPayment {
  id: string;
  event_id: string;
  reservation_id: string;
  organization_id: string;
  amount: string;
  currency: string;
  status: string;
  expires_at: Date;
  settlement_due_at: Date | null;
  correlation_id: string | null;
  origin_message_id: string;
  provider: string;
}

export async function writeOutbox(
  transaction: Prisma.TransactionClient,
  payment: LockedPayment,
  event: SettlementEvent,
  settlement: Settlement,
  occurredAt: Date,
): Promise<void> {
  const eventId = randomUUID();
  const common = {
    payment_id: payment.id,
    reservation_id: payment.reservation_id,
    event_id: payment.event_id,
  };
  const payload =
    settlement.outcome === "FAILED"
      ? { ...common, failure_reason: settlement.reason }
      : { ...common, amount: payment.amount, currency: payment.currency };
  // A17: the immutable full envelope; occurred_at is frozen as created_at.
  const envelope = {
    event_id: eventId,
    event_type: event,
    version: 1,
    occurred_at: occurredAt.toISOString(),
    aggregate_type: "payment",
    aggregate_id: payment.id,
    producer: "payment",
    payload,
  };
  await transaction.$executeRaw`
    INSERT INTO outbox_events(event_id,event_type,aggregate_id,aggregate_type,payload,
      correlation_id,causation_id,created_at)
    VALUES(${eventId}::uuid,${event},${payment.id}::uuid,'payment',${JSON.stringify(envelope)}::jsonb,
      ${payment.correlation_id},${payment.origin_message_id}::uuid,${occurredAt}::timestamptz(3))`;
}

// The mock provider's reference for a payment (PAY-07/11). Deterministic, so
// a retried settlement never invents a second reference.
export function mockProviderReference(paymentId: string): string {
  return `MOCK-${paymentId.toLowerCase()}`;
}

// A real provider's proof of payment (PAY-23 SePay); the mock has none.
export interface ProviderSettlement {
  // null: the provider never confirmed a payment (a cancelled or expired order).
  readonly reference: string | null;
  readonly paymentMethod: string | null;
  readonly paidAt: string | null;
  readonly orderId: string | null;
}

export class PostgresSettlementRepository implements SettlementRepository {
  constructor(private readonly database: PaymentDatabase) {}

  async dueCandidates(limit: number): Promise<readonly DueCandidate[]> {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error("Invalid settlement batch size");
    // Expired payments are included: a late mock success settles with a full
    // refund (PAY-14). The decision is re-checked under the locks anyway.
    const rows = await this.database.$queryRaw<
      { id: string; event_id: string }[]
    >`
      SELECT id::text, event_id::text FROM payments
      WHERE status='PENDING' AND settlement_due_at <= clock_timestamp()
      ORDER BY settlement_due_at, id LIMIT ${limit}`;
    return rows.map((row) =>
      Object.freeze({ paymentId: row.id, eventId: row.event_id }),
    );
  }

  async findEventId(paymentId: string): Promise<string | null> {
    if (!UUID.test(paymentId)) return null;
    const rows = await this.database.$queryRaw<{ event_id: string }[]>`
      SELECT event_id::text FROM payments WHERE id=${paymentId}::uuid`;
    return rows.length ? rows[0].event_id : null;
  }

  async settle(
    candidate: DueCandidate,
    settlement: Settlement,
    trigger: SettlementTrigger = "SCHEDULED",
    provider: ProviderSettlement | null = null,
  ): Promise<SettleResult> {
    if (!UUID.test(candidate.paymentId) || !UUID.test(candidate.eventId))
      return "NOT_FOUND";
    const eventId = candidate.eventId.toLowerCase();
    return this.database.$transaction(
      async (transaction) => {
        // DEC-13: event lock first, as its own statement; then the row.
        await lockPaymentEvent(transaction, eventId);
        const rows =
          trigger === "MANUAL"
            ? await transaction.$queryRaw<LockedPayment[]>`
          SELECT id::text, event_id::text, reservation_id::text, organization_id::text, amount::text,
            currency, status,
            expires_at, settlement_due_at, correlation_id, origin_message_id::text, provider
          FROM payments WHERE id=${candidate.paymentId}::uuid FOR UPDATE`
            : await transaction.$queryRaw<LockedPayment[]>`
          SELECT id::text, event_id::text, reservation_id::text, organization_id::text, amount::text,
            currency, status,
            expires_at, settlement_due_at, correlation_id, origin_message_id::text, provider
          FROM payments WHERE id=${candidate.paymentId}::uuid FOR UPDATE SKIP LOCKED`;
        if (!rows.length) {
          const exists = await transaction.$queryRaw<{ event_id: string }[]>`
            SELECT event_id::text FROM payments WHERE id=${candidate.paymentId}::uuid`;
          return exists.length && exists[0].event_id === eventId
            ? "LOCKED"
            : "NOT_FOUND";
        }
        const payment = rows[0];
        // The lock covers only this event; a mismatched candidate is stale.
        if (payment.event_id !== eventId) return "NOT_FOUND";
        const tombstone = await transaction.$queryRaw<{ event_id: string }[]>`
          SELECT event_id::text FROM cancelled_events WHERE event_id=${eventId}::uuid`;
        // DEC-21: read the decision clock once, after every required lock.
        const [{ now }] = await transaction.$queryRaw<{ now: Date }[]>`
          SELECT clock_timestamp() AS now`;
        if (provider?.reference && settlement.outcome === "SUCCEEDED") {
          const previous = await transaction.$queryRaw<
            { transaction_id: string }[]
          >`
            SELECT transaction_id FROM provider_captures WHERE payment_id=${payment.id}::uuid`;
          if (previous.length) {
            if (previous[0].transaction_id !== provider.reference)
              throw new Error("Payment has a different provider capture");
            return "ALREADY_FINAL";
          }
          // Unique transaction_id prevents attributing the same bank receipt
          // to two payments. Receipt and all downstream writes commit together.
          await transaction.$executeRaw`
            INSERT INTO provider_captures(transaction_id,payment_id,amount,currency,received_at)
            VALUES(${provider.reference},${payment.id}::uuid,${payment.amount}::numeric,${payment.currency},${now})`;
          await transaction.$executeRaw`
            UPDATE payments SET provider_reference=${provider.reference},
              provider_payment_method=${provider.paymentMethod},provider_paid_at=${provider.paidAt},
              provider_order_id=${provider.orderId},provider_closed_at=${now}
            WHERE id=${payment.id}::uuid`;
          if (payment.status === "FAILED" || tombstone.length > 0) {
            if (payment.status === "PENDING")
              await finalizePayment(transaction, payment.id, {
                outcome: "FAILED",
                reason: "EVENT_CANCELLED",
              });
            const refund = await refundLockedPayment(
              transaction,
              { ...payment, status: "SUCCEEDED" },
              {
                amountMinor: null,
                reason: "EVENT_CANCELLED",
                actorUserId: null,
                causationId: payment.origin_message_id,
              },
              now,
            );
            if (refund.kind !== "REFUNDED")
              throw new Error("Capture refund was not recorded");
            return "CANCELLED";
          }
        }
        const decision = decideSettlement(
          {
            status: payment.status,
            dueAt: payment.settlement_due_at,
            expiresAt: payment.expires_at,
            cancelled: tombstone.length > 0,
          },
          now,
          settlement,
          trigger,
        );
        if (decision.kind === "SKIP") return decision.reason;
        const reference = provider
          ? provider.reference
          : mockProviderReference(payment.id);
        const recordProvider = async () => {
          if (!provider) return;
          await transaction.$executeRaw`
            UPDATE payments SET provider_payment_method=${provider.paymentMethod},
              provider_paid_at=${provider.paidAt}, provider_order_id=${provider.orderId}
            WHERE id=${payment.id}::uuid`;
        };
        if (decision.kind === "LATE_SUCCESS") {
          const applied = await finalizePayment(
            transaction,
            payment.id,
            decision.settlement,
            reference,
          );
          if (applied !== "APPLIED") return applied;
          await recordProvider();
          // BR-PAY-04: refund everything in this TX; no PaymentSucceeded.
          const refund = await refundLockedPayment(
            transaction,
            { ...payment, status: "SUCCEEDED" },
            {
              amountMinor: null,
              reason: decision.refundReason,
              actorUserId: null,
              causationId: payment.origin_message_id,
            },
            now,
          );
          // A positive payment always has a remainder here; anything else
          // must roll the settlement back rather than keep the money.
          if (refund.kind !== "REFUNDED")
            throw new Error("Late success refund was not applied");
          return "LATE_SUCCEEDED";
        }
        const applied = await finalizePayment(
          transaction,
          payment.id,
          decision.settlement,
          // A cancelled event never reached the provider.
          decision.event === null ? null : reference,
        );
        if (applied !== "APPLIED") return applied;
        if (decision.event !== null) await recordProvider();
        if (decision.event === null) return "CANCELLED";
        await writeOutbox(
          transaction,
          payment,
          decision.event,
          decision.settlement,
          now,
        );
        return decision.settlement.outcome;
      },
      { isolationLevel: "ReadCommitted" },
    );
  }
}
