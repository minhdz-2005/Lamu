import {
  Controller,
  Delete,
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
import { REGISTRATION_URL } from "../composition/event-details.controller";

// Proxies the Registration & Ticketing API (catalog §5) to
// registration-service. Identity headers are set from verified JWT claims
// only; X-User-Email is required by reservation POST (BR-RSV-06).
// POST /events/{eventId}/reservations additionally demands Idempotency-Key,
// enforced and forwarded by ProxyService.
@Controller("api")
@UseGuards(JwtGuard)
export class RegistrationsController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject(REGISTRATION_URL)
    private readonly registrationUrl: string | undefined,
  ) {}

  @Post("events/:eventId/reservations") create(
    @Param("eventId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward(
      "/events/" + encodeURIComponent(id) + "/reservations",
      req,
      res,
    );
  }
  @Get("reservations/:reservationId") get(
    @Param("reservationId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward("/reservations/" + encodeURIComponent(id), req, res);
  }
  @Delete("reservations/:reservationId") release(
    @Param("reservationId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward("/reservations/" + encodeURIComponent(id), req, res);
  }
  @Get("users/me/tickets") myTickets(
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward("/users/me/tickets" + queryOf(req), req, res);
  }
  @Get("events/:eventId/tickets") board(
    @Param("eventId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward(
      "/events/" + encodeURIComponent(id) + "/tickets" + queryOf(req),
      req,
      res,
    );
  }
  @Post("tickets/check-in") checkIn(
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward("/tickets/check-in", req, res);
  }
  @Post("events/:eventId/ticket-types") createType(
    @Param("eventId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward(
      "/events/" + encodeURIComponent(id) + "/ticket-types",
      req,
      res,
    );
  }
  @Patch("ticket-types/:ticketTypeId") patchType(
    @Param("ticketTypeId") id: string,
    @Req() req: VerifiedRequest,
    @Res() res: Response,
  ) {
    return this.forward("/ticket-types/" + encodeURIComponent(id), req, res);
  }

  private forward(path: string, req: VerifiedRequest, res: Response) {
    if (!this.registrationUrl)
      fail(503, "SERVICE_UNAVAILABLE", "Registration service not configured");
    return this.proxy.forward(path, req, res, req.identity, {
      url: this.registrationUrl,
      name: "Registration",
    });
  }
}

// Public ticket catalog reads (catalog §5: công khai khi event PUBLISHED).
// No JWT, no identity headers, mirroring PublicEventsController.
@Controller("api/events/:eventId")
export class PublicTicketCatalogController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject(REGISTRATION_URL)
    private readonly registrationUrl: string | undefined,
  ) {}

  @Get("ticket-types") list(
    @Param("eventId") id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.forward(
      "/events/" + encodeURIComponent(id) + "/ticket-types",
      req,
      res,
    );
  }
  @Get("availability") availability(
    @Param("eventId") id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.forward(
      "/events/" + encodeURIComponent(id) + "/availability",
      req,
      res,
    );
  }

  private forward(path: string, req: Request, res: Response) {
    if (!this.registrationUrl)
      fail(503, "SERVICE_UNAVAILABLE", "Registration service not configured");
    return this.proxy.forward(path, req, res, undefined, {
      url: this.registrationUrl,
      name: "Registration",
    });
  }
}

function queryOf(req: Request) {
  return req.originalUrl.includes("?")
    ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
    : "";
}
