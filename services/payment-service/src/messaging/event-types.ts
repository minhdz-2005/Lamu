export interface EventPayloads {
  ReservationCreated: {
    reservation_id: string;
    event_id: string;
    organization_id: string;
    user_id: string;
    total_amount: string;
    currency: string;
    expires_at: string;
  };
  EventCancelled: {
    event_id: string;
    organization_id: string;
    slug: string;
    title: string;
    status: "CANCELLED";
    starts_at: string;
    ends_at: string;
    cancelled_reason: string;
  };
  PaymentSucceeded: {
    payment_id: string;
    reservation_id: string;
    event_id: string;
    amount: string;
    currency: string;
  };
  PaymentFailed: {
    payment_id: string;
    reservation_id: string;
    event_id: string;
    failure_reason: string;
  };
  RefundCompleted: {
    refund_id: string;
    payment_id: string;
    reservation_id: string;
    event_id: string;
    organization_id: string;
    amount: string;
    currency: string;
  };
}
export type PaymentEventType = keyof EventPayloads;
interface AggregateTypes {
  ReservationCreated: "reservation";
  EventCancelled: "event";
  PaymentSucceeded: "payment";
  PaymentFailed: "payment";
  RefundCompleted: "refund";
}
interface Producers {
  ReservationCreated: "registration";
  EventCancelled: "event-service";
  PaymentSucceeded: "payment";
  PaymentFailed: "payment";
  RefundCompleted: "payment";
}
export type PaymentEnvelope = {
  [E in PaymentEventType]: Readonly<{
    event_id: string;
    event_type: E;
    version: 1;
    occurred_at: string;
    aggregate_type: AggregateTypes[E];
    aggregate_id: string;
    producer: Producers[E];
    payload: Readonly<EventPayloads[E]>;
  }>;
}[PaymentEventType];
export type InboundPaymentEnvelope = Extract<
  PaymentEnvelope,
  { event_type: "ReservationCreated" | "EventCancelled" }
>;
export type PaymentQueue = "payment.checkout" | "payment.event-cancelled";
export interface TransportContext {
  readonly correlationId?: string | null;
  readonly causationId?: string | null;
}
export interface PaymentDelivery {
  readonly event: InboundPaymentEnvelope;
  readonly messageId: string;
  readonly timestamp: number;
  readonly correlationId?: string;
  readonly causationId?: string;
}
