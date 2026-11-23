import { type DynamicModule, Module } from "@nestjs/common";
import { AUTHORIZER } from "./application/authorization.port";
import { EventsService } from "./application/events.service";
import {
  EventsController,
  OrganizationEventsController,
  PublicEventsController,
} from "./api/events.controller";
import type { EventConfig } from "./config";
import { DATABASE, type Database } from "./infrastructure/database";
import { LocalAuthorizer } from "./infrastructure/local-authorizer";

// Composition root: the only place that picks concrete adapters for the ports.
// Swapping LocalAuthorizer for an Identity-backed adapter is a change here.
@Module({})
export class EventsModule {
  static register(config: EventConfig, db: Database): DynamicModule {
    return {
      module: EventsModule,
      controllers: [EventsController, OrganizationEventsController, PublicEventsController],
      providers: [
        { provide: DATABASE, useValue: db },
        { provide: AUTHORIZER, useValue: new LocalAuthorizer(config.appEnv) },
        EventsService,
      ],
    };
  }
}
