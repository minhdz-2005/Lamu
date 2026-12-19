import { decideSepayOrder } from "../domain/sepay";
import type { SettleResult } from "./settle-payment";

export interface CancellationTarget {
  readonly paymentId: string;
  readonly reservationId: string;
  readonly invoiceNumber: string | null;
  readonly amount: string;
  readonly currency: string;
  readonly status: string;
  readonly providerClosed: boolean;
  readonly captured: boolean;
}

type Capture = Extract<ReturnType<typeof decideSepayOrder>, { kind: "PAID" }>;
export type LocalCancellation =
  | "CANCELLED"
  | "CHECKOUT_STARTED"
  | "NOT_FOUND"
  | "NOT_PENDING";
export interface SepayCancellationGateway {
  orderDetail(
    invoice: string,
    signal?: AbortSignal,
  ): Promise<
    { readonly found: true; readonly body: unknown } | { readonly found: false }
  >;
  cancelOrder(invoice: string, signal?: AbortSignal): Promise<boolean>;
}
export interface SepayCancellationDependencies {
  readonly gateway: SepayCancellationGateway;
  readonly store: {
    cancelBeforeCheckout(
      paymentId: string,
      userId: string,
    ): Promise<LocalCancellation>;
    findOwnedCancellation(
      reservationId: string,
      userId: string,
    ): Promise<CancellationTarget | null>;
    applyOrder(
      paymentId: string,
      outcome: Capture | { readonly kind: "CANCELLED" },
    ): Promise<SettleResult>;
  };
}
export type SepayCancellationResult =
  | { readonly kind: "NOT_FOUND" }
  | { readonly kind: "NOT_PENDING" }
  | { readonly kind: "PROVIDER_UNAVAILABLE" }
  | {
      readonly kind: "CANCELLED" | "PROCESSING";
      readonly reservationId: string;
    };

// One synchronous attempt, not a durable cancellation job. An uncertain result
// never closes the provider order or releases inventory; retry is safe. The
// worker continues observing provider outcomes independently.
export async function cancelSepayPayment(
  { store, gateway }: SepayCancellationDependencies,
  {
    reservationId,
    userId,
  }: { readonly reservationId: string; readonly userId: string },
): Promise<SepayCancellationResult> {
  let target = await store.findOwnedCancellation(reservationId, userId);
  if (!target) return { kind: "NOT_FOUND" };
  if (target.captured || target.status === "SUCCEEDED")
    return { kind: "NOT_PENDING" };
  if (!target.invoiceNumber) {
    const local = await store.cancelBeforeCheckout(target.paymentId, userId);
    if (local === "CANCELLED") return { kind: "CANCELLED", reservationId };
    if (local !== "CHECKOUT_STARTED") return { kind: local };
    // Checkout may have committed since the first snapshot. Never infer that
    // no form exists from that stale read, and never fall back to inventory DELETE.
    target = await store.findOwnedCancellation(reservationId, userId);
    if (!target) return { kind: "NOT_FOUND" };
    if (target.captured || target.status === "SUCCEEDED")
      return { kind: "NOT_PENDING" };
    if (!target.invoiceNumber) return { kind: "PROCESSING", reservationId };
  }
  if (target.status === "FAILED" && target.providerClosed)
    return { kind: "CANCELLED", reservationId };

  // Budget the complete provider cycle, not 5s for each of three requests.
  // Gateway gives this command 8s; browser deadline is 10s. DB lock contention
  // can still make a transport result unknown, so retries remain idempotent.
  const signal = AbortSignal.timeout(2000);
  const providerTarget = target;
  const read = async () => {
    const lookup = await gateway.orderDetail(
      providerTarget.invoiceNumber!,
      signal,
    );
    return lookup.found
      ? decideSepayOrder(lookup.body, {
          invoiceNumber: providerTarget.invoiceNumber!,
          amount: providerTarget.amount,
          currency: providerTarget.currency,
        })
      : { kind: "MISSING" as const };
  };
  let decision: Awaited<ReturnType<typeof read>>;
  try {
    decision = await read();
    if (decision.kind === "PENDING") {
      // A missing order may not exist yet (a signed form can arrive later).
      // Even a successful cancel response is not proof: always re-read.
      await gateway.cancelOrder(target.invoiceNumber, signal);
      decision = await read();
    }
  } catch {
    return { kind: "PROVIDER_UNAVAILABLE" };
  }
  if (decision.kind === "MISMATCH") return { kind: "PROVIDER_UNAVAILABLE" };
  if (decision.kind === "PENDING" || decision.kind === "MISSING")
    return { kind: "PROCESSING", reservationId };

  const applied = await store.applyOrder(
    target.paymentId,
    decision.kind === "PAID" ? decision : { kind: "CANCELLED" },
  );
  if (applied === "NOT_FOUND") return { kind: "NOT_FOUND" };
  // Provider HTTP and settlement can race with a worker. Only a fresh committed
  // owner-scoped read can say what won; never echo the stale provider snapshot.
  const current = await store.findOwnedCancellation(reservationId, userId);
  if (!current) return { kind: "NOT_FOUND" };
  if (
    decision.kind === "PAID" ||
    current.captured ||
    current.status === "SUCCEEDED"
  )
    return { kind: "NOT_PENDING" };
  return current.status === "FAILED" && current.providerClosed
    ? { kind: "CANCELLED", reservationId }
    : { kind: "PROCESSING", reservationId };
}
