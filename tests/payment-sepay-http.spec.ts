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
  sepayInvoiceNumber,
  signSepayFields,
} from "../services/payment-service/src/domain/sepay";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

// PAY-23 / ADR-0012 DEC-35: POST /internal/payments/checkout returns the signed
// SePay form for the buyer's own pending payment. The Gateway routes it as
// POST /api/payments/checkout with a verified X-User-Id.
const contract = JSON.parse(
  readFileSync(resolve("shared/contracts/http/payment.openapi.json"), "utf8"),
);
const ajv = new Ajv({ strict: false });
addFormats(ajv);
ajv.addSchema({ $id: "payment", components: contract.components });
const schema = (name: string) =>
  ajv.compile({ $ref: `payment#/components/schemas/${name}` });
const checkoutResponse = schema("SepayCheckoutResponse");
const errorResponse = schema("ErrorResponse");

const SECRET = "spsk_test_" + "a".repeat(40);
const base = (url: string) => ({
  DATABASE_URL: url,
  RABBITMQ_URL: "amqp://127.0.0.1:1",
  IDENTITY_URL: "http://127.0.0.1:1",
  PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
});

describe("PAY-23 SePay checkout API on a real app and PostgreSQL", () => {
  const db = isolatedDatabase();
  let app: INestApplication;
  let mockApp: INestApplication;
  const post = (body: unknown, user: string | null, target = () => app) => {
    let call = request(target().getHttpServer()).post(
      "/internal/payments/checkout",
    );
    if (user !== null) call = call.set("x-user-id", user);
    return call.send(body as object);
  };
  const owner = async (id: string) =>
    (
      await db.pool.query(
        "SELECT reservation_id::text, user_id::text FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const expectError = (
    response: request.Response,
    status: number,
    code: string,
  ) => {
    expect(response.status).toBe(status);
    expect(errorResponse(response.body)).toBe(true);
    expect(response.body.error.code).toBe(code);
  };

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    app = await createPaymentApp(
      paymentConfig({
        ...base(db.url),
        PAYMENT_PROVIDER_MODE: "sepay_sandbox",
        SEPAY_MERCHANT_ID: "SP-TEST-NT1234",
        SEPAY_SECRET_KEY: SECRET,
        SEPAY_RETURN_URL: "http://localhost:3000/payments/return",
      }),
      { check: async () => true, close: async () => undefined },
    );
    await app.init();
    mockApp = await createPaymentApp(paymentConfig(base(db.url)), {
      check: async () => true,
      close: async () => undefined,
    });
    await mockApp.init();
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
  });
  afterAll(async () => {
    await app?.close();
    await mockApp?.close();
    await db.close();
  });

  it("returns a signed SePay form for the buyer's pending payment", async () => {
    const id = await payment(db.pool, "150000.00");
    const { reservation_id, user_id } = await owner(id);
    const response = await post({ reservation_id }, user_id);
    expect(response.status).toBe(200);
    expect(checkoutResponse(response.body)).toBe(true);
    expect(response.body).toMatchObject({
      payment_id: id,
      reservation_id,
      provider: "sepay",
      action_url: "https://pay-sandbox.sepay.vn/v1/checkout/init",
      method: "POST",
      amount: "150000.00",
      currency: "VND",
    });
    const fields = Object.fromEntries(
      response.body.fields.map((f: { name: string; value: string }) => [
        f.name,
        f.value,
      ]),
    );
    expect(fields).toMatchObject({
      order_amount: "150000",
      merchant: "SP-TEST-NT1234",
      order_invoice_number: sepayInvoiceNumber(id),
      payment_method: "BANK_TRANSFER",
    });
    expect(fields.success_url).toBe(
      "http://localhost:3000/payments/return?reservation_id=" + reservation_id,
    );
    // The signature verifies with the configured key and is the last field.
    expect(fields.signature).toBe(signSepayFields(fields, SECRET));
    expect(response.body.fields.at(-1).name).toBe("signature");
    // The key itself never leaves Payment.
    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    // Retrying gives the same SePay order.
    const again = await post({ reservation_id }, user_id);
    expect(again.body.fields).toEqual(response.body.fields);
  });

  it("hides other users' reservations and refuses settled or expired payments", async () => {
    const id = await payment(db.pool);
    const { reservation_id, user_id } = await owner(id);
    expectError(await post({ reservation_id }, randomUUID()), 404, "NOT_FOUND");
    await db.pool.query(
      "UPDATE payments SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [id],
    );
    expectError(
      await post({ reservation_id }, user_id),
      409,
      "RESERVATION_EXPIRED",
    );
    const done = await payment(db.pool);
    const doneOwner = await owner(done);
    await db.pool.query("UPDATE payments SET status='SUCCEEDED' WHERE id=$1", [
      done,
    ]);
    expectError(
      await post(
        { reservation_id: doneOwner.reservation_id },
        doneOwner.user_id,
      ),
      409,
      "PAYMENT_NOT_PENDING",
    );
  });

  it("validates the body and requires the forwarded identity", async () => {
    const id = await payment(db.pool);
    const { reservation_id, user_id } = await owner(id);
    expectError(await post({ reservation_id }, null), 401, "UNAUTHENTICATED");
    for (const body of [
      {},
      { reservation_id: "x" },
      { reservation_id, extra: 1 },
      [],
    ])
      expectError(await post(body, user_id), 400, "VALIDATION_FAILED");
  });

  it("disables mock simulation in sepay mode and checkout in mock mode", async () => {
    const id = await payment(db.pool);
    const { reservation_id, user_id } = await owner(id);
    const simulate = await request(app.getHttpServer())
      .post(`/internal/payments/${id}/simulate`)
      .send({ outcome: "SUCCESS" });
    expect(simulate.status).toBe(404);
    const checkout = await post({ reservation_id }, user_id, () => mockApp);
    expect(checkout.status).toBe(404);
  });
});
