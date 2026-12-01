import { Controller, Get, Param } from "@nestjs/common";
import { fail, UUID } from "@lamu/runtime";
import { EventsService } from "../application/events.service";

// Internal API for other services on the backend network only; the Gateway
// has no route to it. D09 provider (event-context.draft.openapi.json 0.1.0):
// Identity's EventContextResolver asks which organization owns an event
// (DRAFT included) before it grants or checks EVENT-scoped roles.
// It answers facts from event_db and does not authorize the end user.
@Controller("internal/events")
export class InternalEventsController {
  constructor(private readonly events: EventsService) {}

  @Get(":eventId/authorization-context")
  context(@Param("eventId") eventId: string) {
    // The draft asks for 400 here, unlike the public 404-for-malformed rule:
    // the caller is a service and a malformed id is its bug, not a probe.
    if (!UUID.test(eventId)) fail(400, "VALIDATION_FAILED", "Invalid event id");
    return this.events.authorizationContext(eventId.toLowerCase());
  }
}
