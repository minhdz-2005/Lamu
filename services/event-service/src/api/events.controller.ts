import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { fail, UUID } from "@lamu/runtime";
import { SLUG } from "../domain/event";
import { EventsService } from "../application/events.service";
import { CancelEventDto } from "./dto/cancel-event.dto";
import { CreateEventDto } from "./dto/create-event.dto";
import { UpdateEventDto } from "./dto/update-event.dto";
import { idempotencyKey, ifMatchVersion } from "./headers";
import { type EventRequest, IdentityGuard } from "./identity.guard";
import { eventDetail, organizerItem, page, publicDetail, publicItem } from "./presenters";
import { parseListQuery, parsePublicQuery } from "./queries";

// API layer: HTTP in, HTTP out. Input is validated here (DTOs, headers,
// queries); business decisions live in the application and domain layers.

@Controller("events")
@UseGuards(IdentityGuard)
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post()
  @HttpCode(201)
  create(@Req() req: EventRequest, @Body() dto: CreateEventDto) {
    return this.events.create(
      req.identity.userId,
      { ...dto, starts_at: new Date(dto.starts_at), ends_at: new Date(dto.ends_at) },
      idempotencyKey(req),
    );
  }

  @Get(":eventId")
  async get(@Req() req: EventRequest, @Param("eventId") eventId: string) {
    return eventDetail(await this.events.get(req.identity.userId, eventIdOf(eventId)));
  }

  @Patch(":eventId")
  update(
    @Req() req: EventRequest,
    @Param("eventId") eventId: string,
    @Body() dto: UpdateEventDto,
  ) {
    const version = ifMatchVersion(req);
    return this.events.update(req.identity.userId, eventIdOf(eventId), version, {
      ...dto,
      starts_at: dto.starts_at ? new Date(dto.starts_at) : undefined,
      ends_at: dto.ends_at ? new Date(dto.ends_at) : undefined,
    });
  }

  @Post(":eventId/publish")
  @HttpCode(200)
  publish(@Req() req: EventRequest, @Param("eventId") eventId: string) {
    const id = eventIdOf(eventId);
    return this.events.publish(req.identity.userId, id, idempotencyKey(req));
  }

  @Post(":eventId/cancel")
  @HttpCode(200)
  cancel(
    @Req() req: EventRequest,
    @Param("eventId") eventId: string,
    @Body() dto: CancelEventDto,
  ) {
    const id = eventIdOf(eventId);
    return this.events.cancel(req.identity.userId, id, dto.reason, idempotencyKey(req));
  }
}

@Controller("organizations")
@UseGuards(IdentityGuard)
export class OrganizationEventsController {
  constructor(private readonly events: EventsService) {}

  @Get(":orgId/events")
  async list(
    @Req() req: EventRequest,
    @Param("orgId") orgId: string,
    @Query() query: Record<string, unknown>,
  ) {
    if (!UUID.test(orgId)) fail(404, "NOT_FOUND", "Organization not found");
    const result = await this.events.list(
      req.identity.userId,
      orgId.toLowerCase(),
      parseListQuery(query),
    );
    return page(result, organizerItem);
  }
}

// Anonymous read API for the discovery and detail pages. No identity guard:
// the Gateway exposes these without a JWT.
@Controller("public/events")
export class PublicEventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  async list(@Query() query: Record<string, unknown>) {
    return page(await this.events.publicList(parsePublicQuery(query)), publicItem);
  }

  @Get(":slug")
  async get(@Param("slug") raw: string) {
    const slug = raw.toLowerCase();
    if (!SLUG.test(slug)) fail(404, "NOT_FOUND", "Event not found");
    return publicDetail(await this.events.publicGet(slug));
  }
}

// A malformed id cannot exist; answer like any unknown event.
function eventIdOf(raw: string) {
  if (!UUID.test(raw)) fail(404, "NOT_FOUND", "Event not found");
  return raw.toLowerCase();
}
