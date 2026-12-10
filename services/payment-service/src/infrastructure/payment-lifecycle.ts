import type { Prisma } from "../generated/client";
import { validateSettlement, type Settlement } from "../domain/payment";

export type FinalizeResult = "APPLIED" | "ALREADY_FINAL" | "NOT_FOUND";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Moves a PENDING payment to its single final status inside the caller's
// transaction. The status predicate makes concurrent contenders serialize on
// the row: under READ COMMITTED the loser re-evaluates it after the winner
// commits and updates nothing, so only an APPLIED caller may write outbox rows.
// Settlement callers (PAY-08/09/11) take the event advisory lock first (DEC-13)
// and decide expiry from clock_timestamp() after locking (DEC-21).
export async function finalizePayment(
  transaction: Prisma.TransactionClient,
  paymentId: string,
  settlement: Settlement,
  // Set once, together with the final status; an existing value is kept.
  providerReference: string | null = null,
): Promise<FinalizeResult> {
  const next = validateSettlement(settlement);
  if (!UUID.test(paymentId)) return "NOT_FOUND";
  const updated = await transaction.$queryRaw<{ id: string }[]>`
    UPDATE payments SET status=${next.status}, failure_reason=${next.failureReason},
      provider_reference=COALESCE(provider_reference, ${providerReference})
    WHERE id=${paymentId}::uuid AND status='PENDING' RETURNING id::text`;
  if (updated.length) return "APPLIED";
  const existing = await transaction.$queryRaw<{ status: string }[]>`
    SELECT status FROM payments WHERE id=${paymentId}::uuid`;
  return existing.length ? "ALREADY_FINAL" : "NOT_FOUND";
}
