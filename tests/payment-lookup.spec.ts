import "reflect-metadata";
import { randomBytes } from "node:crypto";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { createPaymentApp } from "../services/payment-service/src/app";
import { paymentConfig } from "../services/payment-service/src/config";
import type {
  PaymentLookupRepository,
  PaymentRecord,
} from "../services/payment-service/src/application/lookup-payment";
import type { SettlementRepository } from "../services/payment-service/src/application/settle-payment";

// PAY-12 controller boundary with an in-memory repository: id normalisation,
// mapping to the two canonical DTOs, and sanitised failures.
const PAYMENT = "a0000000-0000-4000-8000-00000000000a";
const RESERVATION = "b0000000-0000-4000-8000-00000000000b";
const record: PaymentRecord = Object.freeze({
  id: PAYMENT,
  reservationId: RESERVATION,
  eventId: "c0000000-0000-4000-8000-00000000000c",
  organizationId: "d0000000-0000-4000-8000-00000000000d",
  status: "SUCCEEDED",
  amount: "150000.00",
  currency: "VND",
  providerReference: `MOCK-${PAYMENT}`,
  expiresAt: "2026-12-10T01:02:03.456Z",
  settlementDueAt: null,
  refundedAmount: "50000.00",
  createdAt: "2026-12-10T01:00:00.000Z",
  updatedAt: "2026-12-10T01:01:00.000Z",
});

class FakeLookups implements PaymentLookupRepository {
  calls: string[] = [];
  failure: Error | null = null;
  async findById(id: string) {
    this.calls.push(`id:${id}`);
    if (this.failure) throw this.failure;
    return id === PAYMENT ? record : null;
  }
  async findByReservation(id: string) {
    this.calls.push(`reservation:${id}`);
    if (this.failure) throw this.failure;
    return id === RESERVATION ? record : null;
  }
}

describe("PAY-12 lookup controller", () => {
  let app: INestApplication;
  const lookups = new FakeLookups();
  const settlements = {} as SettlementRepository;

  beforeAll(async () => {
    app = await createPaymentApp(
      paymentConfig({
        DATABASE_URL: "postgresql://127.0.0.1:1/unused",
        RABBITMQ_URL: "amqp://127.0.0.1:1",
        IDENTITY_URL: "http://127.0.0.1:1",
        PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
      }),
      { check: async () => true, close: async () => undefined },
      settlements,
      lookups,
    );
    await app.init();
  });
  beforeEach(() => {
    lookups.calls = [];
    lookups.failure = null;
  });
  afterAll(async () => {
    await app?.close();
  });

  it("maps a record to the exact PaymentDetail", async () => {
    const response = await request(app.getHttpServer()).get(
      `/internal/payments/${PAYMENT}`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      payment_id: PAYMENT,
      reservation_id: RESERVATION,
      event_id: record.eventId,
      organization_id: record.organizationId,
      status: "SUCCEEDED",
      amount: "150000.00",
      currency: "VND",
      provider_reference: `MOCK-${PAYMENT}`,
      expires_at: "2026-12-10T01:02:03.456Z",
      settlement_due_at: null,
      refunded_amount: "50000.00",
      created_at: "2026-12-10T01:00:00.000Z",
      updated_at: "2026-12-10T01:01:00.000Z",
    });
    expect(lookups.calls).toEqual([`id:${PAYMENT}`]);
  });

  it("maps a record to the exact PaymentSummary", async () => {
    const response = await request(app.getHttpServer()).get(
      `/internal/payments/by-reservation/${RESERVATION}`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      payment_id: PAYMENT,
      reservation_id: RESERVATION,
      status: "SUCCEEDED",
      amount: "150000.00",
      currency: "VND",
      provider_reference: `MOCK-${PAYMENT}`,
      refunded_amount: "50000.00",
      created_at: "2026-12-10T01:00:00.000Z",
      updated_at: "2026-12-10T01:01:00.000Z",
    });
    expect(lookups.calls).toEqual([`reservation:${RESERVATION}`]);
  });

  it("passes the lowercase id to the repository", async () => {
    await request(app.getHttpServer())
      .get(`/internal/payments/${PAYMENT.toUpperCase()}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/internal/payments/by-reservation/${RESERVATION.toUpperCase()}`)
      .expect(200);
    expect(lookups.calls).toEqual([
      `id:${PAYMENT}`,
      `reservation:${RESERVATION}`,
    ]);
  });

  it("never asks the repository about a malformed id", async () => {
    await request(app.getHttpServer())
      .get("/internal/payments/by-reservation")
      .expect(400);
    await request(app.getHttpServer())
      .get("/internal/payments/by-reservation/x")
      .expect(400);
    expect(lookups.calls).toEqual([]);
  });

  it("answers a sanitised 500 when the repository fails", async () => {
    lookups.failure = new Error(
      "connect postgresql://user:credential@db/payment failed",
    );
    for (const path of [
      `/internal/payments/${PAYMENT}`,
      `/internal/payments/by-reservation/${RESERVATION}`,
    ]) {
      const response = await request(app.getHttpServer()).get(path);
      expect(response.status).toBe(500);
      expect(response.body.error.code).toBe("INTERNAL_ERROR");
      expect(JSON.stringify(response.body)).not.toMatch(
        /credential|postgresql|stack/,
      );
    }
  });
});
