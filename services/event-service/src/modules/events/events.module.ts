import { type DynamicModule, Module } from "@nestjs/common";
import type { EventConfig } from "../../config";
import { DATABASE, type Database } from "../../database";
import { AuthorizationService } from "./authorization.service";
import {
  EventsController,
  OrganizationEventsController,
  PublicEventsController,
} from "./events.controller";
import { EventsService } from "./events.service";

@Module({})
export class EventsModule {
  static register(config: EventConfig, db: Database): DynamicModule {
    return {
      module: EventsModule,
      controllers: [EventsController, OrganizationEventsController, PublicEventsController],
      providers: [
        { provide: DATABASE, useValue: db },
        { provide: AuthorizationService, useFactory: () => new AuthorizationService(config) },
        EventsService,
      ],
    };
  }
}
