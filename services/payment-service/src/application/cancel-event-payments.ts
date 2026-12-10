import {
  validatePaymentEvent,
  type PaymentDelivery,
} from "../messaging/contracts";

// One EventCancelled delivery, normalized for the repository (PAY-15).
export interface EventCancellation {
  readonly messageId: string;
  readonly eventId: string;
  readonly organizationId: string;
  // Full text, at most 300 code points (DEC-19); kept on the tombstone.
  readonly cancelledReason: string;
  // RFC3339 UTC occurred_at of the cancellation.
  readonly cancelledAt: string;
}
export type CancellationOutcome =
  | { readonly kind: "DUPLICATE" }
  | {
      readonly kind: "APPLIED";
      readonly failed: number;
      readonly refunded: number;
    };
export interface CancellationRepository {
  cancelEvent(input: EventCancellation): Promise<CancellationOutcome>;
}
export class CancellationError extends Error {
  constructor(readonly code: "INVALID_CANCELLATION" | "CANCELLATION_MISMATCH") {
    super(code);
    this.name = "CancellationError";
  }
}

function cancellationInput(delivery: PaymentDelivery): EventCancellation {
  const event = delivery.event;
  if (
    !validatePaymentEvent(event) ||
    event.event_type !== "EventCancelled" ||
    delivery.messageId !== event.event_id
  )
    throw new CancellationError("INVALID_CANCELLATION");
  // Lower-case UUIDs: every writer must derive the same event lock key.
  return Object.freeze({
    messageId: event.event_id.toLowerCase(),
    eventId: event.payload.event_id.toLowerCase(),
    organizationId: event.payload.organization_id.toLowerCase(),
    cancelledReason: event.payload.cancelled_reason,
    cancelledAt: event.occurred_at,
  });
}

// Resolving is the consumer's only ACK signal; a throw is retried 1s/5s/25s
// and then dead-lettered (BR-ASY-05).
export function createCancellationHandler(
  repository: CancellationRepository,
): (delivery: PaymentDelivery) => Promise<void> {
  return async (delivery) => {
    await repository.cancelEvent(cancellationInput(delivery));
  };
}
