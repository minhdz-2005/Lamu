import type { PaymentDatabase } from "./database";
import { lockPaymentEvent } from "./event-lock";
import { finalizePayment } from "./payment-lifecycle";
import { writeOutbox, type LockedPayment } from "./settlement.repository";
import type { LocalCancellation } from "../application/cancel-sepay-payment";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface UnopenedPayment extends LockedPayment {
  provider_order_ref: string | null;
  checkout_started_at: Date | null;
  provider_closed_at: Date | null;
}

// No signed form can exist unless startCheckout has committed its markers.
// Recheck both markers under the row lock: its conditional UPDATE and this
// transaction serialize, so the loser can never issue a form after closure.
export async function cancelUnopenedCheckout(
  database: PaymentDatabase,
  paymentId: string,
  userId: string,
): Promise<LocalCancellation> {
  if (!UUID.test(paymentId) || !UUID.test(userId)) return "NOT_FOUND";
  const [candidate] = await database.$queryRaw<{ event_id: string }[]>`
    SELECT event_id::text FROM payments WHERE id=${paymentId}::uuid
      AND user_id=${userId}::uuid`;
  if (!candidate) return "NOT_FOUND";
  return database.$transaction(
    async (tx) => {
      await lockPaymentEvent(tx, candidate.event_id);
      const [row] = await tx.$queryRaw<UnopenedPayment[]>`
      SELECT id::text,event_id::text,reservation_id::text,organization_id::text,
        amount::text,currency,status,expires_at,settlement_due_at,correlation_id,
        origin_message_id::text,provider,provider_order_ref,checkout_started_at,provider_closed_at
      FROM payments WHERE id=${paymentId}::uuid AND user_id=${userId}::uuid FOR UPDATE`;
      if (!row || row.event_id !== candidate.event_id) return "NOT_FOUND";
      const captures = await tx.$queryRaw<{ transaction_id: string }[]>`
      SELECT transaction_id FROM provider_captures WHERE payment_id=${paymentId}::uuid`;
      if (captures.length || row.status === "SUCCEEDED") return "NOT_PENDING";
      if (row.provider_order_ref || row.checkout_started_at)
        return "CHECKOUT_STARTED";
      const tombstones = await tx.$queryRaw<{ event_id: string }[]>`
      SELECT event_id::text FROM cancelled_events WHERE event_id=${candidate.event_id}::uuid`;
      const [{ now }] = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      if (row.status === "PENDING") {
        const settlement = {
          outcome: "FAILED" as const,
          reason: tombstones.length ? "EVENT_CANCELLED" : "PROVIDER_CANCELLED",
        };
        const result = await finalizePayment(tx, paymentId, settlement);
        if (result !== "APPLIED") return "NOT_PENDING";
        if (!tombstones.length)
          await writeOutbox(tx, row, "PaymentFailed", settlement, now);
      } else if (row.status !== "FAILED") return "NOT_PENDING";
      if (!row.provider_closed_at)
        await tx.$executeRaw`
      UPDATE payments SET provider_closed_at=${now} WHERE id=${paymentId}::uuid`;
      return "CANCELLED";
    },
    { isolationLevel: "ReadCommitted" },
  );
}
