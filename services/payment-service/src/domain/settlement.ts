import {
  PaymentTransitionError,
  validateSettlement,
  type Settlement,
} from "./payment";

// Settlement decision (PAY-07/08/09), made from the row and the clock read
// after the event and row locks (DEC-13, DEC-21). Pure: no I/O, no clock.
export interface SettlementCandidate {
  readonly status: string;
  readonly dueAt: Date | null;
  readonly expiresAt: Date;
  readonly cancelled: boolean;
}

export type SettlementEvent = "PaymentSucceeded" | "PaymentFailed";

// BR-PAY-04 / PAY-14: the automatic refund reason for a late success.
export const LATE_SUCCESS_REFUND_REASON = "LATE_SUCCESS";

export type SettlementDecision =
  | {
      readonly kind: "APPLY";
      readonly settlement: Settlement;
      // null: the failure comes from event cancellation, which emits nothing.
      readonly event: SettlementEvent | null;
    }
  | {
      // Success after expiry: SUCCEEDED plus a full refund and RefundCompleted
      // in the same transaction, never PaymentSucceeded (BR-PAY-04).
      readonly kind: "LATE_SUCCESS";
      readonly settlement: Settlement;
      readonly refundReason: typeof LATE_SUCCESS_REFUND_REASON;
    }
  | {
      readonly kind: "SKIP";
      readonly reason: "ALREADY_FINAL" | "NOT_DUE";
    };

// SCHEDULED: the mock poller, which waits for settlement_due_at.
// MANUAL: the PAY-11 simulate endpoint, which settles on request.
export type SettlementTrigger = "SCHEDULED" | "MANUAL";

const CANCELLED: Settlement = Object.freeze({
  outcome: "FAILED",
  reason: "EVENT_CANCELLED",
});

export function decideSettlement(
  candidate: SettlementCandidate,
  now: Date,
  requested: Settlement,
  trigger: SettlementTrigger = "SCHEDULED",
): SettlementDecision {
  const next = validateSettlement(requested);
  if (
    Number.isNaN(now.getTime()) ||
    (trigger !== "SCHEDULED" && trigger !== "MANUAL")
  )
    throw new PaymentTransitionError("INVALID_SETTLEMENT");
  if (candidate.status !== "PENDING")
    return { kind: "SKIP", reason: "ALREADY_FINAL" };
  if (candidate.cancelled)
    return { kind: "APPLY", settlement: CANCELLED, event: null };
  if (
    trigger === "SCHEDULED" &&
    (candidate.dueAt === null || now < candidate.dueAt)
  )
    return { kind: "SKIP", reason: "NOT_DUE" };
  if (next.status === "FAILED")
    return { kind: "APPLY", settlement: requested, event: "PaymentFailed" };
  // BR-PAY-04: strictly after expiry; equality is still on time (TC-PAY-32).
  if (now > candidate.expiresAt)
    return {
      kind: "LATE_SUCCESS",
      settlement: requested,
      refundReason: LATE_SUCCESS_REFUND_REASON,
    };
  return { kind: "APPLY", settlement: requested, event: "PaymentSucceeded" };
}
