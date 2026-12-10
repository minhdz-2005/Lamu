import { randomUUID } from "node:crypto";
import type {
  RefundCommand,
  RefundRepository,
  RefundResult,
} from "../application/refund-payment";
import { formatMinor, parseMoney } from "../domain/money";
import { decideRefund } from "../domain/refund";
import type { Prisma } from "../generated/client";
import type { PaymentDatabase } from "./database";
import { lockPaymentEvent } from "./event-lock";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LockedPayment {
  id: string;
  event_id: string;
  reservation_id: string;
  organization_id: string;
  amount: string;
  currency: string;
  status: string;
  correlation_id: string | null;
}

async function writeRefundCompleted(
  transaction: Prisma.TransactionClient,
  payment: LockedPayment,
  refundId: string,
  amount: string,
  occurredAt: Date,
): Promise<void> {
  const eventId = randomUUID();
  // DEC-17: the full immutable envelope; occurred_at is frozen as created_at.
  const envelope = {
    event_id: eventId,
    event_type: "RefundCompleted",
    version: 1,
    occurred_at: occurredAt.toISOString(),
    aggregate_type: "refund",
    aggregate_id: refundId,
    producer: "payment",
    payload: {
      refund_id: refundId,
      payment_id: payment.id,
      reservation_id: payment.reservation_id,
      event_id: payment.event_id,
      organization_id: payment.organization_id,
      amount,
      currency: payment.currency,
    },
  };
  // An HTTP command has no incoming event, so no causation (DEC-17).
  await transaction.$executeRaw`
    INSERT INTO outbox_events(event_id,event_type,aggregate_id,aggregate_type,payload,
      correlation_id,causation_id,created_at)
    VALUES(${eventId}::uuid,'RefundCompleted',${refundId}::uuid,'refund',${JSON.stringify(envelope)}::jsonb,
      ${payment.correlation_id},NULL,${occurredAt}::timestamptz(3))`;
}

export class PostgresRefundRepository implements RefundRepository {
  constructor(private readonly database: PaymentDatabase) {}

  async refund(command: RefundCommand): Promise<RefundResult> {
    if (!UUID.test(command.paymentId)) return { kind: "NOT_FOUND" };
    const paymentId = command.paymentId.toLowerCase();
    // event_id is immutable, so it may be read before the locks (as PAY-11).
    const owner = await this.database.$queryRaw<{ event_id: string }[]>`
      SELECT event_id::text FROM payments WHERE id=${paymentId}::uuid`;
    if (!owner.length) return { kind: "NOT_FOUND" };
    const eventId = owner[0].event_id;
    return this.database.$transaction(
      async (transaction): Promise<RefundResult> => {
        // DEC-13: event lock first, as its own statement; then the row.
        await lockPaymentEvent(transaction, eventId);
        const rows = await transaction.$queryRaw<LockedPayment[]>`
          SELECT id::text, event_id::text, reservation_id::text, organization_id::text,
            amount::text, currency, status, correlation_id
          FROM payments WHERE id=${paymentId}::uuid FOR UPDATE`;
        if (!rows.length || rows[0].event_id !== eventId)
          return { kind: "NOT_FOUND" };
        const payment = rows[0];
        // Every refund writer holds this row lock before summing (BR-PAY-07).
        const [{ refunded }] = await transaction.$queryRaw<
          { refunded: string }[]
        >`
          SELECT COALESCE(SUM(amount),0)::numeric(14,2)::text AS refunded
          FROM refunds WHERE payment_id=${paymentId}::uuid AND status='SUCCEEDED'`;
        const decision = decideRefund(
          {
            status: payment.status,
            amountMinor: parseMoney(payment.amount),
            refundedMinor: parseMoney(refunded),
          },
          command.amountMinor,
        );
        if (decision.kind === "REJECT")
          return { kind: "REJECTED", reason: decision.reason };
        // DEC-21: read the clock once, after every required lock.
        const [{ now }] = await transaction.$queryRaw<{ now: Date }[]>`
          SELECT clock_timestamp() AS now`;
        const amount = formatMinor(decision.amountMinor);
        // The mock provider settles a refund at once.
        const [{ id: refundId }] = await transaction.$queryRaw<
          { id: string }[]
        >`
          INSERT INTO refunds(payment_id,amount,status,currency,reason,actor_user_id,created_at)
          VALUES(${paymentId}::uuid,${amount}::numeric,'SUCCEEDED',${payment.currency},
            ${command.reason},${command.actorUserId}::uuid,${now})
          RETURNING id::text`;
        // DEC-16: every mutation touches updated_at; the status stays SUCCEEDED.
        await transaction.$executeRaw`
          UPDATE payments SET updated_at=${now} WHERE id=${paymentId}::uuid`;
        await writeRefundCompleted(transaction, payment, refundId, amount, now);
        return {
          kind: "REFUNDED",
          refund: Object.freeze({
            refundId,
            paymentId,
            status: "SUCCEEDED",
            amount,
            currency: payment.currency,
          }),
        };
      },
      { isolationLevel: "ReadCommitted" },
    );
  }
}
