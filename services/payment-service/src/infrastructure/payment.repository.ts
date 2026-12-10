import {
  PaymentCreationError,
  type CreationPolicy,
  type PaymentRepository,
  type ReservationCreation,
} from "../application/create-payment";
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
