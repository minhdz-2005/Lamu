import { randomUUID } from "node:crypto";

// Message contract of Event Service (shared/contracts/events/*.v1.schema.json).
// Pure builders: the application layer stores the result in outbox_events in
// the same transaction as the state change (transactional outbox); the worker
// publishes the stored envelope unchanged.

export const PRODUCER = "event";
// Topology from docs/api/messaging.md §1–§3 (draft pending team approval):
// one topic exchange per producer, routing key <aggregate>.<action>.v<major>.
export const EXCHANGE = "luma.event";
export const ROUTES = Object.freeze({
  EventPublished: "event.published.v1",
  EventUpdated: "event.updated.v1",
  EventCancelled: "event.cancelled.v1",
} as const);
export const DEAD_LETTER_EXCHANGE = "luma.dead";
// Consumer queues bound to luma.event (messaging.md §3). Registration and
// Payment own and consume them; the worker only declares them with the exact
// same arguments (assertQueue is idempotent) so mandatory publishes are
// routable, and kept, before those consumers exist.
export const CONSUMER_QUEUES = Object.freeze([
  {
    name: "registration.event-snapshot",
    routes: [ROUTES.EventPublished, ROUTES.EventUpdated, ROUTES.EventCancelled],
  },
  // Payment has no consumer yet, so its queue carries a message TTL: an
  // unconsumed backlog ages into payment.event-cancelled.dlq instead of growing
  // silently forever. The snapshot queue has no TTL because a Registration
  // restart must not cost events.
  {
    name: "payment.event-cancelled",
    routes: [ROUTES.EventCancelled],
    ttlMs: 86_400_000,
  },
] as const);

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
