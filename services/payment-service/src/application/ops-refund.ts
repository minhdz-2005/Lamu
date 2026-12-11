import { UUID_REGEX } from "@lamu/runtime";
import { RefundRequestError, validateRefundRequest } from "../domain/refund";
import type { PaymentLookupRepository } from "./lookup-payment";
import {
  refundPayment,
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
