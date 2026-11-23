import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { fail, UUID } from "@lamu/runtime";
import { type EventRequest, IdentityGuard } from "../../common/identity.guard";
import { CreateEventDto } from "./dto/create-event.dto";
import { EventsService } from "./events.service";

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
    // A malformed id cannot exist; answer like any unknown event.
    if (!UUID.test(eventId)) fail(404, "NOT_FOUND", "Event not found");
    return this.events.get(req.identity.userId, eventId.toLowerCase());
  }
}
