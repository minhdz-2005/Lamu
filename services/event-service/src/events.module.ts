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
import { IdentityAuthorizer } from "./infrastructure/identity-authorizer";
import { LocalAuthorizer } from "./infrastructure/local-authorizer";
import { InternalEventsController } from "./api/internal.controller";

// Composition root: the only place that picks concrete adapters for the ports.
export function authorizerFor(config: EventConfig) {
  return config.authorizer === "identity"
    ? new IdentityAuthorizer(config.identityUrl, config.timeoutMs)
    : new LocalAuthorizer(config.appEnv);
}
@Module({})
export class EventsModule {
  static register(config: EventConfig, db: Database): DynamicModule {
    return {
      module: EventsModule,
      controllers: [
        EventsController,
        OrganizationEventsController,
        PublicEventsController,
        InternalEventsController,
      ],
      providers: [
        { provide: DATABASE, useValue: db },
        { provide: AUTHORIZER, useValue: authorizerFor(config) },
        EventsService,
      ],
    };
  }
}
