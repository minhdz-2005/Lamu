import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { fail } from "@lamu/runtime";
import { DATABASE, type Database } from "../../database";
import type { Event } from "../../generated/client";
import { AuthorizationService } from "./authorization.service";
import { type CreateEventDto, TIMEZONE } from "./dto/create-event.dto";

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
    const event = await this.db.event.findUnique({ where: { id: eventId } });
    if (!event) fail(404, "NOT_FOUND", "Event not found");
    // Check after loading: the permission is scoped to this event (and its org).
    await this.authz.require(userId, "event.read", { type: "EVENT", id: event.id });
    return toView(event);
  }
}
