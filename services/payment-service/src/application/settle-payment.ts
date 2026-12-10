import type { Settlement } from "../domain/payment";
import type { SettlementTrigger } from "../domain/settlement";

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
  // SUCCEEDED and fully refunded in the same transaction (PAY-14).
  | "LATE_SUCCEEDED"
  | "LOCKED"
  | "NOT_FOUND";

export interface SettlementRepository {
  // Read outside any transaction and without claiming rows (tech spec §5).
  dueCandidates(limit: number): Promise<readonly DueCandidate[]>;
  // PAY-11: event_id is immutable, so it may be read before the locks.
  findEventId(paymentId: string): Promise<string | null>;
  // SCHEDULED skips a row locked by another settler (LOCKED); MANUAL waits
  // for it, so a caller always gets the final answer.
  settle(
    candidate: DueCandidate,
    settlement: Settlement,
    trigger?: SettlementTrigger,
  ): Promise<SettleResult>;
}
