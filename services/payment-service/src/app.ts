import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { setupHttp } from "@lamu/runtime";
import type { PaymentConfig } from "./config";
import { HealthController, PAYMENT_READINESS } from "./api/health.controller";
import { createReadiness, type Readiness } from "./infrastructure/readiness";

export async function createPaymentApp(
  config: PaymentConfig,
  dependencies: Readiness = createReadiness(config),
) {
  @Module({
    controllers: [HealthController],
    providers: [{ provide: PAYMENT_READINESS, useValue: dependencies }],
  })
  class PaymentModule {}
  const app = await NestFactory.create(PaymentModule, { logger: false });
  setupHttp(app, config);
  return app;
}
