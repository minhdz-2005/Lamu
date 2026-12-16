import { Controller, HttpCode, Inject, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { extractVerifiedIdentity, fail } from "@lamu/runtime";
import type { SepayConfig } from "../config";
import { buildSepayCheckout } from "../domain/sepay";
import type { PostgresSepayRepository } from "../infrastructure/sepay.repository";

export const SEPAY_CHECKOUTS = Symbol("SEPAY_CHECKOUTS");
export const SEPAY_SETTINGS = Symbol("SEPAY_SETTINGS");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(): never {
  fail(400, "VALIDATION_FAILED", "Invalid request");
}

function reservationOf(body: unknown): string {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    invalid();
  const fields = body as Record<string, unknown>;
  const keys = Object.keys(fields);
  if (keys.length !== 1 || keys[0] !== "reservation_id") invalid();
  const id = fields.reservation_id;
  if (typeof id !== "string" || !UUID.test(id)) invalid();
  return id.toLowerCase();
}

// PAY-23 / ADR-0012 DEC-35: registered only in sepay_sandbox mode. Gateway
// route POST /api/payments/checkout; X-User-Id is the verified buyer. The
// response carries a signed form, never the key; settling happens only in
// the reconciler, and the UI learns the outcome from the reservation.
@Controller("internal/payments")
export class CheckoutController {
  constructor(
    @Inject(SEPAY_CHECKOUTS)
    private readonly checkouts: Pick<PostgresSepayRepository, "startCheckout">,
    @Inject(SEPAY_SETTINGS) private readonly sepay: SepayConfig,
  ) {}

  @Post("checkout")
  @HttpCode(200)
  async checkout(@Req() req: Request) {
    const { userId } = extractVerifiedIdentity(req);
    const reservationId = reservationOf(req.body);
    const started = await this.checkouts.startCheckout(reservationId, userId);
    if (started.kind === "NOT_FOUND")
      fail(404, "NOT_FOUND", "Payment not found");
    if (started.kind === "FINAL")
      fail(409, "PAYMENT_NOT_PENDING", "Payment is already final");
    if (started.kind === "EXPIRED")
      fail(409, "RESERVATION_EXPIRED", "Reservation hold has expired");
    const form = buildSepayCheckout(
      {
        merchantId: this.sepay.merchantId,
        paymentId: started.paymentId,
        reservationId: started.reservationId,
        amount: started.amount,
        currency: started.currency,
        paymentMethod: this.sepay.paymentMethod,
        returnUrl: this.sepay.returnUrl,
      },
      this.sepay.secretKey,
    );
    return {
      payment_id: started.paymentId,
      reservation_id: started.reservationId,
      provider: "sepay",
      action_url: this.sepay.checkoutUrl,
      method: "POST",
      fields: form.fields.map(([name, value]) => ({ name, value })),
      amount: started.amount,
      currency: started.currency,
      expires_at: started.expiresAt.toISOString(),
    };
  }
}
