import { randomUUID } from "node:crypto";

// Message contract of Event Service (shared/contracts/events/*.v1.schema.json).
// Pure builders: the application layer stores the result in outbox_events in
// the same transaction as the state change (transactional outbox); the worker
// publishes the stored envelope unchanged.

export const PRODUCER = "event-service";
export const EXCHANGE = "lamu.events";
// Draft routing keys, same shape as Identity (<producer>.<aggregate>.<action>.v1).
// Pending the messaging contract review in docs/api/messaging.md.
export const ROUTES = Object.freeze({
  EventPublished: "event.event.published.v1",
  EventUpdated: "event.event.updated.v1",
  EventCancelled: "event.event.cancelled.v1",
} as const);
// Local delivery queue so mandatory publishes are routable and observable
// before Registration/Payment declare their own queues.
export const QUEUE = "event.delivery.v1";

export type EventMessageType = keyof typeof ROUTES;

export interface Envelope<P = Record<string, unknown>> {
  event_id: string;
  event_type: EventMessageType;
  version: 1;
  occurred_at: Date;
  aggregate_type: "event";
  aggregate_id: string;
  producer: typeof PRODUCER;
  payload: P;
}

/** The persisted columns every message reads; a Prisma Event row fits. */
export interface EventSnapshot {
  id: string;
  organization_id: string;
  slug: string;
  title: string;
  status: string;
  starts_at: Date;
  ends_at: Date;
  cancelled_reason: string | null;
}

function envelope<P>(
  type: EventMessageType,
  e: EventSnapshot,
  occurredAt: Date,
  payload: P,
): Envelope<P> {
  return {
    event_id: randomUUID(),
    event_type: type,
    version: 1,
    occurred_at: occurredAt,
    aggregate_type: "event",
    aggregate_id: e.id,
    producer: PRODUCER,
    payload,
  };
}

// Snapshot fields Registration copies into event_snapshot.
function snapshot(e: EventSnapshot) {
  return {
    event_id: e.id,
    organization_id: e.organization_id,
    slug: e.slug,
    title: e.title,
    status: e.status,
    starts_at: e.starts_at.toISOString(),
    ends_at: e.ends_at.toISOString(),
  };
}

export function eventPublished(e: EventSnapshot, at: Date) {
  return envelope("EventPublished", e, at, snapshot(e));
}

// EventUpdated carries no organization_id (contract table in events README).
export function eventUpdated(e: EventSnapshot, at: Date) {
  const { organization_id: _ignored, ...payload } = snapshot(e);
  return envelope("EventUpdated", e, at, payload);
}

export function eventCancelled(e: EventSnapshot, at: Date) {
  return envelope("EventCancelled", e, at, {
    ...snapshot(e),
    cancelled_reason: e.cancelled_reason ?? "",
  });
}
