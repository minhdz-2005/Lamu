import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { fail } from "@lamu/runtime";
import { DATABASE, type Database } from "../../database";
import type { Event, Prisma } from "../../generated/client";
import { AuthorizationService } from "./authorization.service";
import { type CreateEventDto, SLUG, TIMEZONE } from "./dto/create-event.dto";
import type { UpdateEventDto } from "./dto/update-event.dto";
import type { ListQuery, PublicListQuery } from "./list-query";

const TWO_YEARS_MS = 2 * 365 * 24 * 60 * 60 * 1000;

export interface EventView {
  id: string;
  organization_id: string;
  created_by: string;
  title: string;
  slug: string;
  description: string;
  status: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  venue: unknown;
  cancelled_reason: string | null;
  published_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

// RFC3339 UTC out, snake_case fields, numeric version (catalog conventions).
export function toView(e: Event): EventView {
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

@Injectable()
export class EventsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly authz: AuthorizationService,
  ) {}

  async create(userId: string, dto: CreateEventDto) {
    await this.authz.require(userId, "event.create", {
      type: "ORG",
      id: dto.organization_id,
    });

    const startsAt = new Date(dto.starts_at);
    const endsAt = new Date(dto.ends_at);
    if (endsAt <= startsAt)
      fail(400, "VALIDATION_FAILED", "ends_at must be after starts_at");
    if (endsAt.getTime() > Date.now() + TWO_YEARS_MS)
      fail(400, "VALIDATION_FAILED", "Event must end within two years");

    try {
      // BR-EVT-06: creating a DRAFT publishes no message, so no outbox row here.
      const created = await this.db.event.create({
        data: {
          id: randomUUID(),
          organization_id: dto.organization_id,
          created_by: userId,
          title: dto.title,
          slug: dto.slug,
          description: dto.description,
          starts_at: startsAt,
          ends_at: endsAt,
          timezone: dto.timezone ?? TIMEZONE,
          venue: { ...dto.venue },
        },
      });
      return { event_id: created.id, version: Number(created.version) };
    } catch (error) {
      if ((error as { code?: string }).code === "P2002")
        fail(409, "SLUG_TAKEN", "Slug already used in this organization");
      throw error;
    }
  }

  async get(userId: string, eventId: string) {
    const event = await this.load(eventId);
    // Check after loading: the permission is scoped to this event (and its org).
    await this.authz.require(userId, "event.read", { type: "EVENT", id: event.id });
    return toView(event);
  }

