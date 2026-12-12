import { UUID_REGEX } from "@lamu/runtime";
import { RefundRequestError, validateRefundRequest } from "../domain/refund";
import type { PaymentLookupRepository } from "./lookup-payment";
import {
  refundPayment,
  type ConfirmRefundResult,
  type ManualRefundRepository,
  type RefundRepository,
  type RefundResult,
} from "./refund-payment";

// PAY-16 ops refund (POST /internal/payments/{id}/refund, BR-PAY-07).
// Order: validate input, read the payment's event and organization, ask
// Identity for payment.refund on the EVENT scope, then refund. Identity is
// asked before the repository takes any lock (no HTTP while holding locks);
// event_id and organization_id are immutable, so reading them first is safe.
export interface RefundAuthorization {
  readonly actorUserId: string;
  readonly eventId: string;
  readonly organizationId: string;
  readonly requestId: string | null;
}

export interface RefundAuthorizer {
  // true: allowed; false: an explicit deny. Throws
  // AuthorizationUnavailableError when there is no trustworthy answer.
  authorizeRefund(ask: RefundAuthorization): Promise<boolean>;
}

export class AuthorizationUnavailableError extends Error {
  constructor() {
    super("Identity authorization unavailable");
    this.name = "AuthorizationUnavailableError";
  }
}

export interface OpsRefundDependencies {
  readonly lookups: Pick<PaymentLookupRepository, "findById">;
  readonly authorizer: RefundAuthorizer;
  readonly refunds: RefundRepository;
}

export interface OpsRefundInput {
  readonly paymentId: string;
  readonly actorUserId: string;
  readonly amount?: string;
  readonly reason?: string;
  readonly requestId: string | null;
}

export type OpsRefundResult = RefundResult | { readonly kind: "FORBIDDEN" };

export async function requestOpsRefund(
  dependencies: OpsRefundDependencies,
  input: OpsRefundInput,
): Promise<OpsRefundResult> {
  validateRefundRequest(input);
  if (!UUID_REGEX.test(input.actorUserId))
    throw new RefundRequestError("INVALID_REFUND_ACTOR");
  const payment = await dependencies.lookups.findById(input.paymentId);
  if (!payment) return { kind: "NOT_FOUND" };
  const allowed = await dependencies.authorizer.authorizeRefund({
    actorUserId: input.actorUserId,
    eventId: payment.eventId,
    organizationId: payment.organizationId,
    requestId: input.requestId,
  });
  if (!allowed) return { kind: "FORBIDDEN" };
  return refundPayment(dependencies.refunds, {
    paymentId: input.paymentId,
    amount: input.amount,
    reason: input.reason,
    actorUserId: input.actorUserId,
  });
}

// PAY-23 / ADR-0012 DEC-40: ops returned the money outside Lamu and confirms
// it with the bank reference. Same permission and order as a refund: input,
// owner lookup, Identity, then the locked change (no HTTP under locks).
const BANK_REFERENCE = /^[\x21-\x7e]{1,128}$/;

export interface ManualRefundDependencies {
  readonly authorizer: RefundAuthorizer;
  readonly manual: ManualRefundRepository;
}

export interface ConfirmManualRefundInput {
  readonly refundId: string;
  readonly actorUserId: string;
  readonly bankReference: string;
  readonly requestId: string | null;
}

export async function confirmManualRefund(
  dependencies: ManualRefundDependencies,
  input: ConfirmManualRefundInput,
): Promise<ConfirmRefundResult | { readonly kind: "FORBIDDEN" }> {
  if (!UUID_REGEX.test(input.actorUserId))
    throw new RefundRequestError("INVALID_REFUND_ACTOR");
  if (
    !UUID_REGEX.test(input.refundId) ||
    !BANK_REFERENCE.test(input.bankReference)
  )
    throw new RefundRequestError("INVALID_REFUND_CONFIRMATION");
  const refundId = input.refundId.toLowerCase();
  const owner = await dependencies.manual.findRefundOwner(refundId);
  if (!owner) return { kind: "NOT_FOUND" };
  const allowed = await dependencies.authorizer.authorizeRefund({
    actorUserId: input.actorUserId,
    eventId: owner.eventId,
    organizationId: owner.organizationId,
    requestId: input.requestId,
  });
  if (!allowed) return { kind: "FORBIDDEN" };
  return dependencies.manual.confirmManual(refundId, input.bankReference);
}
