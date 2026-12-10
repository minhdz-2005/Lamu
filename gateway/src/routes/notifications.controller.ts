import {
  Controller,
  Get,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { fail } from "@lamu/runtime";
import { JwtGuard, type VerifiedRequest } from "../auth/jwt.guard";
import { ProxyService } from "./proxy.service";
import { loadUpstreamUrl } from "./events.controller";

export const NOTIFICATION_URL = Symbol("NOTIFICATION_URL");

export function loadNotificationUrl(
  env: NodeJS.ProcessEnv,
): string | undefined {
  return loadUpstreamUrl(env, "NOTIFICATION_URL");
}

// Hộp thư "Thông báo của tôi" (docs/ui/10). Notification tự lọc theo
// X-User-Id; header chỉ được set từ sub claim đã verify ở đây, nên client
// không tự khai được chủ nhân. POST /notifications/read đơn điệu (chỉ ghi
// read_at khi còn null) nên không cần Idempotency-Key.
@Controller("api/users/me")
@UseGuards(JwtGuard)
export class UserNotificationsController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject(NOTIFICATION_URL)
    private readonly notificationUrl: string | undefined,
  ) {}

  @Get("notifications")
  list(@Req() req: VerifiedRequest, @Res() res: Response) {
    return this.forward("/users/me/notifications" + queryOf(req), req, res);
  }

  @Post("notifications/read")
  read(@Req() req: VerifiedRequest, @Res() res: Response) {
    return this.forward("/users/me/notifications/read", req, res);
  }

  private forward(path: string, req: VerifiedRequest, res: Response) {
    if (!this.notificationUrl)
      fail(503, "SERVICE_UNAVAILABLE", "Notification service not configured");
    return this.proxy.forward(path, req, res, req.identity, {
      url: this.notificationUrl,
      name: "Notification",
    });
  }
}

function queryOf(req: Request) {
  return req.originalUrl.includes("?")
    ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
    : "";
}
