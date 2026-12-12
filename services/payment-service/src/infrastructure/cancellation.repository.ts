import {
  CancellationError,
  type CancellationOutcome,
  type CancellationRepository,
  type EventCancellation,
} from "../application/cancel-event-payments";
import type { Settlement } from "../domain/payment";
import {
  decideCancellation,
  EVENT_CANCELLED_REASON,
} from "../domain/cancellation";
import type { PaymentDatabase } from "./database";
import { lockPaymentEvent } from "./event-lock";
import { finalizePayment } from "./payment-lifecycle";
import {
  refundLockedPayment,
  type RefundablePayment,
} from "./refund.repository";

const CANCELLED: Settlement = Object.freeze({
  outcome: "FAILED",
  reason: EVENT_CANCELLED_REASON,
});

// PAY-15 (BR-PAY-05/06, DEC-19): one bounded transaction per cancellation
// message: dedupe, tombstone and every payment of the event commit together,
// and the consumer ACKs only after that commit.
export class PostgresCancellationRepository implements CancellationRepository {
  constructor(private readonly database: PaymentDatabase) {}

  async cancelEvent(input: EventCancellation): Promise<CancellationOutcome> {
    return this.database.$transaction(
      async (transaction): Promise<CancellationOutcome> => {
        // DEC-13: the event lock first, as its own statement, so creates,
        // settlements and refunds of this event wait for (or finish before) us.
        await lockPaymentEvent(transaction, input.eventId);
        const marker = await transaction.$queryRaw<{ message_id: string }[]>`
          INSERT INTO processed_messages(message_id) VALUES(${input.messageId}::uuid)
          ON CONFLICT(message_id) DO NOTHING RETURNING message_id::text`;
        if (!marker.length) return { kind: "DUPLICATE" };
        // The first cancellation keeps its full reason (DEC-19); a later
        // message for the same event re-applies the effects idempotently.
        await transaction.$executeRaw`
          INSERT INTO cancelled_events(event_id,cancelled_reason,cancelled_at,organization_id)
          VALUES(${input.eventId}::uuid,${input.cancelledReason},
            ${input.cancelledAt}::timestamptz,${input.organizationId}::uuid)
          ON CONFLICT(event_id) DO NOTHING`;
        const [tombstone] = await transaction.$queryRaw<
          { organization_id: string }[]
        >`
          SELECT organization_id::text FROM cancelled_events WHERE event_id=${input.eventId}::uuid`;
        // Contradicting data is rejected whole; the consumer dead-letters it.
        if (tombstone.organization_id !== input.organizationId)
          throw new CancellationError("CANCELLATION_MISMATCH");
        // A new READ COMMITTED snapshot after the lock wait: payments created
        // by a transaction we waited for are seen and locked here.
        const payments = await transaction.$queryRaw<RefundablePayment[]>`
          SELECT id::text, event_id::text, reservation_id::text, organization_id::text,
            amount::text, currency, status, correlation_id, provider
          FROM payments WHERE event_id=${input.eventId}::uuid ORDER BY id FOR UPDATE`;
        if (
          payments.some(
            (payment) => payment.organization_id !== input.organizationId,
          )
        )
          throw new CancellationError("CANCELLATION_MISMATCH");
        // DEC-21: read the clock once, after every required lock.
        const [{ now }] = await transaction.$queryRaw<{ now: Date }[]>`
          SELECT clock_timestamp() AS now`;
        let failed = 0;
        let refunded = 0;
        for (const payment of payments) {
          const action = decideCancellation(payment.status);
          if (action === "FAIL") {
            // BR-PAY-06: no PaymentFailed for a cancelled event.
            if (
              (await finalizePayment(transaction, payment.id, CANCELLED)) ===
              "APPLIED"
            )
              failed++;
          } else if (action === "REFUND_REMAINING") {
            const refund = await refundLockedPayment(
              transaction,
              payment,
              {
                amountMinor: null,
                reason: EVENT_CANCELLED_REASON,
                actorUserId: null,
                // DEC-17: the cancellation message caused this refund.
                causationId: input.messageId,
              },
              now,
            );
            if (refund.kind === "REFUNDED") refunded++;
            else if (
              refund.kind !== "REJECTED" ||
              refund.reason !== "NOTHING_TO_REFUND"
            )
              throw new Error("Cancellation refund was not applied");
          }
        }
        return { kind: "APPLIED", failed, refunded };
      },
      { isolationLevel: "ReadCommitted" },
    );
  }
}
