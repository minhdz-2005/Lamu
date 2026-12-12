import {
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { extractVerifiedIdentity, fail } from "@lamu/runtime";
import {
  AuthorizationUnavailableError,
  confirmManualRefund,
  requestOpsRefund,
  type ManualRefundDependencies,
  type OpsRefundDependencies,
} from "../application/ops-refund";
import { RefundRequestError, type RefundRejection } from "../domain/refund";

export const OPS_REFUNDS = Symbol("OPS_REFUNDS");
export const MANUAL_REFUNDS = Symbol("MANUAL_REFUNDS");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONFLICT_MESSAGE: Record<RefundRejection, string> = {
  PAYMENT_NOT_SUCCEEDED: "Payment has not succeeded",
  REFUND_EXCEEDS_REMAINING: "Refund amount exceeds the remaining balance",
  NOTHING_TO_REFUND: "Payment is already fully refunded",
};

function invalid(): never {
  fail(400, "VALIDATION_FAILED", "Invalid request");
}

// RefundPaymentRequest: optional body, only `amount` and `reason`, both
// strings when present; the domain checks their format.
function bodyOf(body: unknown): { amount?: string; reason?: string } {
  if (body === undefined) return {};
  if (typeof body !== "object" || body === null || Array.isArray(body))
    invalid();
  const fields = body as Record<string, unknown>;
  for (const [key, value] of Object.entries(fields))
    if ((key !== "amount" && key !== "reason") || typeof value !== "string")
      invalid();
  return fields as { amount?: string; reason?: string };
}

// PAY-16 internal endpoint (BR-PAY-08: never routed by the Gateway). The
// caller's X-User-Id is the actor checked against payment.refund (DEC-09).
@Controller("internal/payments")
export class RefundController {
  constructor(
    @Inject(OPS_REFUNDS) private readonly refunds: OpsRefundDependencies,
    @Inject(MANUAL_REFUNDS) private readonly manual: ManualRefundDependencies,
  ) {}

  // PAY-23 / ADR-0012 DEC-40: ops confirms a SePay refund it paid back by
  // hand. Body is exactly {bank_reference}; same 401/400/404/403/502 order.
  @Post("refunds/:refundId/confirm")
  @HttpCode(200)
  async confirm(
    @Param("refundId") refundId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { userId } = extractVerifiedIdentity(req);
    const body = req.body as unknown;
    if (
      typeof body !== "object" ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      typeof (body as { bank_reference?: unknown }).bank_reference !== "string"
    )
      invalid();
    const requestId = res.getHeader("X-Request-Id");
    let result;
    try {
      result = await confirmManualRefund(this.manual, {
        refundId,
        actorUserId: userId,
        bankReference: (body as { bank_reference: string }).bank_reference,
        requestId: typeof requestId === "string" ? requestId : null,
      });
    } catch (error) {
      if (error instanceof RefundRequestError) invalid();
      if (error instanceof AuthorizationUnavailableError)
        fail(502, "UPSTREAM_UNAVAILABLE", "Identity unavailable");
      throw error;
    }
    if (result.kind === "NOT_FOUND") fail(404, "NOT_FOUND", "Refund not found");
    if (result.kind === "FORBIDDEN")
      fail(403, "FORBIDDEN", "Permission denied");
    if (result.kind === "NOT_PENDING")
      fail(409, "CONFLICT", "Refund is not waiting for manual confirmation");
    const { refund } = result;
    return {
      refund_id: refund.refundId,
      payment_id: refund.paymentId,
      status: refund.status,
      amount: refund.amount,
      currency: refund.currency,
    };
  }

  @Post(":paymentId/refund")
  @HttpCode(200)
  async refund(
    @Param("paymentId") paymentId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { userId } = extractVerifiedIdentity(req);
    if (!UUID.test(paymentId)) invalid();
    const body = bodyOf(req.body);
    const requestId = res.getHeader("X-Request-Id");
    let result;
    try {
      result = await requestOpsRefund(this.refunds, {
        paymentId: paymentId.toLowerCase(),
        actorUserId: userId,
        amount: body.amount,
        reason: body.reason,
        requestId: typeof requestId === "string" ? requestId : null,
      });
    } catch (error) {
      if (error instanceof RefundRequestError) invalid();
      if (error instanceof AuthorizationUnavailableError)
        fail(502, "UPSTREAM_UNAVAILABLE", "Identity unavailable");
      throw error;
    }
    if (result.kind === "NOT_FOUND")
      fail(404, "NOT_FOUND", "Payment not found");
    if (result.kind === "FORBIDDEN")
      fail(403, "FORBIDDEN", "Permission denied");
    if (result.kind === "REJECTED")
      fail(409, "CONFLICT", CONFLICT_MESSAGE[result.reason]);
    const { refund } = result;
    return {
      refund_id: refund.refundId,
      payment_id: refund.paymentId,
      status: refund.status,
      amount: refund.amount,
      currency: refund.currency,
    };
  }
}
