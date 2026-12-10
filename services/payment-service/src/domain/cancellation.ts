// PAY-15 (BR-PAY-05/06): what an EventCancelled does to one payment of the
// event, decided under the event lock and the payment row lock.
// DEC-19: the short stable reason; the full text stays on the tombstone.
export const EVENT_CANCELLED_REASON = "EVENT_CANCELLED";

// FAIL: PENDING -> FAILED EVENT_CANCELLED, emitting nothing.
// REFUND_REMAINING: SUCCEEDED -> refund whatever is not refunded yet.
// NONE: FAILED, or anything unknown, is left alone.
export type CancellationAction = "FAIL" | "REFUND_REMAINING" | "NONE";

export function decideCancellation(status: string): CancellationAction {
  if (status === "PENDING") return "FAIL";
  if (status === "SUCCEEDED") return "REFUND_REMAINING";
  return "NONE";
}
