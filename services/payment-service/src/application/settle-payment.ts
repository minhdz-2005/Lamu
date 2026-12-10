import type { Settlement } from "../domain/payment";

// Shared settle use case (PAY-07/08/09; PAY-11 reuses it). The repository
// owns the transaction protocol: event lock, row lock, reread, DB clock once,
// finalizePayment, and outbox only when the transition was applied.
export interface DueCandidate {
  readonly paymentId: string;
  readonly eventId: string;
}

export type SettleResult =
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED"
  | "ALREADY_FINAL"
  | "NOT_DUE"
  | "EXPIRED"
  | "LOCKED"
  | "NOT_FOUND";

export interface SettlementRepository {
  // Read outside any transaction and without claiming rows (tech spec §5).
  dueCandidates(limit: number): Promise<readonly DueCandidate[]>;
  settle(
    candidate: DueCandidate,
    settlement: Settlement,
  ): Promise<SettleResult>;
}
