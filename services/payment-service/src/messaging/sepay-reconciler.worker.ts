import type { SettleResult } from "../application/settle-payment";
import { decideSepayOrder, type SepayOrderDecision } from "../domain/sepay";
import type { SepayOrderLookup } from "../infrastructure/sepay.client";
import type {
  PollCandidate,
  SepayOutcome,
} from "../infrastructure/sepay.repository";

// PAY-23 / ADR-0012 DEC-38: replaces the mock poller in sepay_sandbox mode.
// SePay is asked first, with no transaction or lock open; only the outcome
// goes into one short PAY-07 transaction (applyOrder). Static reports only.
export interface SepayStore {
  pollCandidates(
    limit: number,
    intervalSeconds: number,
  ): Promise<readonly PollCandidate[]>;
  markChecked(paymentId: string): Promise<void>;
  applyOrder(paymentId: string, outcome: SepayOutcome): Promise<SettleResult>;
}

export interface SepayGateway {
  orderDetail(invoiceNumber: string): Promise<SepayOrderLookup>;
  cancelOrder(invoiceNumber: string): Promise<boolean>;
}

export type SepayReconcileReport =
  | { readonly kind: "poll-failed" }
  | { readonly kind: "provider-unavailable"; readonly payment_id: string }
  | {
      readonly kind: "order-mismatch";
      readonly payment_id: string;
      readonly reason: string;
    }
  | { readonly kind: "settlement-failed"; readonly payment_id: string };

export interface SepayReconcileDependencies {
  readonly store: SepayStore;
  readonly gateway: SepayGateway;
  report(report: SepayReconcileReport): void;
}

export interface SepayReconcileOptions {
  readonly batchSize: number;
  readonly intervalSeconds: number;
}

async function read(
  gateway: SepayGateway,
  candidate: PollCandidate,
  invoiceNumber: string,
): Promise<SepayOrderDecision> {
  const lookup = await gateway.orderDetail(invoiceNumber);
  // No order yet: checkout was opened but the buyer never submitted the form.
  if (!lookup.found) return { kind: "PENDING" };
  return decideSepayOrder(lookup.body, {
    invoiceNumber,
    amount: candidate.amount,
    currency: candidate.currency,
  });
}

async function reconcileOne(
  deps: SepayReconcileDependencies,
  candidate: PollCandidate,
): Promise<void> {
  const { store, gateway } = deps;
  const invoice = candidate.invoiceNumber;
  if (invoice === null) {
    // Expired without ever reaching SePay: nothing to cancel there.
    await store.applyOrder(candidate.paymentId, { kind: "EXPIRED" });
    return;
  }
  let decision: SepayOrderDecision;
  try {
    decision = await read(gateway, candidate, invoice);
    if (decision.kind === "PENDING" && candidate.expired) {
      // DEC-38: stop the buyer paying a dead hold, then trust only a re-read:
      // a payment that won the race is a (late) success, never lost money.
      await gateway.cancelOrder(invoice);
      decision = await read(gateway, candidate, invoice);
      // A refused cancel or a stale PENDING reply is not proof of cancellation.
      // Keep polling: a later capture must still enter the ledger and refund path.
    }
  } catch {
    deps.report({
      kind: "provider-unavailable",
      payment_id: candidate.paymentId,
    });
    await store.markChecked(candidate.paymentId);
    return;
  }
  switch (decision.kind) {
    case "PAID":
      await store.applyOrder(candidate.paymentId, {
        kind: "PAID",
        transactionId: decision.transactionId,
        paymentMethod: decision.paymentMethod,
        paidAt: decision.paidAt,
        sepayOrderId: decision.sepayOrderId,
      });
      return;
    case "CANCELLED":
      await store.applyOrder(candidate.paymentId, {
        kind: candidate.expired ? "EXPIRED" : "CANCELLED",
      });
      return;
    case "MISMATCH":
      deps.report({
        kind: "order-mismatch",
        payment_id: candidate.paymentId,
        reason: decision.reason,
      });
      await store.markChecked(candidate.paymentId);
      return;
    default:
      await store.markChecked(candidate.paymentId);
  }
}

export async function reconcileSepayOnce(
  deps: SepayReconcileDependencies,
  options: SepayReconcileOptions,
  stopping: () => boolean = () => false,
): Promise<void> {
  let candidates: readonly PollCandidate[];
  try {
    candidates = await deps.store.pollCandidates(
      options.batchSize,
      options.intervalSeconds,
    );
  } catch {
    deps.report({ kind: "poll-failed" });
    return;
  }
  for (const candidate of candidates) {
    if (stopping()) return;
    try {
      await reconcileOne(deps, candidate);
    } catch {
      // The transaction rolled back; the row stays PENDING for a later pass.
      deps.report({
        kind: "settlement-failed",
        payment_id: candidate.paymentId,
      });
    }
  }
}

export interface SepayReconciler {
  stop(): Promise<void>;
}

export function startSepayReconciler(
  deps: SepayReconcileDependencies,
  options: SepayReconcileOptions & { readonly intervalMs: number },
): SepayReconciler {
  const { intervalMs, batchSize } = options;
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 1 ||
    !Number.isSafeInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 1000
  )
    throw new Error("Invalid SePay reconciler options");
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  function run() {
    timer = undefined;
    current = reconcileSepayOnce(deps, options, () => stopping).then(() => {
      if (!stopping) timer = setTimeout(run, intervalMs);
    });
  }
  run();
  return {
    async stop() {
      stopping = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await current;
    },
  };
}
