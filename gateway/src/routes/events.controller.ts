import {
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { fail } from "@lamu/runtime";
import { JwtGuard, type VerifiedRequest } from "../auth/jwt.guard";
import { ProxyService } from "./proxy.service";

export const EVENT_URL = Symbol("EVENT_URL");

// EVENT_URL (and REGISTRATION_URL) are optional so the M1 stack still starts
// without those services. Same shape rules as IDENTITY_URL: http(s), no
// credentials, query or hash.
export function loadEventUrl(env: NodeJS.ProcessEnv): string | undefined {
  return loadUpstreamUrl(env, "EVENT_URL");
}

export function loadUpstreamUrl(
  env: NodeJS.ProcessEnv,
  name: "EVENT_URL" | "REGISTRATION_URL" | "NOTIFICATION_URL" | "PAYMENT_URL",
): string | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const u = new URL(raw);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw new Error("Invalid " + name);
  return raw;
}

// Forwards the organizer event API to Event Service. The JWT is verified here
// and X-User-Id is set from its sub claim; client identity headers are dropped.
@Controller("api")
@UseGuards(JwtGuard)
export class EventsController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject(EVENT_URL) private readonly eventUrl: string | undefined,
  ) {}

  @Post("events") create(@Req() req: VerifiedRequest, @Res() res: Response) {
    return this.forward("/events", req, res);
  }
  @Get("events/:eventId") get(
    @Param("eventId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward("/events/" + encodeURIComponent(id), req, res);
  }
  @Patch("events/:eventId") update(
    @Param("eventId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward("/events/" + encodeURIComponent(id), req, res);
  }
  @Post("events/:eventId/publish") publish(
    @Param("eventId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward(
      "/events/" + encodeURIComponent(id) + "/publish",
      req,
      res,
    );
  }
  @Post("events/:eventId/cancel") cancel(
    @Param("eventId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward(
      "/events/" + encodeURIComponent(id) + "/cancel",
      req,
      res,
    );
  }
  @Get("organizations/:orgId/events") list(
    @Param("orgId") org: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward(
      "/organizations/" + encodeURIComponent(org) + "/events" + queryOf(req),
      req,
      res,
    );
  }

  private forward(path: string, req: VerifiedRequest, res: Response) {
    if (!this.eventUrl)
      fail(503, "SERVICE_UNAVAILABLE", "Event service not configured");
    return this.proxy.forward(path, req, res, req.identity, {
      url: this.eventUrl,
      name: "Event",
      forwardHeaders: ["if-match"],
    });
  }
}

// Anonymous discovery API: no JWT, no identity headers forwarded.
@Controller("api/public/events")
export class PublicEventsController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject(EVENT_URL) private readonly eventUrl: string | undefined,
  ) {}

  @Get() list(@Req() req: Request, @Res() res: Response) {
    return this.forward("/public/events" + queryOf(req), req, res);
  }
  @Get(":slug") get(
    @Param("slug") slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.forward("/public/events/" + encodeURIComponent(slug), req, res);
  }

  private forward(path: string, req: Request, res: Response) {
    if (!this.eventUrl)
      fail(503, "SERVICE_UNAVAILABLE", "Event service not configured");
    return this.proxy.forward(path, req, res, undefined, {
      url: this.eventUrl,
      name: "Event",
    });
  }
}

function queryOf(req: Request) {
  return req.originalUrl.includes("?")
    ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
    : "";
}
