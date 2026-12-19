import type { PaymentConfig } from "../config";
import { formatMinor, parseMoney } from "../domain/money";
import {
  validatePaymentEvent,
  type PaymentDelivery,
} from "../messaging/contracts";

export interface ReservationCreation {
  readonly messageId: string;
  readonly reservationId: string;
  readonly eventId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly amount: string;
  readonly currency: "VND";
  readonly expiresAt: string;
  readonly correlationId?: string;
}
export type CreationPolicy = Pick<
  PaymentConfig,
  "providerMode" | "mockDelaySeconds"
>;
export interface PaymentRepository {
  createReservation(
    input: ReservationCreation,
    policy: CreationPolicy,
  ): Promise<void>;
}
export class PaymentCreationError extends Error {
  constructor(
    readonly code:
      | "INVALID_RESERVATION"
      | "INVALID_SCHEDULING"
      | "IMMUTABLE_RESERVATION_MISMATCH",
  ) {
    super(code);
    this.name = "PaymentCreationError";
  }
}

function minorAmount(text: string): bigint {
  try {
    return parseMoney(text);
  } catch {
    // parseMoney only throws MoneyError.
    throw new PaymentCreationError("INVALID_RESERVATION");
  }
}

function reservationInput(delivery: PaymentDelivery): ReservationCreation {
  const event = delivery.event;
  if (
    !validatePaymentEvent(event) ||
    event.event_type !== "ReservationCreated" ||
    delivery.messageId !== event.event_id
  )
    throw new PaymentCreationError("INVALID_RESERVATION");
  const payload = event.payload;
  const minor = minorAmount(payload.total_amount);
  if (
    payload.currency !== "VND" ||
    (delivery.correlationId !== undefined &&
      (typeof delivery.correlationId !== "string" ||
        Buffer.byteLength(delivery.correlationId) > 255))
  )
    throw new PaymentCreationError("INVALID_RESERVATION");
  return Object.freeze({
    messageId: event.event_id.toLowerCase(),
    reservationId: payload.reservation_id.toLowerCase(),
    eventId: payload.event_id.toLowerCase(),
    organizationId: payload.organization_id.toLowerCase(),
    userId: payload.user_id.toLowerCase(),
    amount: formatMinor(minor),
    currency: "VND",
    expiresAt: payload.expires_at,
    correlationId: delivery.correlationId,
  });
}

export function createPaymentHandler(
  repository: PaymentRepository,
  policy: CreationPolicy,
): (delivery: PaymentDelivery) => Promise<void> {
  if (
    !["mock", "manual", "sepay_sandbox"].includes(policy.providerMode) ||
    !Number.isInteger(policy.mockDelaySeconds) ||
    policy.mockDelaySeconds < 1 ||
    policy.mockDelaySeconds > 86400
  )
    throw new PaymentCreationError("INVALID_SCHEDULING");
  const settings = Object.freeze({ ...policy });
  return async (delivery) => {
    await repository.createReservation(reservationInput(delivery), settings);
  };
}
