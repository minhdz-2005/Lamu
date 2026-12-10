import "reflect-metadata";
import { Module, type OnApplicationShutdown } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { setupHttp } from "@lamu/runtime";
import type { PaymentConfig } from "./config";
import { HealthController, PAYMENT_READINESS } from "./api/health.controller";
import { PAYMENT_LOOKUPS, PaymentsController } from "./api/payments.controller";
import {
  PAYMENT_SETTLEMENTS,
  SIMULATE_SECRET,
  SimulateController,
} from "./api/simulate.controller";
import type { PaymentLookupRepository } from "./application/lookup-payment";
import type { SettlementRepository } from "./application/settle-payment";
import { createReadiness, type Readiness } from "./infrastructure/readiness";
import { createPaymentDatabase } from "./infrastructure/database";
import { PostgresPaymentLookup } from "./infrastructure/payment.repository";
import { PostgresSettlementRepository } from "./infrastructure/settlement.repository";

export async function createPaymentApp(
  config: PaymentConfig,
  dependencies: Readiness = createReadiness(config),
  settlements?: SettlementRepository,
  lookups?: PaymentLookupRepository,
) {
  // The app owns the database client only when it created it.
  const database =
    settlements && lookups
      ? undefined
      : createPaymentDatabase(config.databaseUrl);
  const repository = settlements ?? new PostgresSettlementRepository(database!);
  const reader = lookups ?? new PostgresPaymentLookup(database!);
  class DatabaseLifecycle implements OnApplicationShutdown {
    async onApplicationShutdown() {
      await database?.$disconnect();
    }
  }
  @Module({
    controllers: [HealthController, SimulateController, PaymentsController],
    providers: [
      { provide: PAYMENT_READINESS, useValue: dependencies },
      { provide: PAYMENT_SETTLEMENTS, useValue: repository },
      { provide: PAYMENT_LOOKUPS, useValue: reader },
      { provide: SIMULATE_SECRET, useValue: config.simulateHmacSecret },
      DatabaseLifecycle,
    ],
  })
  class PaymentModule {}
  const app = await NestFactory.create(PaymentModule, { logger: false });
  setupHttp(app, config);
  return app;
}
