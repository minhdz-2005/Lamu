import {
  Controller,
  Get,
  Inject,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { fail } from "@lamu/runtime";
import type { Readiness } from "../infrastructure/readiness";
export const PAYMENT_READINESS = Symbol("PAYMENT_READINESS");

@Controller()
export class HealthController implements OnApplicationShutdown {
  constructor(
    @Inject(PAYMENT_READINESS) private readonly dependencies: Readiness,
  ) {}
  @Get("healthz") health() {
    return { status: "OK" };
  }
  @Get("readyz") async ready() {
    try {
      if (await this.dependencies.check()) return { status: "OK" };
    } catch {
      fail(503, "SERVICE_UNAVAILABLE", "Payment dependencies unavailable");
    }
    fail(503, "SERVICE_UNAVAILABLE", "Payment dependencies unavailable");
  }
  async onApplicationShutdown() {
    await this.dependencies.close();
  }
}
