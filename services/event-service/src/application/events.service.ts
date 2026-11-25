import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { fail } from "@lamu/runtime";
import type { Event, Prisma } from "../generated/client";
import {
  assertPublishable,
  assertSchedule,
  cancellation,
  DomainError,
  type EventChanges,
  type EventStatus,
  planUpdate,
  TIMEZONE,
  type Venue,
} from "../domain/event";
import { DATABASE, type Database, type Transaction } from "../infrastructure/database";
import { currentRequestId } from "../infrastructure/request-context";
import { eventCancelled, eventPublished, eventUpdated, type Envelope } from "../messaging/event-messages";
import { AUTHORIZER, type Authorizer, eventResource, orgResource } from "./authorization.port";
import { type IdempotentRequest, runIdempotent } from "./idempotency";

// Application layer: one method per use case. Each method checks permission
// through the Authorizer port, applies domain rules, and commits the state
// change together with its outbox message (and Idempotency-Key, if any) in a
// single local transaction. No transaction spans another service.

export interface CreateEventInput {
  organization_id: string;
  title: string;
  slug: string;
  description: string;
  starts_at: Date;
  ends_at: Date;
  timezone?: string;
  venue: Venue;
}

export interface OrganizerQuery {
  status?: EventStatus;
  from?: Date;
  to?: Date;
  limit: number;
  offset: number;
}

export interface PublicQuery {
  q?: string;
  from?: Date;
  limit: number;
  offset: number;
}

export type IdempotencyKey = Pick<IdempotentRequest, "key">;

@Injectable()
export class EventsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AUTHORIZER) private readonly authz: Authorizer,
  ) {}

  async create(userId: string, input: CreateEventInput, idem: IdempotencyKey) {
    await this.authz.require(userId, "event.create", orgResource(input.organization_id));
    domain(() => assertSchedule(input.starts_at, input.ends_at, new Date()));
    return runIdempotent(
      this.db,
      { userId, key: idem.key, operation: "POST /events", body: input },
      async (tx) => {
        // BR-EVT-06: a DRAFT is not announced, so no outbox row here.
        const created = await uniqueSlug(() =>
          tx.event.create({
            data: {
              id: randomUUID(),
              organization_id: input.organization_id,
              created_by: userId,
              title: input.title,
              slug: input.slug,
              description: input.description,
              starts_at: input.starts_at,
              ends_at: input.ends_at,
              timezone: input.timezone ?? TIMEZONE,
              venue: { ...input.venue },
            },
          }),
        );
        return { event_id: created.id, version: Number(created.version) };
      },
    );
  }

  async get(userId: string, eventId: string): Promise<Event> {
    const event = await this.load(eventId);
    // Checked after loading: the permission is scoped to this event.
    await this.authz.require(userId, "event.read", eventResource(event));
    return event;
  }

  // Organizer calendar; the window filters starts_at in [from, to).
  async list(userId: string, organizationId: string, q: OrganizerQuery) {
    await this.authz.require(userId, "event.read", orgResource(organizationId));
    const where: Prisma.EventWhereInput = {
      organization_id: organizationId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.from || q.to
        ? { starts_at: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lt: q.to } : {}) } }
        : {}),
    };
    return this.page(where, q);
  }

  // Optimistic concurrency through the version (If-Match); see planUpdate.
  async update(userId: string, eventId: string, expectedVersion: number, input: EventChanges) {
    if (!Object.values(input).some((v) => v !== undefined))
      fail(400, "VALIDATION_FAILED", "At least one field is required");
    const event = await this.load(eventId);
    await this.authz.require(userId, "event.update", eventResource(event));
    if (Number(event.version) !== expectedVersion)
      fail(409, "CONFLICT", "Version mismatch, reload and retry");
    const plan = domain(() => planUpdate(event, input, new Date()));
    const current = { event_id: event.id, version: Number(event.version) };
    if (!Object.keys(plan.changes).length) return current;

    const now = new Date();
    const { venue, ...fields } = plan.changes;
    await uniqueSlug(() =>
      this.db.$transaction(async (tx) => {
        const saved = await transition(tx, { id: event.id, version: event.version }, {
          ...fields,
          ...(venue ? { venue: { ...venue } as Prisma.InputJsonObject } : {}),
          version: { increment: 1 },
        });
        if (plan.announce) await outbox(tx, eventUpdated(saved, now));
      }),
    );
    return { event_id: event.id, version: current.version + 1 };
  }

  async publish(userId: string, eventId: string, idem: IdempotencyKey) {
    const event = await this.load(eventId);
    await this.authz.require(userId, "event.publish", eventResource(event));
    return runIdempotent(
      this.db,
      { userId, key: idem.key, operation: `POST /events/${event.id}/publish`, body: {} },
      async (tx) => {
        const fresh = await tx.event.findUniqueOrThrow({ where: { id: event.id } });
        domain(() => assertPublishable(fresh.status));
        const now = new Date();
        const saved = await transition(tx, { id: event.id, status: "DRAFT" }, {
          status: "PUBLISHED",
          published_at: now,
          version: { increment: 1 },
        });
        await outbox(tx, eventPublished(saved, now));
        return { status: "PUBLISHED" as const };
      },
    );
  }

  async cancel(userId: string, eventId: string, reason: string, idem: IdempotencyKey) {
    const event = await this.load(eventId);
    await this.authz.require(userId, "event.cancel", eventResource(event));
    return runIdempotent(
      this.db,
      { userId, key: idem.key, operation: `POST /events/${event.id}/cancel`, body: { reason } },
      async (tx) => {
        const fresh = await tx.event.findUniqueOrThrow({ where: { id: event.id } });
        const { announce } = domain(() => cancellation(fresh.status));
        const now = new Date();
        const saved = await transition(tx, { id: event.id, status: fresh.status }, {
          status: "CANCELLED",
          cancelled_at: now,
          cancelled_reason: reason,
          version: { increment: 1 },
        });
        if (announce) await outbox(tx, eventCancelled(saved, now));
        return { status: "CANCELLED" as const };
      },
    );
  }

  // Home page search: PUBLISHED only, soonest first.
  async publicList(q: PublicQuery) {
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
    return this.page(where, q);
  }

  // Visible once published. Slugs are unique per organization only: when
  // several match, PUBLISHED wins, then the earliest published_at.
  async publicGet(slug: string): Promise<Event> {
    const event = await this.db.event.findFirst({
      where: {
        slug,
        OR: [{ status: "PUBLISHED" }, { status: "CANCELLED", published_at: { not: null } }],
      },
      orderBy: [{ status: "desc" }, { published_at: "asc" }, { id: "asc" }],
    });
    if (!event) fail(404, "NOT_FOUND", "Event not found");
    return event;
  }

  // D09: who owns this event, any status. Facts only, no end-user check.
  async authorizationContext(eventId: string) {
    const event = await this.db.event.findUnique({
      where: { id: eventId },
      select: { id: true, organization_id: true },
    });
    if (!event) fail(404, "NOT_FOUND", "Event not found");
    return { event_id: event.id, organization_id: event.organization_id };
  }

  private async page(where: Prisma.EventWhereInput, q: { limit: number; offset: number }) {
    const [rows, total] = await this.db.$transaction([
      this.db.event.findMany({
        where,
        orderBy: [{ starts_at: "asc" }, { id: "asc" }],
        take: q.limit,
        skip: q.offset,
      }),
      this.db.event.count({ where }),
    ]);
    return { rows, total, limit: q.limit, offset: q.offset };
  }

  private async load(eventId: string): Promise<Event> {
    const event = await this.db.event.findUnique({ where: { id: eventId } });
    if (!event) fail(404, "NOT_FOUND", "Event not found");
    return event;
  }
}

