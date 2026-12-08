import { ApiException } from "@/lib/errors";

/**
 * Deadline (ms epoch) until which a write must stay disabled after a
 * server-supplied Retry-After, or 0 when the error carries none. 429 is the
 * rate limit; 409 EVENT_NOT_READY is the snapshot-not-arrived case and only
 * counts when the backend actually sent the header.
 */
const COOLDOWN_STATUSES = new Set([429, 409]);
export function retryDeadline(error: unknown, now: number): number {
  if (!(error instanceof ApiException) || !COOLDOWN_STATUSES.has(error.status))
    return 0;
  // A 429 without a usable header still means "back off"; a 409 only counts
  // when the backend actually sent one, otherwise every conflict would lock.
  if (error.status === 409 && error.retryAfter <= 0) return 0;
  return now + Math.max(1, error.retryAfter) * 1000;
}

/** Whole seconds left before `deadline`, never negative. */
export function secondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}
