export const SLUG_REGEX = /^[a-z0-9](?:-?[a-z0-9]){2,59}$/;
export const MONEY_DECIMAL_REGEX = /^\d+\.\d{2}$/;
export const TICKET_CODE_REGEX = /^LUMA-[0-9A-F]{4}-[0-9A-F]{4}$/;

export const PERMISSION_CODES = [
  "org.read",
  "org.profile.update",
  "org.member.read",
  "org.member.manage",
  "event.create",
  "event.read",
  "event.update",
  "event.publish",
  "event.cancel",
  "ticket.checkin",
  "payment.refund",
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export type ServiceProducer =
  | "identity"
  | "identity-service"
  | "event"
  | "registration"
  | "payment"
  | "notification";

export interface EventEnvelope<TPayload = Record<string, unknown>> {
  event_id: string;
  event_type: string;
  version: 1;
  occurred_at: string;
  aggregate_type: string;
  aggregate_id: string;
  producer: ServiceProducer;
  payload: TPayload;
}

export const CONTRACT_ERROR_CODES = [
  "VALIDATION_FAILED",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "IDEMPOTENCY_KEY_REQUIRED",
  "CONFLICT",
  "SOLD_OUT",
  "SALES_CLOSED",
  "TIME_LOCKED",
  "EMAIL_TAKEN",
  "SLUG_TAKEN",
  "ALREADY_CHECKED_IN",
  "TICKET_VOIDED",
  "UPSTREAM_UNAVAILABLE",
] as const;

export type ContractErrorCode = (typeof CONTRACT_ERROR_CODES)[number];