  // Organizer calendar. Window filter is on starts_at: [from, to).
  async list(userId: string, organizationId: string, q: ListQuery) {
    await this.authz.require(userId, "event.read", {
      type: "ORG",
      id: organizationId,
    });
    const where = {
      organization_id: organizationId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.from || q.to
        ? { starts_at: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lt: q.to } : {}) } }
        : {}),
    };
    const [rows, total] = await this.db.$transaction([
      this.db.event.findMany({
        where,
        orderBy: [{ starts_at: "asc" }, { id: "asc" }],
        take: q.limit,
        skip: q.offset,
        select: { id: true, title: true, slug: true, status: true, starts_at: true, ends_at: true },
      }),
      this.db.event.count({ where }),
    ]);
    return {
      items: rows.map((e) => ({
        id: e.id,
        title: e.title,
        slug: e.slug,
        status: e.status,
        starts_at: e.starts_at.toISOString(),
        ends_at: e.ends_at.toISOString(),
      })),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  // DRAFT -> PUBLISHED. The state change and the EventPublished outbox row
  // commit together, so a message exists if and only if the publish happened.
  async publish(userId: string, eventId: string) {
    const event = await this.load(eventId);
    await this.authz.require(userId, "event.publish", { type: "EVENT", id: event.id });
    if (event.status !== "DRAFT")
      fail(409, "CONFLICT", "Only a DRAFT event can be published");

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      // Conditional update: a concurrent publish/cancel makes count 0.
      const changed = await tx.event.updateMany({
        where: { id: event.id, status: "DRAFT" },
        data: { status: "PUBLISHED", published_at: now, version: { increment: 1 } },
      });
      if (changed.count !== 1)
        fail(409, "CONFLICT", "Event status changed, reload and retry");
      const saved = await tx.event.findUniqueOrThrow({ where: { id: event.id } });
      await tx.outboxEvent.create({
        data: envelope("EventPublished", saved, now, payloadOf(saved)),
      });
    });
    return { status: "PUBLISHED" };
  }

  // DRAFT|PUBLISHED -> CANCELLED. EventCancelled is emitted only when the
  // event had been PUBLISHED: a DRAFT was never announced, so no consumer
  // (Registration snapshot, Payment refunds) has anything to undo.
  async cancel(userId: string, eventId: string, reason: string) {
    const event = await this.load(eventId);
    await this.authz.require(userId, "event.cancel", { type: "EVENT", id: event.id });
    if (event.status === "CANCELLED")
      fail(409, "CONFLICT", "Event is already cancelled");

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      const changed = await tx.event.updateMany({
        where: { id: event.id, status: event.status },
        data: {
          status: "CANCELLED",
          cancelled_at: now,
          cancelled_reason: reason,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1)
        fail(409, "CONFLICT", "Event status changed, reload and retry");
      if (event.status === "PUBLISHED") {
        const saved = await tx.event.findUniqueOrThrow({ where: { id: event.id } });
        await tx.outboxEvent.create({
          data: envelope("EventCancelled", saved, now, {
            ...payloadOf(saved),
            cancelled_reason: reason,
          }),
        });
      }
    });
    return { status: "CANCELLED" };
  }

  // Optimistic concurrency: the caller sends the version it read (If-Match).
  // Rules (architecture decision 6): CANCELLED is read-only; after PUBLISHED
  // only title/description/venue change. Changing time after publish needs
  // sold + reserved from Registration, which does not exist yet, so it is
  // refused with TIME_LOCKED (fail closed). A request that changes nothing
  // returns the current version without a new version or message.
  async update(
    userId: string,
    eventId: string,
    expectedVersion: number,
    dto: UpdateEventDto,
  ) {
    if (!Object.values(dto).some((v) => v !== undefined))
      fail(400, "VALIDATION_FAILED", "At least one field is required");
    const event = await this.load(eventId);
    await this.authz.require(userId, "event.update", { type: "EVENT", id: event.id });
    if (Number(event.version) !== expectedVersion)
      fail(409, "CONFLICT", "Version mismatch, reload and retry");
    if (event.status === "CANCELLED")
      fail(409, "CONFLICT", "A cancelled event cannot be edited");

    const startsAt = dto.starts_at ? new Date(dto.starts_at) : event.starts_at;
    const endsAt = dto.ends_at ? new Date(dto.ends_at) : event.ends_at;
    const data: Prisma.EventUpdateManyMutationInput = {};
    if (dto.title !== undefined && dto.title !== event.title) data.title = dto.title;
    if (dto.slug !== undefined && dto.slug !== event.slug) data.slug = dto.slug;
    if (dto.description !== undefined && dto.description !== event.description)
      data.description = dto.description;
    if (startsAt.getTime() !== event.starts_at.getTime()) data.starts_at = startsAt;
    if (endsAt.getTime() !== event.ends_at.getTime()) data.ends_at = endsAt;
    if (dto.venue !== undefined) {
      const venue = { ...dto.venue };
      if (canonical(venue) !== canonical(event.venue)) data.venue = venue;
    }
    const current = { event_id: event.id, version: Number(event.version) };
    if (!Object.keys(data).length) return current;

    if (event.status === "PUBLISHED") {
      if (data.slug !== undefined)
        fail(409, "CONFLICT", "Slug cannot change after publish");
      if (data.starts_at !== undefined || data.ends_at !== undefined)
        fail(409, "TIME_LOCKED", "Time cannot change after publish");
    }
    if (endsAt <= startsAt)
      fail(400, "VALIDATION_FAILED", "ends_at must be after starts_at");
    if (data.ends_at !== undefined && endsAt.getTime() > Date.now() + TWO_YEARS_MS)
      fail(400, "VALIDATION_FAILED", "Event must end within two years");

    const now = new Date();
    try {
      await this.db.$transaction(async (tx) => {
        const changed = await tx.event.updateMany({
          where: { id: event.id, version: event.version },
          data: { ...data, version: { increment: 1 } },
        });
        if (changed.count !== 1)
          fail(409, "CONFLICT", "Version mismatch, reload and retry");
        if (event.status === "PUBLISHED") {
          const saved = await tx.event.findUniqueOrThrow({ where: { id: event.id } });
          await tx.outboxEvent.create({
            data: envelope("EventUpdated", saved, now, {
              event_id: saved.id,
              slug: saved.slug,
              title: saved.title,
              status: saved.status,
              starts_at: saved.starts_at.toISOString(),
              ends_at: saved.ends_at.toISOString(),
            }),
          });
        }
      });
    } catch (error) {
      if ((error as { code?: string }).code === "P2002")
        fail(409, "SLUG_TAKEN", "Slug already used in this organization");
      throw error;
    }
    return { event_id: event.id, version: current.version + 1 };
  }

  // Home page search: PUBLISHED only, soonest first. Event does not own
  // organization slugs, so items carry organization_id (see OpenAPI notes).
  async publicList(q: PublicListQuery) {
    const where: Prisma.EventWhereInput = {
      status: "PUBLISHED",
      ...(q.from ? { starts_at: { gte: q.from } } : {}),
      ...(q.q
        ? {
            OR: [
              { title: { contains: likeLiteral(q.q), mode: "insensitive" } },
              { slug: { contains: likeLiteral(q.q.toLowerCase()) } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.db.$transaction([
      this.db.event.findMany({
        where,
        orderBy: [{ starts_at: "asc" }, { id: "asc" }],
        take: q.limit,
        skip: q.offset,
        select: { id: true, slug: true, title: true, starts_at: true, organization_id: true },
      }),
      this.db.event.count({ where }),
    ]);
    return {
      items: rows.map((e) => ({ ...e, starts_at: e.starts_at.toISOString() })),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  // Public detail. Visible once published: PUBLISHED, or CANCELLED after
  // having been published (the page shows the cancellation). DRAFT and
  // never-published events answer 404. Slugs are unique per organization
  // only; if several organizations share one, PUBLISHED wins, then the
  // earliest published_at (deterministic, flagged as an open question).
  async publicGet(rawSlug: string) {
    const slug = rawSlug.toLowerCase();
    if (!SLUG.test(slug)) fail(404, "NOT_FOUND", "Event not found");
    const e = await this.db.event.findFirst({
      where: {
        slug,
        OR: [{ status: "PUBLISHED" }, { status: "CANCELLED", published_at: { not: null } }],
      },
      orderBy: [{ status: "desc" }, { published_at: "asc" }, { id: "asc" }],
    });
    if (!e) fail(404, "NOT_FOUND", "Event not found");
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

  private async load(eventId: string) {
    const event = await this.db.event.findUnique({ where: { id: eventId } });
    if (!event) fail(404, "NOT_FOUND", "Event not found");
    return event;
  }
}

// Payload fields required by shared/contracts/events/README.md.
function payloadOf(e: Event) {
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

// Common envelope; event_id doubles as the broker message_id for dedupe.
function envelope(
  type: "EventPublished" | "EventUpdated" | "EventCancelled",
  e: Event,
  occurredAt: Date,
  payload: Record<string, string>,
) {
  return {
    event_id: randomUUID(),
    event_type: type,
    version: 1,
    occurred_at: occurredAt,
    aggregate_type: "event",
    aggregate_id: e.id,
    producer: "event-service",
    payload,
  };
}

// Order-insensitive JSON for comparing venue objects.
function canonical(value: unknown): string {
  const v = (value ?? {}) as Record<string, unknown>;
  return JSON.stringify(Object.keys(v).sort().map((k) => [k, v[k]]));
}

// Prisma's `contains` becomes LIKE '%value%' without escaping wildcards, so a
// search for "%" or "_" would match everything. Escape them (and backslash).
function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => "\\" + ch);
}
