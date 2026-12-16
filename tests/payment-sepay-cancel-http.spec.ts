import "reflect-metadata";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createPaymentApp } from "../services/payment-service/src/app";
import { paymentConfig } from "../services/payment-service/src/config";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresSepayRepository } from "../services/payment-service/src/infrastructure/sepay.repository";
import { isolatedDatabase, payment, prisma } from "./payment-database-helpers";

const contract = JSON.parse(
  readFileSync("shared/contracts/http/payment.openapi.json", "utf8"),
);
const ajv = new Ajv({ strict: false });
addFormats(ajv);
const responseSchema = ajv.compile(
  contract.components.schemas.SepayCancellationResponse,
);

describe("Buyer cancellation: real HTTP app, PostgreSQL and transactional settlement", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const repository = new PostgresSepayRepository(database);
  let app: INestApplication;
  let mock: INestApplication;
  let id: string, reservationId: string, userId: string, invoice: string;
  let remote: string, detailCount: number, cancelCount: number;
  let accepted: boolean, failure: boolean;
  let beforeCancel: (() => Promise<void>) | null;
  const receipt = () => ({
    kind: "PAID" as const,
    transactionId: "sandbox-cancel-race-receipt",
    paymentMethod: "BANK_TRANSFER",
    paidAt: null,
    sepayOrderId: null,
  });
  const gateway = {
    async orderDetail() {
      detailCount++;
      if (failure) throw new Error("private upstream data");
      if (remote === "MISSING") return { found: false as const };
      return {
        found: true as const,
        body: {
          data: {
            order_invoice_number: invoice,
            order_amount: "2000",
            order_currency: "VND",
            order_status: remote,
            transactions:
              remote === "CAPTURED"
                ? [
                    {
                      id: receipt().transactionId,
                      transaction_type: "PAYMENT",
                      transaction_status: "APPROVED",
                      transaction_amount: "2000",
                      transaction_currency: "VND",
                      payment_method: "BANK_TRANSFER",
                    },
                  ]
                : [],
          },
        },
      };
    },
    async cancelOrder() {
      cancelCount++;
      if (beforeCancel) await beforeCancel();
      if (accepted && remote === "AUTHENTICATION_NOT_NEEDED")
        remote = "CANCELLED";
      return accepted;
    },
  };
  const config = () => ({
    DATABASE_URL: db.url,
    RABBITMQ_URL: "amqp://127.0.0.1:1",
    IDENTITY_URL: "http://127.0.0.1:1",
    PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
  });
  const post = (
    body: unknown = { reservation_id: reservationId },
    user: string | null = userId,
    target = app,
  ) => {
    let call = request(target.getHttpServer()).post(
      "/internal/payments/cancel",
    );
    if (user !== null) call = call.set("x-user-id", user);
    return call.send(body as object);
  };
  const snapshot = async () =>
    (
      await db.pool.query(
        "SELECT status,failure_reason,provider_closed_at IS NOT NULL AS closed FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const outbox = async () =>
    (
      await db.pool.query(
        "SELECT event_type,payload FROM outbox_events ORDER BY id",
      )
    ).rows;
  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    app = await createPaymentApp(
      paymentConfig({
        ...config(),
        PAYMENT_PROVIDER_MODE: "sepay_sandbox",
        SEPAY_MERCHANT_ID: "SP-TEST",
        SEPAY_SECRET_KEY: "spsk_test_" + "a".repeat(40),
        SEPAY_RETURN_URL: "http://localhost:3000/payments/return",
      }),
      { check: async () => true, close: async () => undefined },
      undefined,
      undefined,
      {},
      gateway,
    );
    await app.init();
    mock = await createPaymentApp(paymentConfig(config()), {
      check: async () => true,
      close: async () => undefined,
    });
    await mock.init();
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE provider_captures,refunds,payments,processed_messages,outbox_events,cancelled_events",
    );
    id = await payment(db.pool, "2000.00");
    const row = (
      await db.pool.query(
        "SELECT reservation_id::text,user_id::text FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
    reservationId = row.reservation_id;
    userId = row.user_id;
    const checkout = await repository.startCheckout(reservationId, userId);
    if (checkout.kind !== "READY") throw new Error("checkout fixture failed");
    invoice = checkout.invoiceNumber;
    remote = "AUTHENTICATION_NOT_NEEDED";
    accepted = true;
    failure = false;
    detailCount = 0;
    cancelCount = 0;
    beforeCancel = null;
  });
  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await database.$disconnect();
    await db.close();
  });

  it("cancels via provider reread, commits PaymentFailed once, and supports retry", async () => {
    expect((await post()).status).toBe(200);
    expect(await snapshot()).toEqual({
      status: "FAILED",
      failure_reason: "PROVIDER_CANCELLED",
      closed: true,
    });
    expect((await outbox()).map((x) => x.event_type)).toEqual([
      "PaymentFailed",
    ]);
    const retry = await post();
    expect(retry.status).toBe(200);
    expect(responseSchema(retry.body)).toBe(true);
    expect(retry.body).toEqual({
      reservation_id: reservationId,
      outcome: "CANCELLED",
    });
    expect(detailCount).toBe(2);
    expect(cancelCount).toBe(1);
    expect(await outbox()).toHaveLength(1);
    expect(
      (await db.pool.query("SELECT count(*)::int n FROM provider_captures"))
        .rows[0].n,
    ).toBe(0);
  });
  it("serializes concurrent cancels into one transition/outbox", async () => {
    const replies = await Promise.all([post(), post(), post()]);
    expect(replies.map((x) => x.status)).toEqual([200, 200, 200]);
    expect(await outbox()).toHaveLength(1);
    expect((await snapshot()).status).toBe("FAILED");
  });
  it("does not release on an unconfirmed cancel or missing provider order", async () => {
    accepted = false;
    const reply = await post();
    expect(reply.status).toBe(202);
    expect(responseSchema(reply.body)).toBe(true);
    expect((await post()).body).toEqual({
      reservation_id: reservationId,
      outcome: "PROCESSING",
    });
    remote = "MISSING";
    expect((await post()).status).toBe(202);
    expect(await snapshot()).toEqual({
      status: "PENDING",
      failure_reason: null,
      closed: false,
    });
    expect(await outbox()).toEqual([]);
  });
  it("retains capture when payment wins during provider cancellation", async () => {
    accepted = false;
    beforeCancel = async () => {
      await repository.applyOrder(id, receipt());
      remote = "CAPTURED";
    };
    const reply = await post();
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("PAYMENT_NOT_PENDING");
    expect((await snapshot()).status).toBe("SUCCEEDED");
    expect((await outbox()).map((x) => x.event_type)).toEqual([
      "PaymentSucceeded",
    ]);
    expect(
      (await db.pool.query("SELECT count(*)::int n FROM provider_captures"))
        .rows[0].n,
    ).toBe(1);
    expect(
      (await db.pool.query("SELECT count(*)::int n FROM refunds")).rows[0].n,
    ).toBe(0);
  });
  it("recovers a committed failure whose separate closure write was lost", async () => {
    await repository.applyOrder(id, { kind: "CANCELLED" });
    await db.pool.query(
      "UPDATE payments SET provider_closed_at=NULL WHERE id=$1",
      [id],
    );
    remote = "CANCELLED";
    expect((await post()).status).toBe(200);
    expect((await snapshot()).closed).toBe(true);
    expect(await outbox()).toHaveLength(1);
  });
  it("records a late capture on an event-cancelled payment as pending manual refund", async () => {
    await db.pool.query(
      "UPDATE payments SET status='FAILED',failure_reason='EVENT_CANCELLED' WHERE id=$1",
      [id],
    );
    remote = "CAPTURED";
    expect((await post()).status).toBe(409);
    expect((await snapshot()).status).toBe("FAILED");
    expect(
      (await db.pool.query("SELECT status,amount::text FROM refunds")).rows,
    ).toEqual([{ status: "PENDING_MANUAL", amount: "2000.00" }]);
    expect(await outbox()).toEqual([]);
  });
  it("hides missing/other owners and validates identity/body before provider calls", async () => {
    for (const user of [randomUUID(), null])
      expect((await post(undefined, user)).status).toBe(
        user === null ? 401 : 404,
      );
    for (const body of [
      {},
      [],
      { reservation_id: "bad" },
      { reservation_id: reservationId, extra: 1 },
    ])
      expect((await post(body)).status).toBe(400);
    expect((await post({ reservation_id: randomUUID() })).status).toBe(404);
    expect(detailCount).toBe(0);
    expect(cancelCount).toBe(0);
    expect(await outbox()).toEqual([]);
  });
  it("rejects cancellation before checkout without changing the hold", async () => {
    const other = await payment(db.pool, "2000.00");
    const row = (
      await db.pool.query(
        "SELECT reservation_id::text,user_id::text FROM payments WHERE id=$1",
        [other],
      )
    ).rows[0];
    const reply = await post(
      { reservation_id: row.reservation_id },
      row.user_id,
    );
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("PAYMENT_NOT_READY");
    expect(detailCount).toBe(0);
  });
  it("returns static 502 for provider failure and never exposes the source error", async () => {
    failure = true;
    const reply = await post();
    expect(reply.status).toBe(502);
    expect(reply.body.error.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(JSON.stringify(reply.body)).not.toContain("private upstream data");
    expect((await snapshot()).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
  });
  it("does not register cancellation outside SePay mode", async () => {
    expect((await post(undefined, userId, mock)).status).toBe(404);
  });
});
