import { ApiException } from "@/lib/errors";

/**
 * Deadline (ms epoch) until which a write must stay disabled after a 429,
 * or 0 when the error is not a rate limit. Same rule as AuthPage: honour
 * Retry-After, and wait at least one second when the header is missing.
 */
export function retryDeadline(error: unknown, now: number): number {
  if (!(error instanceof ApiException) || error.status !== 429) return 0;
  return now + Math.max(1, error.retryAfter) * 1000;
}

/** Whole seconds left before `deadline`, never negative. */
export function secondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}
