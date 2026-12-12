import { MoneyError, parseMoney } from "./money";

// Refund rules (PAY-13, BR-PAY-07). Pure: minor units as bigint, no I/O and
// no clock. The repository applies them under the event and payment locks.

// DEC-16: reason is optional on HTTP; an ops refund without one gets this.
export const OPS_REFUND_REASON = "OPS_REFUND";

const MAX_REASON = 300; // refunds.reason VARCHAR(300), char_length check

export class RefundRequestError extends Error {
  constructor(
    readonly code:
      | "INVALID_REFUND_AMOUNT"
      | "INVALID_REFUND_REASON"
      | "INVALID_REFUND_ACTOR"
      | "INVALID_REFUND_CONFIRMATION",
  ) {
    super(code);
    this.name = "RefundRequestError";
  }
}

export interface RefundableState {
  readonly status: string;
  readonly amountMinor: bigint;
  // Sum of SUCCEEDED refunds only; FAILED refunds returned nothing.
  readonly refundedMinor: bigint;
}

export type RefundRejection =
  | "PAYMENT_NOT_SUCCEEDED"
  | "REFUND_EXCEEDS_REMAINING"
  | "NOTHING_TO_REFUND";

export type RefundDecision =
  | { readonly kind: "REFUND"; readonly amountMinor: bigint }
  | { readonly kind: "REJECT"; readonly reason: RefundRejection };

export interface RefundRequest {
  readonly amount?: string;
  readonly reason?: string;
}

export interface ValidRefundRequest {
  // null: refund whatever remains when the locks are held (DEC-04).
  readonly amountMinor: bigint | null;
  readonly reason: string;
}

function validReason(reason: unknown): reason is string {
  if (typeof reason !== "string" || reason.includes("\u0000")) return false;
  // Code points, matching PostgreSQL char_length on a UTF-8 database.
  const length = [...reason].length;
  return length >= 1 && length <= MAX_REASON;
}

export function validateRefundRequest(
  request: RefundRequest,
): ValidRefundRequest {
  let amountMinor: bigint | null = null;
  if (request.amount !== undefined) {
    try {
      amountMinor = parseMoney(request.amount);
    } catch (error) {
      if (error instanceof MoneyError)
        throw new RefundRequestError("INVALID_REFUND_AMOUNT");
      throw error;
    }
    if (amountMinor <= 0n)
      throw new RefundRequestError("INVALID_REFUND_AMOUNT");
  }
  if (request.reason !== undefined && !validReason(request.reason))
    throw new RefundRequestError("INVALID_REFUND_REASON");
  return Object.freeze({
    amountMinor,
    reason: request.reason ?? OPS_REFUND_REASON,
  });
}

export function decideRefund(
  state: RefundableState,
  requestedMinor: bigint | null,
): RefundDecision {
  if (requestedMinor !== null && requestedMinor <= 0n)
    throw new RefundRequestError("INVALID_REFUND_AMOUNT");
  if (state.status !== "SUCCEEDED")
    return Object.freeze({ kind: "REJECT", reason: "PAYMENT_NOT_SUCCEEDED" });
  const remaining = state.amountMinor - state.refundedMinor;
  if (requestedMinor === null)
    return remaining > 0n
      ? Object.freeze({ kind: "REFUND", amountMinor: remaining })
      : Object.freeze({ kind: "REJECT", reason: "NOTHING_TO_REFUND" });
  return requestedMinor <= remaining
    ? Object.freeze({ kind: "REFUND", amountMinor: requestedMinor })
    : Object.freeze({ kind: "REJECT", reason: "REFUND_EXCEEDS_REMAINING" });
}
