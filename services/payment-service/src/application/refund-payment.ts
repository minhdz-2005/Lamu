import { UUID_REGEX } from "@lamu/runtime";
import {
  RefundRequestError,
  validateRefundRequest,
  type RefundRejection,
  type RefundRequest,
} from "../domain/refund";

// Refund use case (PAY-13). Authorization is not done here: PAY-16 calls
// Identity before this runs, so no HTTP happens while the repository holds
// its locks. The repository owns the transaction protocol: event lock,
// payment row lock, SUM of SUCCEEDED refunds, clock_timestamp() once, then
// refunds + RefundCompleted outbox + payments.updated_at in one transaction.
export interface RefundCommand {
  readonly paymentId: string;
  // null: refund the full remaining amount read under the locks.
  readonly amountMinor: bigint | null;
  readonly reason: string;
  // null for automatic refunds (PAY-14/15), which have no human actor.
  readonly actorUserId: string | null;
}

// Wire-ready values: lowercase UUIDs, two-decimal money strings.
export type RefundRecord = Readonly<{
  refundId: string;
  paymentId: string;
  // PENDING_MANUAL: a SePay refund waiting for ops (ADR-0012 DEC-40).
  status: "SUCCEEDED" | "PENDING_MANUAL";
  amount: string;
  currency: string;
}>;

export type RefundResult =
  | { readonly kind: "REFUNDED"; readonly refund: RefundRecord }
  | { readonly kind: "REJECTED"; readonly reason: RefundRejection }
  | { readonly kind: "NOT_FOUND" };

export interface RefundRepository {
  refund(command: RefundCommand): Promise<RefundResult>;
}

// PAY-23 / ADR-0012 DEC-40: ops confirms a PENDING_MANUAL refund.
export interface RefundOwner {
  readonly paymentId: string;
  readonly eventId: string;
  readonly organizationId: string;
}

export type ConfirmRefundResult =
  | { readonly kind: "CONFIRMED"; readonly refund: RefundRecord }
  | { readonly kind: "NOT_PENDING" }
  | { readonly kind: "NOT_FOUND" };

export interface ManualRefundRepository {
  // Immutable owner ids, read before any lock so Identity can be asked first.
  findRefundOwner(refundId: string): Promise<RefundOwner | null>;
  confirmManual(
    refundId: string,
    bankReference: string,
  ): Promise<ConfirmRefundResult>;
}

export interface RefundInput extends RefundRequest {
  readonly paymentId: string;
  readonly actorUserId: string | null;
}

export async function refundPayment(
  repository: RefundRepository,
  input: RefundInput,
): Promise<RefundResult> {
  const request = validateRefundRequest(input);
  if (input.actorUserId !== null && !UUID_REGEX.test(input.actorUserId))
    throw new RefundRequestError("INVALID_REFUND_ACTOR");
  return repository.refund({
    paymentId: input.paymentId,
    amountMinor: request.amountMinor,
    reason: request.reason,
    actorUserId: input.actorUserId,
  });
}
