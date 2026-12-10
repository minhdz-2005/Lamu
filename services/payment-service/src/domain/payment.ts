// Payment lifecycle (BR-PAY-03, PAY-06): PENDING -> SUCCEEDED | FAILED, once.
// Refunds live in their own table; there is no REFUNDED payment status.
export type FinalStatus = "SUCCEEDED" | "FAILED";
export type PaymentStatus = "PENDING" | FinalStatus;

export type Settlement =
  | { readonly outcome: "SUCCEEDED" }
  | { readonly outcome: "FAILED"; readonly reason: string };

export interface SettledState {
  readonly status: FinalStatus;
  readonly failureReason: string | null;
}

export class PaymentTransitionError extends Error {
  constructor(
    readonly code:
      | "PAYMENT_ALREADY_FINAL"
      | "INVALID_PAYMENT_STATUS"
      | "INVALID_SETTLEMENT",
  ) {
    super(code);
    this.name = "PaymentTransitionError";
  }
}

// Short stable machine codes (DEC-19), e.g. EVENT_CANCELLED.
const FAILURE_REASON = /^[A-Z][A-Z0-9_]{0,63}$/;

export function isFinalStatus(status: string): status is FinalStatus {
  return status === "SUCCEEDED" || status === "FAILED";
}

export function validateSettlement(settlement: Settlement): SettledState {
  const value = settlement as { outcome?: unknown; reason?: unknown };
  if (value?.outcome === "SUCCEEDED" && value.reason === undefined)
    return Object.freeze({ status: "SUCCEEDED", failureReason: null });
  if (
    value?.outcome === "FAILED" &&
    typeof value.reason === "string" &&
    FAILURE_REASON.test(value.reason)
  )
    return Object.freeze({ status: "FAILED", failureReason: value.reason });
  throw new PaymentTransitionError("INVALID_SETTLEMENT");
}

export function settle(current: string, settlement: Settlement): SettledState {
  if (isFinalStatus(current))
    throw new PaymentTransitionError("PAYMENT_ALREADY_FINAL");
  if (current !== "PENDING")
    throw new PaymentTransitionError("INVALID_PAYMENT_STATUS");
  return validateSettlement(settlement);
}
