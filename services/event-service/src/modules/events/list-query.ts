import { fail } from "@lamu/runtime";
import { WITH_OFFSET } from "./dto/create-event.dto";

export const STATUSES = ["DRAFT", "PUBLISHED", "CANCELLED"] as const;
export type EventStatus = (typeof STATUSES)[number];

export interface ListQuery {
  status?: EventStatus;
  from?: Date;
  to?: Date;
  limit: number;
  offset: number;
}

const ALLOWED = ["status", "from", "to", "limit", "offset"];

// Parsed by hand like Identity's pagination(): a repeated parameter arrives as
// an array and is rejected instead of silently taking the first value.
export function parseListQuery(query: Record<string, unknown>): ListQuery {
  if (Object.keys(query).some((k) => !ALLOWED.includes(k)))
    fail(400, "VALIDATION_FAILED", "Invalid query");

  const int = (value: unknown, fallback: number, min: number, max: number) => {
    if (value === undefined) return fallback;
    if (
      typeof value !== "string" ||
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < min ||
      Number(value) > max
    )
      fail(400, "VALIDATION_FAILED", "Invalid pagination");
    return Number(value);
  };

  // Same input rule as POST /events: ISO 8601 with an explicit offset.
  const time = (value: unknown, name: string) => {
    if (value === undefined) return undefined;
    const date = typeof value === "string" ? new Date(value) : new Date(NaN);
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T/.test(value) ||
      !WITH_OFFSET.test(value) ||
      Number.isNaN(date.getTime())
    )
      fail(400, "VALIDATION_FAILED", `Invalid ${name}`);
    return date;
  };

  const status = query.status;
  if (
    status !== undefined &&
    (typeof status !== "string" || !STATUSES.includes(status as EventStatus))
  )
    fail(400, "VALIDATION_FAILED", "Invalid status");

  const from = time(query.from, "from");
  const to = time(query.to, "to");
  if (from && to && to <= from)
    fail(400, "VALIDATION_FAILED", "to must be after from");

  return {
    status: status as EventStatus | undefined,
    from,
    to,
    limit: int(query.limit, 20, 1, 100),
    offset: int(query.offset, 0, 0, 2147483647),
  };
}

export interface PublicListQuery {
  q?: string;
  from?: Date;
  limit: number;
  offset: number;
}

// GET /public/events?q=&from=&limit=&offset=. Reuses the organizer parser for
// from/limit/offset; q is a trimmed, case-insensitive substring (1–100 chars).
export function parsePublicQuery(query: Record<string, unknown>): PublicListQuery {
  if (Object.keys(query).some((k) => !["q", "from", "limit", "offset"].includes(k)))
    fail(400, "VALIDATION_FAILED", "Invalid query");
  const { q, ...rest } = query;
  const base = parseListQuery(rest);
  if (q !== undefined && (typeof q !== "string" || q.trim().length > 100))
    fail(400, "VALIDATION_FAILED", "Invalid q");
  const text = typeof q === "string" ? q.trim() : "";
  return {
    q: text || undefined,
    from: base.from,
    limit: base.limit,
    offset: base.offset,
  };
}
