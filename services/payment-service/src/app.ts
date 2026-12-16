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
import {
  MANUAL_REFUNDS,
  OPS_REFUNDS,
  RefundController,
} from "./api/refund.controller";
import type {
  ManualRefundDependencies,
  OpsRefundDependencies,
  RefundAuthorizer,
} from "./application/ops-refund";
import type {
  ManualRefundRepository,
  RefundRepository,
} from "./application/refund-payment";
import { IdentityRefundAuthorizer } from "./infrastructure/identity.client";
import { PostgresRefundRepository } from "./infrastructure/refund.repository";
import type { SettlementRepository } from "./application/settle-payment";
import { createReadiness, type Readiness } from "./infrastructure/readiness";
import { createPaymentDatabase } from "./infrastructure/database";
import { PostgresPaymentLookup } from "./infrastructure/payment.repository";
import { PostgresSettlementRepository } from "./infrastructure/settlement.repository";
import {
  CheckoutController,
  SEPAY_CHECKOUTS,
  SEPAY_SETTINGS,
} from "./api/checkout.controller";
import { PostgresSepayRepository } from "./infrastructure/sepay.repository";
import { SepayHttpClient } from "./infrastructure/sepay.client";
import {
  CancelPaymentController,
  SEPAY_CANCELLATIONS,
} from "./api/cancel.controller";
import type { SepayCancellationGateway } from "./application/cancel-sepay-payment";

export async function createPaymentApp(
  config: PaymentConfig,
  dependencies: Readiness = createReadiness(config),
  settlements?: SettlementRepository,
  lookups?: PaymentLookupRepository,
  refunds: {
    readonly authorizer?: RefundAuthorizer;
    readonly repository?: RefundRepository;
    readonly manual?: ManualRefundRepository;
  } = {},
  cancellationGateway?: SepayCancellationGateway,
) {
  // The app owns the database client only when it created it.
  const database =
    settlements &&
    lookups &&
    refunds.repository &&
    refunds.manual &&
    !config.sepay
      ? undefined
      : createPaymentDatabase(config.databaseUrl);
  const repository = settlements ?? new PostgresSettlementRepository(database!);
  const reader = lookups ?? new PostgresPaymentLookup(database!);
  const opsRefunds: OpsRefundDependencies = {
    lookups: reader,
    authorizer:
      refunds.authorizer ??
      new IdentityRefundAuthorizer(
        config.identityUrl,
        config.identityTimeoutMs,
      ),
    refunds: refunds.repository ?? new PostgresRefundRepository(database!),
  };
  const manualRefunds: ManualRefundDependencies = {
    authorizer: opsRefunds.authorizer,
    manual: refunds.manual ?? new PostgresRefundRepository(database!),
  };
  class DatabaseLifecycle implements OnApplicationShutdown {
    async onApplicationShutdown() {
      await database?.$disconnect();
    }
  }
  // PAY-23 (ADR-0012 DEC-33): SePay mode settles only from SePay, so the mock
  // simulate endpoint does not exist there, and checkout exists only there.
  const sepay = config.sepay;
  @Module({
    controllers: [
      HealthController,
      ...(sepay
        ? [CheckoutController, CancelPaymentController]
        : [SimulateController]),
      PaymentsController,
      RefundController,
    ],
    providers: [
      ...(sepay
        ? [
            {
              provide: SEPAY_CHECKOUTS,
              useValue: new PostgresSepayRepository(database!),
            },
            { provide: SEPAY_SETTINGS, useValue: sepay },
            {
              provide: SEPAY_CANCELLATIONS,
              useValue: {
                store: new PostgresSepayRepository(database!),
                gateway: cancellationGateway ?? new SepayHttpClient(sepay),
              },
            },
          ]
        : []),
      { provide: PAYMENT_READINESS, useValue: dependencies },
      { provide: PAYMENT_SETTLEMENTS, useValue: repository },
      { provide: PAYMENT_LOOKUPS, useValue: reader },
      { provide: OPS_REFUNDS, useValue: opsRefunds },
      { provide: MANUAL_REFUNDS, useValue: manualRefunds },
      { provide: SIMULATE_SECRET, useValue: config.simulateHmacSecret },
      DatabaseLifecycle,
    ],
  })
  class PaymentModule {}
  const app = await NestFactory.create(PaymentModule, { logger: false });
  setupHttp(app, config);
  return app;
}
