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
import { eventLockKey } from "../services/payment-service/src/infrastructure/event-lock";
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
  const unopened = async () => {
    await db.pool.query(
      "UPDATE payments SET provider='mock',provider_order_ref=NULL,checkout_started_at=NULL,settlement_due_at=NULL WHERE id=$1",
      [id],
    );
  };
  it("cancels before checkout atomically, repeats without duplicate outbox, and prevents a later form", async () => {
    await unopened();
    const replies = await Promise.all([post(), post(), post()]);
    expect(replies.map((x) => x.status)).toEqual([200, 200, 200]);
    expect(await snapshot()).toEqual({
      status: "FAILED",
      failure_reason: "PROVIDER_CANCELLED",
      closed: true,
    });
    expect(await outbox()).toHaveLength(1);
    expect((await outbox())[0].event_type).toBe("PaymentFailed");
    expect(detailCount).toBe(0);
    expect(cancelCount).toBe(0);
    expect(await repository.startCheckout(reservationId, userId)).toEqual({
      kind: "FINAL",
      status: "FAILED",
    });
    expect(
      (
        await db.pool.query(
          "SELECT provider_order_ref,checkout_started_at FROM payments WHERE id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ provider_order_ref: null, checkout_started_at: null });
  });
  it("preserves event-cancellation precedence and emits no PaymentFailed", async () => {
    await unopened();
    await db.pool.query(
      "INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at) SELECT event_id,organization_id,'test cancellation',clock_timestamp() FROM payments WHERE id=$1",
      [id],
    );
    expect((await post()).status).toBe(200);
    expect((await snapshot()).failure_reason).toBe("EVENT_CANCELLED");
    expect(await outbox()).toEqual([]);
  });
  it("rolls failure and closure back if the outbox cannot be inserted", async () => {
    await unopened();
    await db.pool.query(
      "ALTER TABLE outbox_events ADD CONSTRAINT reject_test_failure CHECK (event_type <> 'PaymentFailed')",
    );
    try {
      expect((await post()).status).toBe(500);
      expect(await snapshot()).toEqual({
        status: "PENDING",
        failure_reason: null,
        closed: false,
      });
      expect(await outbox()).toEqual([]);
    } finally {
      await db.pool.query(
        "ALTER TABLE outbox_events DROP CONSTRAINT reject_test_failure",
      );
    }
  });
  it("treats a started checkout without an invoice as unresolved, never local closure", async () => {
    await db.pool.query(
      "UPDATE payments SET provider='mock',provider_order_ref=NULL WHERE id=$1",
      [id],
    );
    expect((await post()).status).toBe(202);
    expect((await snapshot()).status).toBe("PENDING");
    expect((await snapshot()).closed).toBe(false);
    expect(await outbox()).toEqual([]);
    expect(detailCount).toBe(0);
  });
  it("keeps an invoice-only checkout on the provider path", async () => {
    await db.pool.query(
      "UPDATE payments SET checkout_started_at=NULL WHERE id=$1",
      [id],
    );
    expect(await repository.cancelBeforeCheckout(id, userId)).toBe(
      "CHECKOUT_STARTED",
    );
    remote = "MISSING";
    expect((await post()).status).toBe(202);
    expect(detailCount).toBe(1);
    expect((await snapshot()).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
  });
  it("rechecks checkout markers after waiting for the event lock", async () => {
    await unopened();
    const row = (
      await db.pool.query("SELECT event_id::text FROM payments WHERE id=$1", [
        id,
      ])
    ).rows[0];
    const blocker = await db.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      eventLockKey(row.event_id).toString(),
    ]);
    const cancellation = repository.cancelBeforeCheckout(id, userId);
    try {
      const deadline = Date.now() + 5000;
      for (;;) {
        const waiting = await db.pool.query(
          "SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'",
        );
        if (waiting.rows[0].n > 0) break;
        if (Date.now() > deadline)
          throw new Error("cancel did not wait for event lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect((await repository.startCheckout(reservationId, userId)).kind).toBe(
        "READY",
      );
      await blocker.query("COMMIT");
      expect(await cancellation).toBe("CHECKOUT_STARTED");
      remote = "MISSING";
      expect((await post()).status).toBe(202);
      expect((await snapshot()).status).toBe("PENDING");
      expect(await outbox()).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await cancellation;
    }
  });
  it("rechecks owner under the row lock after the initial owner-scoped lookup", async () => {
    await unopened();
    const row = (
      await db.pool.query("SELECT event_id::text FROM payments WHERE id=$1", [
        id,
      ])
    ).rows[0];
    const blocker = await db.pool.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      eventLockKey(row.event_id).toString(),
    ]);
    const cancellation = repository.cancelBeforeCheckout(id, userId);
    try {
      const deadline = Date.now() + 5000;
      for (;;) {
        const waiting = await db.pool.query(
          "SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'",
        );
        if (waiting.rows[0].n > 0) break;
        if (Date.now() > deadline)
          throw new Error("cancel did not wait for event lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await db.pool.query("UPDATE payments SET user_id=$2 WHERE id=$1", [
        id,
        randomUUID(),
      ]);
      await blocker.query("COMMIT");
      expect(await cancellation).toBe("NOT_FOUND");
      expect((await snapshot()).status).toBe("PENDING");
      expect((await snapshot()).closed).toBe(false);
      expect(await outbox()).toEqual([]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await cancellation;
    }
  });
  it("guards the local operation itself against foreign owners, malformed IDs and captures", async () => {
    await unopened();
    expect(await repository.cancelBeforeCheckout(id, randomUUID())).toBe(
      "NOT_FOUND",
    );
    expect(await repository.cancelBeforeCheckout("bad", userId)).toBe(
      "NOT_FOUND",
    );
    expect(await repository.cancelBeforeCheckout(id, "bad")).toBe("NOT_FOUND");
    await db.pool.query(
      "INSERT INTO provider_captures(transaction_id,payment_id,amount,currency,received_at) VALUES('existing-receipt',$1,2000,'VND',clock_timestamp())",
      [id],
    );
    expect(await repository.cancelBeforeCheckout(id, userId)).toBe(
      "NOT_PENDING",
    );
    expect((await snapshot()).status).toBe("PENDING");
    expect(await outbox()).toEqual([]);
  });
  it("keeps an already-failed reason and does not mutate a repeated local closure", async () => {
    await unopened();
    await db.pool.query(
      "UPDATE payments SET status='FAILED',failure_reason='PAYMENT_EXPIRED' WHERE id=$1",
      [id],
    );
    expect((await post()).status).toBe(200);
    const before = (
      await db.pool.query(
        "SELECT updated_at,provider_closed_at FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
    expect((await post()).status).toBe(200);
    expect((await snapshot()).failure_reason).toBe("PAYMENT_EXPIRED");
    expect(
      (
        await db.pool.query(
          "SELECT updated_at,provider_closed_at FROM payments WHERE id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual(before);
    expect(await outbox()).toEqual([]);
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
