import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { fail, UUID } from "@lamu/runtime";
import { type EventRequest, IdentityGuard } from "../../common/identity.guard";
import { CancelEventDto } from "./dto/cancel-event.dto";
import { CreateEventDto } from "./dto/create-event.dto";
import { EventsService } from "./events.service";
import { parseListQuery } from "./list-query";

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

// A malformed id cannot exist; answer like any unknown event.
function eventIdOf(raw: string) {
  if (!UUID.test(raw)) fail(404, "NOT_FOUND", "Event not found");
  return raw.toLowerCase();
}
