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
  AuthorizationUnavailableError,
  type RefundAuthorization,
  type RefundAuthorizer,
} from "../services/payment-service/src/application/ops-refund";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

// PAY-23 / ADR-0012 DEC-40 on a real Nest app and PostgreSQL: SePay cannot
// return a bank transfer, so ops sends the money back outside Lamu and then
// confirms it here. Only then is the refund SUCCEEDED and RefundCompleted
// written, in one transaction; Identity is asked before any lock.
const contract = JSON.parse(
  readFileSync(resolve("shared/contracts/http/payment.openapi.json"), "utf8"),
);
const ajv = new Ajv({ strict: false });
addFormats(ajv);
ajv.addSchema({ $id: "payment", components: contract.components });
const schema = (name: string) =>
  ajv.compile({ $ref: `payment#/components/schemas/${name}` });
const refundResponse = schema("RefundResponse");
const errorResponse = schema("ErrorResponse");

const ACTOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BANK_REF = "FT26345123456";

class FakeAuthorizer implements RefundAuthorizer {
  calls: RefundAuthorization[] = [];
  answer: boolean | "FAULT" = true;
  async authorizeRefund(ask: RefundAuthorization) {
    this.calls.push(ask);
    if (this.answer === "FAULT") throw new AuthorizationUnavailableError();
    return this.answer;
  }
}

describe("PAY-23 ops confirmation of a manual SePay refund", () => {
  const db = isolatedDatabase();
  const authorizer = new FakeAuthorizer();
  let app: INestApplication;

  const confirm = (
    id: string,
    body?: unknown,
    actor: string | null = ACTOR,
  ) => {
    let call = request(app.getHttpServer()).post(
      `/internal/payments/refunds/${id}/confirm`,
    );
    if (actor !== null) call = call.set("x-user-id", actor);
    return body === undefined ? call : call.send(body as object);
  };
  async function pendingRefund(status = "PENDING_MANUAL") {
    const paymentId = await payment(db.pool, "150000.00");
    await db.pool.query(
      `UPDATE payments SET status='SUCCEEDED', provider='sepay',
         provider_order_ref='LAMU' || replace(id::text,'-','') WHERE id=$1`,
      [paymentId],
    );
    const { rows } = await db.pool.query(
      `INSERT INTO refunds(payment_id,amount,status,currency,reason)
       VALUES($1,'150000.00',$2,'VND','LATE_SUCCESS') RETURNING id::text`,
      [paymentId, status],
    );
    return { paymentId, refundId: rows[0].id as string };
  }
  const refund = async (id: string) =>
    (
      await db.pool.query(
        "SELECT status, provider_reference, amount::text FROM refunds WHERE id=$1",
        [id],
      )
    ).rows[0];
  const outbox = async () =>
    (
      await db.pool.query(
        "SELECT event_type, aggregate_id::text, payload FROM outbox_events ORDER BY id",
      )
    ).rows;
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
        DATABASE_URL: db.url,
        RABBITMQ_URL: "amqp://127.0.0.1:1",
        IDENTITY_URL: "http://127.0.0.1:1",
        PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
      }),
      { check: async () => true, close: async () => undefined },
      undefined,
      undefined,
      { authorizer },
    );
    await app.init();
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
    authorizer.calls = [];
    authorizer.answer = true;
  });
  afterAll(async () => {
    await app?.close();
    await db.close();
  });

  it("confirms a pending manual refund once, with RefundCompleted in the same change", async () => {
    const { paymentId, refundId } = await pendingRefund();
    const response = await confirm(refundId, { bank_reference: BANK_REF });
    expect(response.status).toBe(200);
    expect(refundResponse(response.body)).toBe(true);
    expect(response.body).toEqual({
      refund_id: refundId,
      payment_id: paymentId,
      status: "SUCCEEDED",
      amount: "150000.00",
      currency: "VND",
    });
    expect(await refund(refundId)).toEqual({
      status: "SUCCEEDED",
      provider_reference: BANK_REF,
      amount: "150000.00",
    });
    const events = await outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "RefundCompleted",
      aggregate_id: refundId,
    });
    expect(events[0].payload.payload).toMatchObject({
      refund_id: refundId,
      payment_id: paymentId,
      amount: "150000.00",
      currency: "VND",
    });
    const [{ event_id, organization_id }] = (
      await db.pool.query(
        "SELECT event_id::text, organization_id::text FROM payments WHERE id=$1",
        [paymentId],
      )
    ).rows;
    expect(authorizer.calls).toEqual([
      expect.objectContaining({
        actorUserId: ACTOR,
        eventId: event_id,
        organizationId: organization_id,
      }),
    ]);

    // A second confirmation changes nothing and emits nothing (no REFUNDED,
    // no Idempotency-Key: DEC-15).
    const again = await confirm(refundId, { bank_reference: "OTHER" });
    expectError(again, 409, "CONFLICT");
    expect((await refund(refundId)).provider_reference).toBe(BANK_REF);
    expect(await outbox()).toHaveLength(1);
  });

  it("refuses refunds that are not waiting for ops", async () => {
    for (const status of ["SUCCEEDED", "FAILED"]) {
      const { refundId } = await pendingRefund(status);
      expectError(
        await confirm(refundId, { bank_reference: BANK_REF }),
        409,
        "CONFLICT",
      );
      expect((await refund(refundId)).status).toBe(status);
    }
    expect(await outbox()).toEqual([]);
  });

  it("checks the caller, the input and the permission before changing anything", async () => {
    const { refundId } = await pendingRefund();
    expectError(
      await confirm(refundId, { bank_reference: BANK_REF }, null),
      401,
      "UNAUTHENTICATED",
    );
    for (const body of [
      undefined,
      {},
      { bank_reference: "" },
      { bank_reference: "has space" },
      { bank_reference: "x".repeat(129) },
      { bank_reference: 1 },
      { bank_reference: BANK_REF, extra: "x" },
    ])
      expectError(await confirm(refundId, body), 400, "VALIDATION_FAILED");
    expectError(
      await confirm("not-a-uuid", { bank_reference: BANK_REF }),
      400,
      "VALIDATION_FAILED",
    );
    expectError(
      await confirm(randomUUID(), { bank_reference: BANK_REF }),
      404,
      "NOT_FOUND",
    );
    authorizer.answer = false;
    expectError(
      await confirm(refundId, { bank_reference: BANK_REF }),
      403,
      "FORBIDDEN",
    );
    authorizer.answer = "FAULT";
    expectError(
      await confirm(refundId, { bank_reference: BANK_REF }),
      502,
      "UPSTREAM_UNAVAILABLE",
    );
    expect(await refund(refundId)).toMatchObject({
      status: "PENDING_MANUAL",
      provider_reference: null,
    });
    expect(await outbox()).toEqual([]);
  });
});
