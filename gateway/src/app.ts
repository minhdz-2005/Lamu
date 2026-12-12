import "reflect-metadata";
import { Controller, Get, Inject, Module } from "@nestjs/common";
import { PAYMENT_URL, PaymentsController } from "./routes/payments.controller";
import { NestFactory } from "@nestjs/core";
import { type Config, setupHttp, fail } from "@lamu/runtime";
import { AuthController } from "./routes/auth.controller";
import { ProxyService, GATEWAY_CONFIG } from "./routes/proxy.service";
import { UsersController } from "./routes/users.controller";
import { MediaController } from "./routes/media.controller";
import { InvitationsController } from "./routes/invitations.controller";
import {
  OrganizationsController,
  PublicOrganizationsController,
} from "./routes/organizations.controller";
import { JwtGuard } from "./auth/jwt.guard";
import {
  EVENT_URL,
  EventsController,
  PublicEventsController,
} from "./routes/events.controller";
import {
  PublicTicketCatalogController,
  RegistrationsController,
} from "./routes/registrations.controller";
import {
  EventDetailsController,
  REGISTRATION_URL,
} from "./composition/event-details.controller";
import {
  NOTIFICATION_URL,
  UserNotificationsController,
} from "./routes/notifications.controller";
import { SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
@Controller()
class HealthController {
  constructor(@Inject(GATEWAY_CONFIG) private readonly config: Config) {}
  @Get("healthz") health() {
    return { status: "OK" };
  }
  @Get("readyz") async ready() {
    try {
      const res = await fetch(
        this.config.identityUrl.replace(/\/$/, "") + "/readyz",
        { signal: AbortSignal.timeout(this.config.timeoutMs) },
      );
      if (res.ok) return { status: "OK" };
    } catch {}
    fail(503, "SERVICE_UNAVAILABLE", "Identity not ready");
  }
}
export async function createGatewayApp(
  config: Config,
  eventUrl?: string,
  registrationUrl?: string,
  notificationUrl?: string,
  paymentUrl?: string,
) {
  @Module({
    controllers: [
      HealthController,
      AuthController,
      UsersController,
      MediaController,
      InvitationsController,
      OrganizationsController,
      PublicOrganizationsController,
      EventsController,
      EventDetailsController,
      PublicEventsController,
      RegistrationsController,
      PublicTicketCatalogController,
      UserNotificationsController,
      PaymentsController,
    ],
    providers: [
      ProxyService,
      JwtGuard,
      { provide: GATEWAY_CONFIG, useValue: config },
      { provide: EVENT_URL, useValue: eventUrl },
      { provide: REGISTRATION_URL, useValue: registrationUrl },
      { provide: NOTIFICATION_URL, useValue: notificationUrl },
      { provide: PAYMENT_URL, useValue: paymentUrl },
    ],
  })
  class GatewayModule {}
  const app = await NestFactory.create(GatewayModule, { logger: false });
  app
    .getHttpAdapter()
    .getInstance()
    .set(
      "trust proxy",
      config.trustedProxies?.length ? config.trustedProxies : false,
    );
  setupHttp(app, config);
  const document = JSON.parse(
    readFileSync(
      resolve(__dirname, "../../shared/contracts/http/gateway.openapi.json"),
      "utf8",
    ),
  ) as OpenAPIObject;
  SwaggerModule.setup("docs", app, document, {
    swaggerOptions: { persistAuthorization: false },
  });
  return app;
}
