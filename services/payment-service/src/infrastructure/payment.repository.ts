import {
  PaymentCreationError,
  type CreationPolicy,
  type PaymentRepository,
  type ReservationCreation,
} from "../application/create-payment";
import type {
  PaymentLookupRepository,
  PaymentRecord,
} from "../application/lookup-payment";
import type { PaymentDatabase } from "./database";
import type { Prisma } from "../generated/client";
import { lockPaymentEvent } from "./event-lock";

async function existingReservation(
  transaction: Prisma.TransactionClient,
  input: ReservationCreation,
): Promise<boolean> {
  const rows = await transaction.$queryRaw<{ matches: boolean }[]>`
    SELECT (event_id=${input.eventId}::uuid AND organization_id=${input.organizationId}::uuid
      AND user_id=${input.userId}::uuid AND amount=${input.amount}::numeric
      AND currency=${input.currency} AND expires_at=${input.expiresAt}::timestamptz(6)) AS matches
    FROM payments WHERE reservation_id=${input.reservationId}::uuid`;
  if (!rows.length) return false;
  if (!rows[0].matches)
    throw new PaymentCreationError("IMMUTABLE_RESERVATION_MISMATCH");
  return true;
}

async function insertPayment(
  transaction: Prisma.TransactionClient,
  input: ReservationCreation,
  policy: CreationPolicy,
): Promise<void> {
  const cancelled = await transaction.$queryRaw<{ organization_id: string }[]>`
    SELECT organization_id::text FROM cancelled_events WHERE event_id=${input.eventId}::uuid`;
  if (cancelled.length && cancelled[0].organization_id !== input.organizationId)
    throw new PaymentCreationError("IMMUTABLE_RESERVATION_MISMATCH");
  const isCancelled = cancelled.length > 0;
  const inserted = await transaction.$queryRaw<{ id: string }[]>`
    WITH decision AS MATERIALIZED (SELECT clock_timestamp() AS at)
    INSERT INTO payments(reservation_id,event_id,organization_id,user_id,amount,currency,status,
      idempotency_key,origin_message_id,expires_at,settlement_due_at,correlation_id,failure_reason,created_at,updated_at)
    SELECT ${input.reservationId}::uuid,${input.eventId}::uuid,${input.organizationId}::uuid,
      ${input.userId}::uuid,${input.amount}::numeric,${input.currency},
      CASE WHEN ${isCancelled} THEN 'FAILED' ELSE 'PENDING' END,
      ${input.reservationId}::uuid,${input.messageId}::uuid,${input.expiresAt}::timestamptz(6),
      CASE WHEN ${!isCancelled && policy.providerMode === "mock"}
        THEN decision.at+(${policy.mockDelaySeconds}::int*interval '1 second') ELSE NULL END,
      ${input.correlationId ?? null},CASE WHEN ${isCancelled} THEN 'EVENT_CANCELLED' ELSE NULL END,decision.at,decision.at
    FROM decision ON CONFLICT(reservation_id) DO NOTHING RETURNING id::text`;
  // A conflicting insert can wait for another event's transaction. READ COMMITTED
  // gets a new snapshot here, after that writer committed, without aborting ours.
  if (!inserted.length && !(await existingReservation(transaction, input)))
    throw new Error("Payment reservation conflict could not be resolved");
}

export class PostgresPaymentRepository implements PaymentRepository {
  constructor(private readonly database: PaymentDatabase) {}

  async createReservation(
    input: ReservationCreation,
    policy: CreationPolicy,
  ): Promise<void> {
    await this.database.$transaction(
      async (transaction) => {
        // The lock and subsequent reads are separate statements on one pinned connection.
        await lockPaymentEvent(transaction, input.eventId);
        const marker = await transaction.$queryRaw<{ message_id: string }[]>`
        INSERT INTO processed_messages(message_id) VALUES(${input.messageId}::uuid)
        ON CONFLICT(message_id) DO NOTHING RETURNING message_id::text`;
        if (!marker.length || (await existingReservation(transaction, input)))
          return;
        if (input.amount === "0.00") return;
        await insertPayment(transaction, input, policy);
      },
      { isolationLevel: "ReadCommitted" },
    );
  }
}

type LookupRow = {
  id: string;
  reservation_id: string;
  event_id: string;
  organization_id: string;
  status: string;
  amount: string;
  currency: string;
  provider_reference: string | null;
  expires_at: string;
  settlement_due_at: string | null;
  refunded_amount: string;
  created_at: string;
  updated_at: string;
};

// PAY-12: one read-only statement, so the payment and its refund total come
// from the same snapshot. Only SUCCEEDED refunds count as refunded money.
export class PostgresPaymentLookup implements PaymentLookupRepository {
  constructor(private readonly database: PaymentDatabase) {}

  findById(paymentId: string) {
    return this.lookup(paymentId, null);
  }

  findByReservation(reservationId: string) {
    return this.lookup(null, reservationId);
  }

  private async lookup(
    paymentId: string | null,
    reservationId: string | null,
  ): Promise<PaymentRecord | null> {
    const rows = await this.database.$queryRaw<LookupRow[]>`
      SELECT p.id::text, p.reservation_id::text, p.event_id::text, p.organization_id::text,
        p.status, p.amount::text, p.currency, p.provider_reference,
        to_char(p.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at,
        to_char(p.settlement_due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS settlement_due_at,
        (SELECT round(COALESCE(sum(r.amount), 0), 2)::text FROM refunds r
          WHERE r.payment_id = p.id AND r.status = 'SUCCEEDED') AS refunded_amount,
        to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
        to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
      FROM payments p
      WHERE p.id = ${paymentId}::uuid OR p.reservation_id = ${reservationId}::uuid`;
    if (!rows.length) return null;
    const row = rows[0];
    return Object.freeze({
      id: row.id,
      reservationId: row.reservation_id,
      eventId: row.event_id,
      organizationId: row.organization_id,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      providerReference: row.provider_reference,
      expiresAt: row.expires_at,
      settlementDueAt: row.settlement_due_at,
      refundedAmount: row.refunded_amount,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }
}
