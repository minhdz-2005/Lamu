// Event aggregate: constants and business rules. Framework-free on purpose
// (no Nest, no Prisma) so the rules can be unit-tested and reused by any
// adapter. Violations are reported as DomainError; the application layer maps
// them to HTTP. Rule ids refer to docs/architecture.md and docs/api/catalog.md.

export const STATUSES = ["DRAFT", "PUBLISHED", "CANCELLED"] as const;
export type EventStatus = (typeof STATUSES)[number];

// BR-FMT-04: same slug rule as organizations; unique within one organization.
export const SLUG = /^[a-z0-9](?:-?[a-z0-9]){2,59}$/;
// BR-FMT-07: input times carry an explicit offset (the frontend sends +07:00).
export const WITH_OFFSET = /(Z|[+-]\d{2}:\d{2})$/;
// BR-FMT-08: the only timezone at MUST.
export const TIMEZONE = "Asia/Ho_Chi_Minh";
export const MAX_HORIZON_MS = 2 * 365 * 24 * 60 * 60 * 1000;

export type DomainErrorKind = "INVALID" | "CONFLICT" | "TIME_LOCKED";
export class DomainError extends Error {
  constructor(
    readonly kind: DomainErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface Venue {
  name?: string;
  address?: string;
}

/** The fields a rule needs; persistence rows satisfy it structurally. */
export interface EventState {
  status: string;
  title: string;
  slug: string;
  description: string;
  starts_at: Date;
  ends_at: Date;
  venue: unknown;
  version: bigint | number;
}

export function assertSchedule(
  startsAt: Date,
  endsAt: Date,
  now: Date,
  checkHorizon = true,
) {
  if (endsAt <= startsAt)
    throw new DomainError("INVALID", "ends_at must be after starts_at");
  if (checkHorizon && endsAt.getTime() > now.getTime() + MAX_HORIZON_MS)
    throw new DomainError("INVALID", "Event must end within two years");
}

/** DRAFT -> PUBLISHED is the only publish transition. */
export function assertPublishable(status: string) {
  if (status !== "DRAFT")
    throw new DomainError("CONFLICT", "Only a DRAFT event can be published");
}

/**
 * DRAFT|PUBLISHED -> CANCELLED. Returns whether consumers must be told:
 * a DRAFT was never announced, so nothing downstream has to be undone.
 */
export function cancellation(status: string): { announce: boolean } {
  if (status === "CANCELLED")
    throw new DomainError("CONFLICT", "Event is already cancelled");
  return { announce: status === "PUBLISHED" };
}

export interface EventChanges {
  title?: string;
  slug?: string;
  description?: string;
  starts_at?: Date;
  ends_at?: Date;
  venue?: Venue;
}

export interface UpdatePlan {
  /** Only the fields whose value really changes. Empty means no-op. */
  changes: EventChanges;
  /** EventUpdated is emitted only while PUBLISHED (decision 6, BR-EVT-06). */
  announce: boolean;
}

/**
 * Decision 6 (docs/architecture.md): a PUBLISHED event keeps its slug and,
 * until Registration exposes sold + reserved, its time (fail closed with
 * TIME_LOCKED). CANCELLED is read-only. Unchanged values are dropped so that
 * a request that changes nothing creates no version and no message.
 */
export function planUpdate(
  current: EventState,
  input: EventChanges,
  now: Date,
): UpdatePlan {
  if (current.status === "CANCELLED")
    throw new DomainError("CONFLICT", "A cancelled event cannot be edited");

  const changes: EventChanges = {};
  if (input.title !== undefined && input.title !== current.title)
    changes.title = input.title;
  if (input.slug !== undefined && input.slug !== current.slug)
    changes.slug = input.slug;
  if (input.description !== undefined && input.description !== current.description)
    changes.description = input.description;
  if (input.starts_at && input.starts_at.getTime() !== current.starts_at.getTime())
    changes.starts_at = input.starts_at;
  if (input.ends_at && input.ends_at.getTime() !== current.ends_at.getTime())
    changes.ends_at = input.ends_at;
  if (input.venue !== undefined && canonical(input.venue) !== canonical(current.venue))
    changes.venue = { ...input.venue };

  const published = current.status === "PUBLISHED";
  if (published && changes.slug !== undefined)
    throw new DomainError("CONFLICT", "Slug cannot change after publish");
  if (published && (changes.starts_at || changes.ends_at))
    throw new DomainError("TIME_LOCKED", "Time cannot change after publish");

  if (changes.starts_at || changes.ends_at)
    assertSchedule(
      changes.starts_at ?? current.starts_at,
      changes.ends_at ?? current.ends_at,
      now,
      changes.ends_at !== undefined,
    );
  return { changes, announce: published };
}

/** Public pages see an event once it has been published. */
export function publiclyVisible(status: string, publishedAt: Date | null) {
  return status === "PUBLISHED" || (status === "CANCELLED" && publishedAt !== null);
}

// Order-insensitive JSON for comparing venue objects.
export function canonical(value: unknown): string {
  const v = (value ?? {}) as Record<string, unknown>;
  return JSON.stringify(Object.keys(v).sort().map((k) => [k, v[k]]));
}
