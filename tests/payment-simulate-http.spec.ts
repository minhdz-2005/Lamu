import "reflect-metadata";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import type { INestApplication } from "@nestjs/common";
import { createPaymentApp } from "../services/payment-service/src/app";
import { paymentConfig } from "../services/payment-service/src/config";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresSettlementRepository } from "../services/payment-service/src/infrastructure/settlement.repository";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

// PAY-11 POST /internal/payments/{paymentId}/simulate on a real Nest app and a
// real PostgreSQL (TC-PAY-05/06/07/08/34). Responses are checked against the
// frozen OpenAPI contract.
const contract = JSON.parse(
  readFileSync(resolve("shared/contracts/http/payment.openapi.json"), "utf8"),
);
const ajv = new Ajv({ strict: false });
addFormats(ajv);
ajv.addSchema({ $id: "payment", components: contract.components });
const schema = (name: string) =>
  ajv.compile({ $ref: `payment#/components/schemas/${name}` });
const simulateResponse = schema("SimulatePaymentResponse");
const errorResponse = schema("ErrorResponse");

describe("PAY-11 simulate endpoint on a real app and PostgreSQL", () => {
  const db = isolatedDatabase();
  const secret = randomBytes(32).toString("hex");
  const database = createPaymentDatabase(db.url);
  const settlements = new PostgresSettlementRepository(database);
  let app: INestApplication;

  const now = () => Math.floor(Date.now() / 1000);
  const signature = (
    paymentId: string,
    outcome: string,
    timestamp = String(now()),
    key = secret,
  ) => ({
    timestamp,
    signature:
      "sha256=" +
      createHmac("sha256", key)
        .update(`${timestamp}.${paymentId}.${outcome}`)
        .digest("hex"),
  });
  const simulate = (
    paymentId: string,
    outcome: string,
    proof = signature(paymentId, outcome),
  ) =>
    request(app.getHttpServer())
      .post(`/internal/payments/${paymentId}/simulate`)
      .set("X-Lamu-Timestamp", proof.timestamp)
      .set("X-Lamu-Signature", proof.signature)
      .send({ outcome });
  const state = async (id: string) =>
    (
      await db.pool.query(
        "SELECT status, failure_reason, provider_reference FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const outboxTypes = async () =>
    (
      await db.pool.query("SELECT event_type FROM outbox_events ORDER BY id")
    ).rows.map((row) => row.event_type);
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
    expect(JSON.stringify(response.body)).not.toContain(secret);
  };

  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    app = await createPaymentApp(
      paymentConfig({
        DATABASE_URL: db.url,
        RABBITMQ_URL: "amqp://127.0.0.1:1",
        IDENTITY_URL: "http://127.0.0.1:1",
        PAYMENT_SIMULATE_HMAC_SECRET: secret,
      }),
      { check: async () => true, close: async () => undefined },
      settlements,
    );
    await app.init();
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
  });
  afterAll(async () => {
    await app?.close();
    await database.$disconnect();
    await db.close();
  });

  it("settles SUCCESS with a contract response, the mock reference and one PaymentSucceeded (TC-PAY-05)", async () => {
    const id = await payment(db.pool);
    const requestId = randomUUID();
    const response = await simulate(id, "SUCCESS").set(
      "X-Request-Id",
      requestId,
    );
    expect(response.status).toBe(200);
    expect(simulateResponse(response.body)).toBe(true);
    expect(response.body).toEqual({
      payment_id: id,
      status: "SUCCEEDED",
      provider_reference: `MOCK-${id}`,
    });
    expect(response.headers["x-request-id"]).toBe(requestId);
    expect(await state(id)).toEqual({
      status: "SUCCEEDED",
      failure_reason: null,
      provider_reference: `MOCK-${id}`,
    });
    expect(await outboxTypes()).toEqual(["PaymentSucceeded"]);
  });

  it("answers a late SUCCESS with 200 SUCCEEDED after the automatic full refund (PAY-14)", async () => {
    const id = await payment(db.pool);
    await db.pool.query(
      "UPDATE payments SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [id],
    );
    const response = await simulate(id, "SUCCESS");
    expect(response.status).toBe(200);
    expect(simulateResponse(response.body)).toBe(true);
    expect(response.body).toEqual({
      payment_id: id,
      status: "SUCCEEDED",
      provider_reference: `MOCK-${id}`,
    });
    // Replaces the PAY-11 "409 and keep PENDING" placeholder on purpose.
    expect(await state(id)).toEqual({
      status: "SUCCEEDED",
      failure_reason: null,
      provider_reference: `MOCK-${id}`,
    });
    expect(
      (
        await db.pool.query(
          "SELECT amount::text, reason, actor_user_id FROM refunds WHERE payment_id=$1",
          [id],
        )
      ).rows,
    ).toEqual([
      { amount: "100.00", reason: "LATE_SUCCESS", actor_user_id: null },
    ]);
    expect(await outboxTypes()).toEqual(["RefundCompleted"]);
    expectError(await simulate(id, "SUCCESS"), 409, "CONFLICT");
    expect(await outboxTypes()).toEqual(["RefundCompleted"]);
  });

  it("settles FAILURE as MOCK_DECLINED with one PaymentFailed (TC-PAY-06)", async () => {
    const id = await payment(db.pool);
    const response = await simulate(id, "FAILURE");
    expect(response.status).toBe(200);
    expect(simulateResponse(response.body)).toBe(true);
    expect(response.body).toEqual({
      payment_id: id,
      status: "FAILED",
      provider_reference: `MOCK-${id}`,
    });
    expect((await state(id)).failure_reason).toBe("MOCK_DECLINED");
    expect(await outboxTypes()).toEqual(["PaymentFailed"]);
  });

  it("answers 409 for a payment that is already final and changes nothing (TC-PAY-07, BR-PAY-03)", async () => {
    const id = await payment(db.pool);
    expect((await simulate(id, "FAILURE")).status).toBe(200);
    expectError(await simulate(id, "SUCCESS"), 409, "CONFLICT");
    expectError(await simulate(id, "FAILURE"), 409, "CONFLICT");
    expect((await state(id)).status).toBe("FAILED");
    expect(await outboxTypes()).toEqual(["PaymentFailed"]);
  });

  it("answers 409 when the event was cancelled; the payment fails as EVENT_CANCELLED", async () => {
    const id = await payment(db.pool);
    const { event_id } = (
      await db.pool.query("SELECT event_id FROM payments WHERE id=$1", [id])
    ).rows[0];
    await db.pool.query(
      `INSERT INTO cancelled_events(event_id,cancelled_reason,cancelled_at,organization_id)
       VALUES($1,'Organizer cancelled',clock_timestamp(),gen_random_uuid())`,
      [event_id],
    );
    expectError(await simulate(id, "SUCCESS"), 409, "CONFLICT");
    expect(await state(id)).toMatchObject({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
    });
    expect(await outboxTypes()).toEqual([]);
  });

  it("answers 404 for an unknown payment", async () => {
    expectError(await simulate(randomUUID(), "SUCCESS"), 404, "NOT_FOUND");
  });

  describe("rejects unauthenticated calls with 401 and no effect (TC-PAY-34)", () => {
    it.each([
      [
        "missing headers",
        (id: string) =>
          request(app.getHttpServer())
            .post(`/internal/payments/${id}/simulate`)
            .send({ outcome: "SUCCESS" }),
      ],
      [
        "missing signature",
        (id: string) =>
          request(app.getHttpServer())
            .post(`/internal/payments/${id}/simulate`)
            .set("X-Lamu-Timestamp", String(now()))
            .send({ outcome: "SUCCESS" }),
      ],
      [
        "a signature made with another secret",
        (id: string) =>
          simulate(
            id,
            "SUCCESS",
            signature(id, "SUCCESS", String(now()), "z".repeat(64)),
          ),
      ],
      [
        "a signature for the other outcome",
        (id: string) => simulate(id, "SUCCESS", signature(id, "FAILURE")),
      ],
      [
        "a signature for another payment",
        (id: string) =>
          simulate(id, "SUCCESS", signature(randomUUID(), "SUCCESS")),
      ],
      [
        "an expired timestamp",
        (id: string) =>
          simulate(
            id,
            "SUCCESS",
            signature(id, "SUCCESS", String(now() - 301)),
          ),
      ],
      [
        "a duplicated signature header",
        (id: string) => {
          const proof = signature(id, "SUCCESS");
          return (
            request(app.getHttpServer())
              .post(`/internal/payments/${id}/simulate`)
              .set("X-Lamu-Timestamp", proof.timestamp)
              // Node sends an array value as two header lines; the typings
              // only declare a string.
              .set("X-Lamu-Signature", [
                proof.signature,
                proof.signature,
              ] as unknown as string)
              .send({ outcome: "SUCCESS" })
          );
        },
      ],
    ])("%s", async (_label, send) => {
      const id = await payment(db.pool);
      expectError(await send(id), 401, "UNAUTHENTICATED");
      expect((await state(id)).status).toBe("PENDING");
      expect(await outboxTypes()).toEqual([]);
    });

    it("authenticates before revealing whether a payment exists", async () => {
      expectError(
        await simulate(
          randomUUID(),
          "SUCCESS",
          signature(randomUUID(), "SUCCESS"),
        ),
        401,
        "UNAUTHENTICATED",
      );
    });
  });

  describe("rejects malformed requests with 400 and no effect", () => {
    it.each([
      ["an unknown outcome", { outcome: "MAYBE" }, "MAYBE"],
      ["a lowercase outcome", { outcome: "success" }, "success"],
      ["an extra property", { outcome: "SUCCESS", amount: "1.00" }, "SUCCESS"],
      ["a missing outcome", {}, "undefined"],
      ["an array body", ["SUCCESS"], "SUCCESS"],
    ])("%s", async (_label, body, signed) => {
      const id = await payment(db.pool);
      const proof = signature(id, signed);
      const response = await request(app.getHttpServer())
        .post(`/internal/payments/${id}/simulate`)
        .set("X-Lamu-Timestamp", proof.timestamp)
        .set("X-Lamu-Signature", proof.signature)
        .send(body);
      expectError(response, 400, "VALIDATION_FAILED");
      expect((await state(id)).status).toBe("PENDING");
    });

    it("rejects malformed JSON", async () => {
      const id = await payment(db.pool);
      const proof = signature(id, "SUCCESS");
      const response = await request(app.getHttpServer())
        .post(`/internal/payments/${id}/simulate`)
        .set("X-Lamu-Timestamp", proof.timestamp)
        .set("X-Lamu-Signature", proof.signature)
        .set("Content-Type", "application/json")
        .send('{"outcome":');
      expectError(response, 400, "VALIDATION_FAILED");
    });

    it("rejects a payment id that is not a UUID", async () => {
      const response = await simulate("not-a-uuid", "SUCCESS");
      expectError(response, 400, "VALIDATION_FAILED");
    });
  });

  it("lets exactly one of simulate and the mock worker settle a payment (TC-PAY-08)", async () => {
    for (let round = 0; round < 10; round++) {
      await db.pool.query("TRUNCATE payments, outbox_events CASCADE");
      const id = await payment(db.pool);
      await db.pool.query(
        "UPDATE payments SET settlement_due_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [id],
      );
      const eventId = (
        await db.pool.query("SELECT event_id::text FROM payments WHERE id=$1", [
          id,
        ])
      ).rows[0].event_id;
      const [http, worker] = await Promise.all([
        simulate(id, "FAILURE"),
        settlements.settle(
          { paymentId: id, eventId },
          { outcome: "SUCCEEDED" },
        ),
      ]);
      const types = await outboxTypes();
      expect(types).toHaveLength(1);
      if (http.status === 200) {
        expect(http.body.status).toBe("FAILED");
        expect(["ALREADY_FINAL", "LOCKED"]).toContain(worker);
        expect(types).toEqual(["PaymentFailed"]);
      } else {
        expectError(http, 409, "CONFLICT");
        expect(worker).toBe("SUCCEEDED");
        expect(types).toEqual(["PaymentSucceeded"]);
      }
    }
  });
});
