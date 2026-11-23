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
import { fail, headerValues, UUID } from "@lamu/runtime";
import { type EventRequest, IdentityGuard } from "../../common/identity.guard";
import { CancelEventDto } from "./dto/cancel-event.dto";
import { CreateEventDto } from "./dto/create-event.dto";
import { UpdateEventDto } from "./dto/update-event.dto";
import { EventsService } from "./events.service";
import { parseListQuery, parsePublicQuery } from "./list-query";

@Controller("events")
@UseGuards(IdentityGuard)
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post()
  @HttpCode(201)
  create(@Req() req: EventRequest, @Body() dto: CreateEventDto) {
    return this.events.create(req.identity.userId, dto);
  }

  @Get(":eventId")
  get(@Req() req: EventRequest, @Param("eventId") eventId: string) {
    return this.events.get(req.identity.userId, eventIdOf(eventId));
  }

  // If-Match carries the version from GET /events/{eventId}: 3 or "3".
  @Patch(":eventId")
  update(
    @Req() req: EventRequest,
    @Param("eventId") eventId: string,
    @Body() dto: UpdateEventDto,
  ) {
    const values = headerValues(req, "if-match");
    if (!values.length) fail(400, "VALIDATION_FAILED", "If-Match version required");
    const match = values.length === 1 && /^"?([1-9]\d{0,14})"?$/.exec(values[0].trim());
    if (!match) fail(400, "VALIDATION_FAILED", "Invalid If-Match version");
    return this.events.update(req.identity.userId, eventIdOf(eventId), Number(match[1]), dto);
  }

  @Post(":eventId/publish")
  @HttpCode(200)
  publish(@Req() req: EventRequest, @Param("eventId") eventId: string) {
    return this.events.publish(req.identity.userId, eventIdOf(eventId));
  }

  @Post(":eventId/cancel")
  @HttpCode(200)
  cancel(
    @Req() req: EventRequest,
    @Param("eventId") eventId: string,
    @Body() dto: CancelEventDto,
  ) {
    return this.events.cancel(req.identity.userId, eventIdOf(eventId), dto.reason);
  }
}

@Controller("organizations")
@UseGuards(IdentityGuard)
export class OrganizationEventsController {
  constructor(private readonly events: EventsService) {}

  @Get(":orgId/events")
  list(
    @Req() req: EventRequest,
    @Param("orgId") orgId: string,
    @Query() query: Record<string, unknown>,
  ) {
    if (!UUID.test(orgId)) fail(404, "NOT_FOUND", "Organization not found");
    return this.events.list(req.identity.userId, orgId.toLowerCase(), parseListQuery(query));
  }
}

// Anonymous read API for the discovery and detail pages. No identity guard:
// the Gateway exposes these without a JWT.
@Controller("public/events")
export class PublicEventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  list(@Query() query: Record<string, unknown>) {
    return this.events.publicList(parsePublicQuery(query));
  }

  @Get(":slug")
  get(@Param("slug") slug: string) {
    return this.events.publicGet(slug);
  }
}

// A malformed id cannot exist; answer like any unknown event.
function eventIdOf(raw: string) {
  if (!UUID.test(raw)) fail(404, "NOT_FOUND", "Event not found");
  return raw.toLowerCase();
}