// Conditional update: the WHERE carries the state the decision was made on
// (status or version), so a concurrent change makes it match zero rows.
async function transition(
  tx: Transaction,
  where: Prisma.EventWhereInput & { id: string },
  data: Prisma.EventUpdateManyMutationInput,
): Promise<Event> {
  const changed = await tx.event.updateMany({ where, data });
  if (changed.count !== 1) fail(409, "CONFLICT", "Event changed concurrently, reload and retry");
  return tx.event.findUniqueOrThrow({ where: { id: where.id } });
}

// correlation_id = X-Request-Id of the request that caused the change
// (messaging.md §5); the worker copies it to the AMQP correlation_id.
async function outbox(tx: Transaction, message: Envelope) {
  await tx.outboxEvent.create({
    data: {
      ...message,
      payload: message.payload as object,
      correlation_id: currentRequestId() ?? null,
    },
  });
}

// Domain rules speak DomainError; HTTP is decided here, at the boundary.
function domain<T>(rule: () => T): T {
  try {
    return rule();
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    if (error.kind === "INVALID") fail(400, "VALIDATION_FAILED", error.message);
    if (error.kind === "TIME_LOCKED") fail(409, "TIME_LOCKED", error.message);
    fail(409, "CONFLICT", error.message);
  }
}

async function uniqueSlug<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if ((error as { code?: string }).code === "P2002")
      fail(409, "SLUG_TAKEN", "Slug already used in this organization");
    throw error;
  }
}

// Prisma's `contains` becomes LIKE '%value%' without escaping wildcards, so a
// search for "%" or "_" would match everything. Escape them (and backslash).
function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => "\\" + ch);
}
