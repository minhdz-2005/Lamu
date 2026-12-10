import { createHash } from "node:crypto";
import type { Prisma } from "../generated/client";

// Stable cross-process namespace, signed big-endian first 64 SHA-256 bits.
// Hash collisions only serialize unrelated events; every writer must use this key.
export function eventLockKey(eventId: string): bigint {
  return createHash("sha256")
    .update("lamu.payment.event.v1:" + eventId.toLowerCase())
    .digest()
    .readBigInt64BE(0);
}

export async function lockPaymentEvent(
  transaction: Prisma.TransactionClient,
  eventId: string,
): Promise<void> {
  await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${eventLockKey(eventId)}::bigint)`;
}
