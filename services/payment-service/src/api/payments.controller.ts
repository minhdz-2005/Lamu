import { Controller, Get, Inject, Param } from "@nestjs/common";
import { fail } from "@lamu/runtime";
import type {
  PaymentLookupRepository,
  PaymentRecord,
} from "../application/lookup-payment";

export const PAYMENT_LOOKUPS = Symbol("PAYMENT_LOOKUPS");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidOf(value: string): string {
  if (!UUID.test(value)) fail(400, "VALIDATION_FAILED", "Invalid request");
  return value.toLowerCase();
}

function found(record: PaymentRecord | null): PaymentRecord {
  if (!record) fail(404, "NOT_FOUND", "Payment not found");
  return record;
}

// PAY-12 internal, read-only lookups (BR-PAY-08: never routed by the Gateway).
@Controller("internal/payments")
export class PaymentsController {
  constructor(
    @Inject(PAYMENT_LOOKUPS) private readonly lookups: PaymentLookupRepository,
  ) {}

  @Get("by-reservation/:reservationId")
  async byReservation(@Param("reservationId") reservationId: string) {
    const record = found(
      await this.lookups.findByReservation(uuidOf(reservationId)),
    );
    return {
      payment_id: record.id,
      reservation_id: record.reservationId,
      status: record.status,
      amount: record.amount,
      currency: record.currency,
      provider_reference: record.providerReference,
      refunded_amount: record.refundedAmount,
      created_at: record.createdAt,
      updated_at: record.updatedAt,
    };
  }

  @Get(":paymentId")
  async byId(@Param("paymentId") paymentId: string) {
    const record = found(await this.lookups.findById(uuidOf(paymentId)));
    return {
      payment_id: record.id,
      reservation_id: record.reservationId,
      event_id: record.eventId,
      organization_id: record.organizationId,
      status: record.status,
      amount: record.amount,
      currency: record.currency,
      provider_reference: record.providerReference,
      expires_at: record.expiresAt,
      settlement_due_at: record.settlementDueAt,
      refunded_amount: record.refundedAmount,
      created_at: record.createdAt,
      updated_at: record.updatedAt,
    };
  }
}
