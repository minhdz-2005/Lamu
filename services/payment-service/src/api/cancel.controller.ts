import { Controller, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { extractVerifiedIdentity, fail } from "@lamu/runtime";
import {
  cancelSepayPayment,
  type SepayCancellationDependencies,
} from "../application/cancel-sepay-payment";

export const SEPAY_CANCELLATIONS = Symbol("SEPAY_CANCELLATIONS");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller("internal/payments")
export class CancelPaymentController {
  constructor(
    @Inject(SEPAY_CANCELLATIONS)
    private readonly dependencies: SepayCancellationDependencies,
  ) {}

  @Post("cancel")
  @HttpCode(200)
  async cancel(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { userId } = extractVerifiedIdentity(req);
    const body = req.body as Record<string, unknown> | null;
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      typeof body.reservation_id !== "string" ||
      !UUID.test(body.reservation_id)
    )
      fail(400, "VALIDATION_FAILED", "Invalid request");
    const result = await cancelSepayPayment(this.dependencies, {
      reservationId: body.reservation_id.toLowerCase(),
      userId,
    });
    if (result.kind === "NOT_FOUND")
      fail(404, "NOT_FOUND", "Payment not found");
    if (result.kind === "NOT_PENDING")
      fail(409, "PAYMENT_NOT_PENDING", "Payment cannot be cancelled");
    if (result.kind === "NOT_READY")
      fail(409, "PAYMENT_NOT_READY", "SePay checkout has not started");
    if (result.kind === "PROVIDER_UNAVAILABLE")
      fail(
        502,
        "UPSTREAM_UNAVAILABLE",
        "SePay unavailable; cancellation outcome is unknown",
      );
    if (result.kind === "PROCESSING") res.status(202);
    return { reservation_id: result.reservationId, outcome: result.kind };
  }
}
