import type { Settlement } from "../domain/payment";
import type { SettlementRepository } from "./settle-payment";

// PAY-11 use case: settle one payment on request through the shared PAY-07
// settlement protocol (MANUAL trigger), so simulate and the mock worker can
// never both win.
export type SimulateOutcome = "SUCCESS" | "FAILURE";

export type SimulateResult =
  | {
      readonly kind: "SETTLED";
      readonly status: "SUCCEEDED" | "FAILED";
    }
  | { readonly kind: "NOT_FOUND" }
  | {
      readonly kind: "CONFLICT";
      readonly reason: "ALREADY_FINAL" | "CANCELLED";
    };

// Stable machine code (DEC-19) for a simulated decline.
export const SIMULATED_FAILURE_REASON = "MOCK_DECLINED";

const SETTLEMENT: Record<SimulateOutcome, Settlement> = {
  SUCCESS: { outcome: "SUCCEEDED" },
  FAILURE: { outcome: "FAILED", reason: SIMULATED_FAILURE_REASON },
};

export async function simulatePayment(
  repository: Pick<SettlementRepository, "findEventId" | "settle">,
  paymentId: string,
  outcome: SimulateOutcome,
): Promise<SimulateResult> {
  const eventId = await repository.findEventId(paymentId);
  if (eventId === null) return { kind: "NOT_FOUND" };
  const result = await repository.settle(
    { paymentId, eventId },
    SETTLEMENT[outcome],
    "MANUAL",
  );
  switch (result) {
    case "SUCCEEDED":
    case "FAILED":
      return { kind: "SETTLED", status: result };
    // PAY-14: the payment is SUCCEEDED; the full refund is visible through
    // refunded_amount on the lookups.
    case "LATE_SUCCEEDED":
      return { kind: "SETTLED", status: "SUCCEEDED" };
    case "NOT_FOUND":
      return { kind: "NOT_FOUND" };
    case "ALREADY_FINAL":
    case "CANCELLED":
      return { kind: "CONFLICT", reason: result };
    default:
      // MANUAL waits for the row and ignores the schedule.
      throw new Error("Unexpected manual settlement result");
  }
}
