import { Controller, HttpCode, Inject, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { fail, readHeaderValues } from "@lamu/runtime";
import type { SettlementRepository } from "../application/settle-payment";
import {
  simulatePayment,
  type SimulateOutcome,
} from "../application/simulate-payment";
import {
  hasSimulateProof,
  verifySimulateRequest,
} from "../domain/simulate-signature";
import { mockProviderReference } from "../infrastructure/settlement.repository";

export const PAYMENT_SETTLEMENTS = Symbol("PAYMENT_SETTLEMENTS");
export const SIMULATE_SECRET = Symbol("SIMULATE_SECRET");

const PAYMENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONFLICT_MESSAGE = {
  ALREADY_FINAL: "Payment is already final",
  EXPIRED: "Payment reservation has expired",
  CANCELLED: "Payment event was cancelled",
} as const;

function unauthenticated(): never {
  fail(401, "UNAUTHENTICATED", "Invalid or missing request signature");
}

function outcomeOf(body: unknown): SimulateOutcome {
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1
  )
    fail(400, "VALIDATION_FAILED", "Invalid request");
  const { outcome } = body as { outcome?: unknown };
  if (outcome !== "SUCCESS" && outcome !== "FAILURE")
    fail(400, "VALIDATION_FAILED", "Invalid request");
  return outcome;
}

// PAY-11 internal endpoint (DEC-05). Not routed by the Gateway: only callers
// holding PAYMENT_SIMULATE_HMAC_SECRET can sign a request.
@Controller("internal/payments")
export class SimulateController {
  constructor(
    @Inject(PAYMENT_SETTLEMENTS)
    private readonly settlements: SettlementRepository,
    @Inject(SIMULATE_SECRET) private readonly secret: string,
  ) {}

  @Post(":paymentId/simulate")
  @HttpCode(200)
  async simulate(@Param("paymentId") paymentId: string, @Req() req: Request) {
    const proof = {
      timestamps: readHeaderValues(req, "x-lamu-timestamp"),
      signatures: readHeaderValues(req, "x-lamu-signature"),
      secret: this.secret,
      nowSeconds: Math.floor(Date.now() / 1000),
    };
    if (!hasSimulateProof(proof)) unauthenticated();
    const outcome = outcomeOf(req.body);
    if (!PAYMENT_ID.test(paymentId))
      fail(400, "VALIDATION_FAILED", "Invalid request");
    if (!verifySimulateRequest({ ...proof, paymentId, outcome }))
      unauthenticated();
    const result = await simulatePayment(this.settlements, paymentId, outcome);
    if (result.kind === "NOT_FOUND")
      fail(404, "NOT_FOUND", "Payment not found");
    if (result.kind === "CONFLICT")
      fail(409, "CONFLICT", CONFLICT_MESSAGE[result.reason]);
    return {
      payment_id: paymentId,
      status: result.status,
      provider_reference: mockProviderReference(paymentId),
    };
  }
}
