import type { Event } from "../generated/client";

// HTTP response shapes (shared/contracts/http/event.openapi.json). RFC 3339
// UTC times, snake_case fields, numeric version. Kept apart from the use
// cases so a contract change touches only this file.

export function eventDetail(e: Event) {
  return {
    id: e.id,
    organization_id: e.organization_id,
    created_by: e.created_by,
    title: e.title,
    slug: e.slug,
    description: e.description,
    status: e.status,
    starts_at: e.starts_at.toISOString(),
    ends_at: e.ends_at.toISOString(),
    timezone: e.timezone,
    venue: e.venue,
    cancelled_reason: e.cancelled_reason,
    published_at: e.published_at?.toISOString() ?? null,
    cancelled_at: e.cancelled_at?.toISOString() ?? null,
    created_at: e.created_at.toISOString(),
    updated_at: e.updated_at.toISOString(),
    version: Number(e.version),
  };
}

export function organizerItem(e: Event) {
  return {
    id: e.id,
    title: e.title,
    slug: e.slug,
    status: e.status,
    starts_at: e.starts_at.toISOString(),
    ends_at: e.ends_at.toISOString(),
  };
}

export function publicItem(e: Event) {
  return {
    id: e.id,
    slug: e.slug,
    title: e.title,
    starts_at: e.starts_at.toISOString(),
    organization_id: e.organization_id,
  };
}

// Public detail never exposes created_by, version or internal timestamps.
export function publicDetail(e: Event) {
  return {
    id: e.id,
    slug: e.slug,
    organization_id: e.organization_id,
    title: e.title,
    description: e.description,
    starts_at: e.starts_at.toISOString(),
    ends_at: e.ends_at.toISOString(),
    timezone: e.timezone,
    venue: e.venue,
    status: e.status,
  };
}

export function page<T>(
  result: { rows: Event[]; total: number; limit: number; offset: number },
  item: (e: Event) => T,
) {
  return {
    items: result.rows.map(item),
    total: result.total,
    limit: result.limit,
    offset: result.offset,
  };
}
