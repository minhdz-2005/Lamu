import { Controller, Inject, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { fail } from "@lamu/runtime";
import { JwtGuard, type VerifiedRequest } from "../auth/jwt.guard";
import { ProxyService } from "./proxy.service";

export const PAYMENT_URL = Symbol("PAYMENT_URL");

// The buyer opens or cancels SePay checkout for their own reservation; Payment checks the
// owner from X-User-Id, which ProxyService sets from the verified JWT only.
// Lookups, simulate and refunds stay internal (PAY-11/12/16).
@Controller("api/payments")
@UseGuards(JwtGuard)
export class PaymentsController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject(PAYMENT_URL) private readonly paymentUrl: string | undefined,
  ) {}

  @Post("checkout") checkout(
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    if (!this.paymentUrl)
      fail(503, "SERVICE_UNAVAILABLE", "Payment service not configured");
    return this.proxy.forward(
      "/internal/payments/checkout",
      req,
      res,
      req.identity,
      { url: this.paymentUrl, name: "Payment" },
    );
  }

  @Post("cancel") cancel(@Req() req: VerifiedRequest, @Res() res: Response) {
    if (!this.paymentUrl)
      fail(503, "SERVICE_UNAVAILABLE", "Payment service not configured");
    return this.proxy.forward(
      "/internal/payments/cancel",
      req,
      res,
      req.identity,
      { url: this.paymentUrl, name: "Payment", timeoutMs: 8000 },
    );
  }
}
