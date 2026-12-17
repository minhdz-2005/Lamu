import "reflect-metadata";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import type { INestApplication } from "@nestjs/common";
import { createPaymentApp } from "../services/payment-service/src/app";
import { paymentConfig } from "../services/payment-service/src/config";
import {
  isolatedDatabase,
  payment,
  prisma,
  snapshot,
} from "./payment-database-helpers";

// PAY-12 GET /internal/payments/{paymentId} and
// GET /internal/payments/by-reservation/{reservationId} on a real Nest app and
// a real PostgreSQL (TC-PAY-29). Responses are checked against the frozen
// OpenAPI contract, which forbids additional properties.
const contract = JSON.parse(
  readFileSync(resolve("shared/contracts/http/payment.openapi.json"), "utf8"),
);
const ajv = new Ajv({ strict: false });
addFormats(ajv);
ajv.addSchema({ $id: "payment", components: contract.components });
const schema = (name: string) =>
  ajv.compile({ $ref: `payment#/components/schemas/${name}` });
const detailResponse = schema("PaymentDetail");
const summaryResponse = schema("PaymentSummary");
const errorResponse = schema("ErrorResponse");

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe("PAY-12 payment lookups on a real app and PostgreSQL", () => {
  const db = isolatedDatabase();
  let app: INestApplication;

  const get = (path: string) => request(app.getHttpServer()).get(path);
  const row = async (id: string) =>
    (
      await db.pool.query(
        `SELECT reservation_id::text, event_id::text, organization_id::text,
          to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at,
          to_char(settlement_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS settlement_due_at,
          to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
         FROM payments WHERE id=$1`,
        [id],
      )
    ).rows[0];
  const refund = (id: string, amount: string, status: string) =>
    db.pool.query(
      `INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,$2,$3,'fixture')`,
      [id, amount, status],
    );
  const expectError = (
    response: request.Response,
    status: number,
    code: string,
  ) => {
    expect(response.status).toBe(status);
    expect(errorResponse(response.body)).toBe(true);
    expect(response.body.error.code).toBe(code);
    expect(response.body.error.request_id).toBe(
      response.headers["x-request-id"],
    );
  };

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    app = await createPaymentApp(
      paymentConfig({
        DATABASE_URL: db.url,
        RABBITMQ_URL: "amqp://127.0.0.1:1",
        IDENTITY_URL: "http://127.0.0.1:1",
        PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
      }),
      { check: async () => true, close: async () => undefined },
    );
    await app.init();
    // One listening server for the suite: supertest would otherwise bind a
    // fresh ephemeral port per request, and parallel listeners reset sockets on
    // shared CI runners.
    await app.listen(0, "127.0.0.1");
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
  });
  afterAll(async () => {
    await app?.close();
    await db.close();
  });

  it("returns the exact PaymentDetail of a PENDING payment", async () => {
    const id = await payment(db.pool, "150000.00");
    const stored = await row(id);
    const requestId = randomUUID();
    const response = await get(`/internal/payments/${id}`).set(
      "X-Request-Id",
      requestId,
    );
    expect(response.status).toBe(200);
    expect(detailResponse(response.body)).toBe(true);
    expect(response.body).toEqual({
      payment_id: id,
      reservation_id: stored.reservation_id,
      event_id: stored.event_id,
      organization_id: stored.organization_id,
      status: "PENDING",
      amount: "150000.00",
      currency: "VND",
      provider_reference: null,
      expires_at: stored.expires_at,
      settlement_due_at: stored.settlement_due_at,
      refunded_amount: "0.00",
      created_at: stored.created_at,
      updated_at: "2000-01-01T00:00:00.000Z",
    });
    expect(response.body.expires_at).toMatch(ISO_MS);
    expect(response.headers["x-request-id"]).toBe(requestId);
  });

  it("returns the exact PaymentSummary for the reservation, without event or internal fields", async () => {
    const id = await payment(db.pool, "75000.50");
    const stored = await row(id);
    const response = await get(
      `/internal/payments/by-reservation/${stored.reservation_id}`,
    );
    expect(response.status).toBe(200);
    expect(summaryResponse(response.body)).toBe(true);
    expect(response.body).toEqual({
      payment_id: id,
      reservation_id: stored.reservation_id,
      status: "PENDING",
      amount: "75000.50",
      currency: "VND",
      provider_reference: null,
      refunded_amount: "0.00",
      created_at: stored.created_at,
      updated_at: "2000-01-01T00:00:00.000Z",
    });
  });

  it("sums only SUCCEEDED refunds into refunded_amount for both lookups", async () => {
    const id = await payment(db.pool, "100.00");
    await db.pool.query(
      `UPDATE payments SET status='SUCCEEDED', provider_reference=$2,
        settlement_due_at=NULL WHERE id=$1`,
      [id, `MOCK-${id}`],
    );
    await refund(id, "30.00", "SUCCEEDED");
    await refund(id, "20.50", "SUCCEEDED");
    await refund(id, "10.00", "FAILED");
    const detail = await get(`/internal/payments/${id}`);
    expect(detail.status).toBe(200);
    expect(detailResponse(detail.body)).toBe(true);
    expect(detail.body).toMatchObject({
      status: "SUCCEEDED",
      provider_reference: `MOCK-${id}`,
      settlement_due_at: null,
      refunded_amount: "50.50",
    });
    const summary = await get(
      `/internal/payments/by-reservation/${(await row(id)).reservation_id}`,
    );
    expect(summaryResponse(summary.body)).toBe(true);
    expect(summary.body.refunded_amount).toBe("50.50");
  });

  it("never exposes failure_reason, user_id, correlation_id or idempotency data", async () => {
    const id = await payment(db.pool);
    await db.pool.query(
      `UPDATE payments SET status='FAILED', failure_reason='MOCK_DECLINED' WHERE id=$1`,
      [id],
    );
    const detail = await get(`/internal/payments/${id}`);
    expect(detail.status).toBe(200);
    expect(detailResponse(detail.body)).toBe(true);
    expect(detail.body.status).toBe("FAILED");
    expect(JSON.stringify(detail.body)).not.toMatch(
      /MOCK_DECLINED|correlation|user_id|idempotency|origin_message/,
    );
  });

  it("accepts an uppercase UUID and answers with the canonical lowercase ids", async () => {
    const id = await payment(db.pool);
    const reservation = (await row(id)).reservation_id;
    const detail = await get(`/internal/payments/${id.toUpperCase()}`);
    expect(detail.status).toBe(200);
    expect(detail.body.payment_id).toBe(id);
    const summary = await get(
      `/internal/payments/by-reservation/${reservation.toUpperCase()}`,
    );
    expect(summary.status).toBe(200);
    expect(summary.body.reservation_id).toBe(reservation);
  });

  it.each([
    ["/internal/payments/{id}"],
    ["/internal/payments/by-reservation/{id}"],
  ])(
    "answers 404 for a valid UUID with no record on %s (TC-PAY-29)",
    async (path) => {
      await payment(db.pool);
      const response = await get(path.replace("{id}", randomUUID()));
      expectError(response, 404, "NOT_FOUND");
      expect(response.body.error.message).toBe("Payment not found");
    },
  );

  it("does not find a payment by its reservation id on the payment path, nor the reverse", async () => {
    const id = await payment(db.pool);
    const reservation = (await row(id)).reservation_id;
    expectError(
      await get(`/internal/payments/${reservation}`),
      404,
      "NOT_FOUND",
    );
    expectError(
      await get(`/internal/payments/by-reservation/${id}`),
      404,
      "NOT_FOUND",
    );
  });

  it.each([
    "not-a-uuid",
    "10000000-0000-4000-8000-00000000000",
    "10000000-0000-4000-8000-0000000000001",
    "10000000000040008000000000000001",
    "{10000000-0000-4000-8000-000000000001}",
    "10000000-0000-4000-8000-00000000000g",
    "%20",
    "1;DROP TABLE payments",
  ])("answers 400 for the malformed id %j on both lookups", async (bad) => {
    const before = await snapshot(db.pool);
    const encoded = encodeURIComponent(bad);
    for (const path of [
      `/internal/payments/${encoded}`,
      `/internal/payments/by-reservation/${encoded}`,
    ]) {
      const response = await get(path);
      expectError(response, 400, "VALIDATION_FAILED");
      expect(response.body.error.message).toBe("Invalid request");
    }
    expect(await snapshot(db.pool)).toEqual(before);
  });

  it("is read-only: lookups change no row, timestamp or outbox entry", async () => {
    const id = await payment(db.pool);
    await refund(id, "1.00", "SUCCEEDED");
    const reservation = (await row(id)).reservation_id;
    const before = await snapshot(db.pool);
    for (let round = 0; round < 3; round += 1) {
      expect((await get(`/internal/payments/${id}`)).status).toBe(200);
      expect(
        (await get(`/internal/payments/by-reservation/${reservation}`)).status,
      ).toBe(200);
      expectError(
        await get(`/internal/payments/${randomUUID()}`),
        404,
        "NOT_FOUND",
      );
    }
    expect(await snapshot(db.pool)).toEqual(before);
  });

  it("leaves no open transaction or idle-in-transaction session after lookups", async () => {
    const id = await payment(db.pool);
    await Promise.all(
      Array.from({ length: 10 }, () => get(`/internal/payments/${id}`)),
    );
    // A connection can still be observed mid-release; poll briefly for the
    // pool to settle, then require zero idle-in-transaction sessions.
    const deadline = Date.now() + 2000;
    for (;;) {
      const sessions = await db.pool.query(
        `SELECT count(*)::int AS open FROM pg_stat_activity
         WHERE datname=current_database() AND state LIKE 'idle in transaction%'`,
      );
      if (sessions.rows[0].open === 0 || Date.now() >= deadline) {
        expect(sessions.rows[0].open).toBe(0);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
});
