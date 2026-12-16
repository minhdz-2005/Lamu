import { ApiException } from "./errors";

export interface CheckoutPreparationProgress {
  readonly attempt: number;
  readonly retryInMs: number | null;
}
export type CheckoutPreparation<T> =
  | { readonly kind: "READY"; readonly value: T }
  | { readonly kind: "NOT_READY" | "TIMEOUT" | "STALE" }
  | { readonly kind: "ERROR"; readonly error: unknown };

const DELAYS = Object.freeze([500, 1000, 2000, 3000, 4000]);
const BUDGET_MS = 12_000;

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Retry readiness 404 only; normal API-client authentication remains separate.
 * One deadline includes HTTP and waits. A late form must never escape this budget.
 */
export async function prepareCheckout<T>(
  deps: {
    readonly work: (signal: AbortSignal) => Promise<T>;
    readonly current: () => boolean;
    readonly report: (progress: CheckoutPreparationProgress) => void;
    readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly now?: () => number;
    readonly budgetMs?: number;
  },
  parent: AbortSignal,
): Promise<CheckoutPreparation<T>> {
  const now = deps.now ?? (() => performance.now());
  const budget = deps.budgetMs ?? BUDGET_MS;
  if (!Number.isFinite(budget) || budget <= 0)
    throw new RangeError("Invalid checkout budget");
  const deadline = now() + budget;
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const timer = setTimeout(() => controller.abort(), budget);
  const stopped = (): "STALE" | "TIMEOUT" | null => {
    if (parent.aborted || !deps.current()) return "STALE";
    return controller.signal.aborted || now() >= deadline ? "TIMEOUT" : null;
  };
  try {
    for (let attempt = 1; attempt <= DELAYS.length + 1; attempt++) {
      const before = stopped();
      if (before) return { kind: before };
      deps.report({ attempt, retryInMs: null });
      try {
        const value = await abortable(
          Promise.resolve().then(() => {
            signal.throwIfAborted();
            if (stopped())
              throw new DOMException("Checkout stopped", "AbortError");
            return deps.work(signal);
          }),
          signal,
        );
        const after = stopped();
        return after ? { kind: after } : { kind: "READY", value };
      } catch (error) {
        const interrupted = stopped();
        if (interrupted) return { kind: interrupted };
        if (!(error instanceof ApiException) || error.status !== 404)
          return { kind: "ERROR", error };
        if (attempt > DELAYS.length) return { kind: "NOT_READY" };
        const remaining = deadline - now();
        const delay = Math.min(DELAYS[attempt - 1], remaining);
        deps.report({ attempt, retryInMs: delay });
        try {
          await abortable((deps.wait ?? pause)(delay, signal), signal);
        } catch (error) {
          const interrupted = stopped();
          return interrupted ? { kind: interrupted } : { kind: "ERROR", error };
        }
      }
    }
    return { kind: "NOT_READY" };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
