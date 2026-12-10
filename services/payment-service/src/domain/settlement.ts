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

export type SettlementDecision =
  | {
      readonly kind: "APPLY";
      readonly settlement: Settlement;
      // null: the failure comes from event cancellation, which emits nothing.
      readonly event: SettlementEvent | null;
    }
  | {
      readonly kind: "SKIP";
      readonly reason: "ALREADY_FINAL" | "NOT_DUE" | "EXPIRED";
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
  // BR-PAY-04: late success needs a full refund (PAY-13/14); until then the
  // payment stays PENDING rather than emitting PaymentSucceeded.
  if (now > candidate.expiresAt) return { kind: "SKIP", reason: "EXPIRED" };
  return { kind: "APPLY", settlement: requested, event: "PaymentSucceeded" };
}
