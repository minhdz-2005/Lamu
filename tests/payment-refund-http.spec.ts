import "reflect-metadata";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import request from "supertest";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { Pool } from "pg";
import type { INestApplication } from "@nestjs/common";
import { createPaymentApp } from "../services/payment-service/src/app";
import { paymentConfig } from "../services/payment-service/src/config";
import {
  AuthorizationUnavailableError,
  type RefundAuthorization,
  type RefundAuthorizer,
} from "../services/payment-service/src/application/ops-refund";
import {
  isolatedDatabase,
  payment,
  prisma,
  snapshot,
} from "./payment-database-helpers";

// PAY-16 POST /internal/payments/{paymentId}/refund on a real Nest app and a
// real PostgreSQL. Identity is asked before any lock is taken (BR-RBAC-01,
// BR-INV: no HTTP while holding locks); a deny or an Identity fault changes
// nothing (TC-PAY-17/18).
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

class FakeAuthorizer implements RefundAuthorizer {
  calls: RefundAuthorization[] = [];
  answer: boolean | "FAULT" = true;
  during: (() => Promise<void>) | undefined;
  async authorizeRefund(ask: RefundAuthorization) {
    this.calls.push(ask);
    await this.during?.();
    if (this.answer === "FAULT") throw new AuthorizationUnavailableError();
    return this.answer;
  }
}

describe("PAY-16 internal refund API on a real app and PostgreSQL", () => {
  const db = isolatedDatabase();
  const authorizer = new FakeAuthorizer();
  let app: INestApplication;

  const post = (id: string, body?: unknown, actor: string | null = ACTOR) => {
    let call = request(app.getHttpServer()).post(
      `/internal/payments/${id}/refund`,
    );
    if (actor !== null) call = call.set("x-user-id", actor);
    return body === undefined ? call : call.send(body as object);
  };
  async function settled(amount = "100.00", status = "SUCCEEDED") {
    const id = await payment(db.pool, amount);
    await db.pool.query(
      "UPDATE payments SET status=$2, failure_reason=$3 WHERE id=$1",
      [id, status, status === "FAILED" ? "MOCK_DECLINED" : null],
    );
    return id;
  }
  const owner = async (id: string) =>
    (
      await db.pool.query(
        "SELECT event_id::text, organization_id::text FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
  const refunds = async (id: string) =>
    (
      await db.pool.query(
        `SELECT id::text, amount::text, status, reason, actor_user_id::text
         FROM refunds WHERE payment_id=$1 ORDER BY created_at, id`,
        [id],
      )
    ).rows;
  const outbox = async () =>
    (
      await db.pool.query(
        "SELECT event_type, payload->'payload'->>'amount' AS amount FROM outbox_events ORDER BY id",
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
    authorizer.during = undefined;
  });
  afterAll(async () => {
    await app?.close();
    await db.close();
  });

  it("refunds the full remaining amount when amount is omitted, after an EVENT-scope check", async () => {
    const id = await settled("150000.00");
    await db.pool.query(
      "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,'50000.00','SUCCEEDED','fixture')",
      [id],
    );
    const requestId = randomUUID();
    const response = await post(id, {}).set("x-request-id", requestId);
    expect(response.status).toBe(200);
    expect(refundResponse(response.body)).toBe(true);
    const rows = await refunds(id);
    expect(response.body).toEqual({
      refund_id: rows[1].id,
      payment_id: id,
      status: "SUCCEEDED",
      amount: "100000.00",
      currency: "VND",
    });
    expect(rows[1]).toMatchObject({
      amount: "100000.00",
      reason: "OPS_REFUND",
      actor_user_id: ACTOR,
    });
    expect(await outbox()).toEqual([
      { event_type: "RefundCompleted", amount: "100000.00" },
    ]);
    const { event_id, organization_id } = await owner(id);
    expect(authorizer.calls).toEqual([
      {
        actorUserId: ACTOR,
        eventId: event_id,
        organizationId: organization_id,
        requestId,
      },
    ]);
  });

  it("refunds an explicit partial amount with the given reason", async () => {
    const id = await settled("100.00");
    const response = await post(id, { amount: "30.00", reason: "Khách đổi ý" });
    expect(response.status).toBe(200);
    expect(response.body.amount).toBe("30.00");
    expect(await refunds(id)).toEqual([
      expect.objectContaining({
        amount: "30.00",
        reason: "Khách đổi ý",
        actor_user_id: ACTOR,
      }),
    ]);
  });

  it("accepts a request with no body as a full refund", async () => {
    const id = await settled("100.00");
    const response = await post(id);
    expect(response.status).toBe(200);
    expect(response.body.amount).toBe("100.00");
  });

  it("asks Identity while no lock is held on the payment or its event", async () => {
    const id = await settled("100.00");
    const probe = new Pool({ connectionString: db.url, max: 1 });
    let checked = false;
    authorizer.during = async () => {
      const client = await probe.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT id FROM payments WHERE id=$1 FOR UPDATE NOWAIT",
          [id],
        );
        const held = await client.query(
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND granted",
        );
        expect(held.rows[0].n).toBe(0);
        checked = true;
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    try {
      expect((await post(id, {})).status).toBe(200);
      expect(checked).toBe(true);
    } finally {
      await probe.end();
    }
  });

  it("answers 403 and changes nothing when Identity denies (TC-PAY-17)", async () => {
    const id = await settled("100.00");
    authorizer.answer = false;
    const before = await snapshot(db.pool);
    expectError(await post(id, {}), 403, "FORBIDDEN");
    expect(await snapshot(db.pool)).toEqual(before);
  });

  it("answers 502 and changes nothing when Identity fails (TC-PAY-18)", async () => {
    const id = await settled("100.00");
    authorizer.answer = "FAULT";
    const before = await snapshot(db.pool);
    const response = await post(id, {});
    expectError(response, 502, "UPSTREAM_UNAVAILABLE");
    expect(JSON.stringify(response.body)).not.toContain("Error");
    expect(await snapshot(db.pool)).toEqual(before);
  });

  it("answers 409 when the amount exceeds the remaining balance (TC-PAY-14)", async () => {
    const id = await settled("100.00");
    await db.pool.query(
      "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,'30.00','SUCCEEDED','fixture')",
      [id],
    );
    const before = await snapshot(db.pool);
    expectError(await post(id, { amount: "71.00" }), 409, "CONFLICT");
    expect(await snapshot(db.pool)).toEqual(before);
    expect((await post(id, { amount: "70.00" })).status).toBe(200);
  });

  it.each(["PENDING", "FAILED"])(
    "answers 409 for a %s payment (TC-PAY-15)",
    async (status) => {
      const id = await settled("100.00", status);
      const before = await snapshot(db.pool);
      expectError(await post(id, {}), 409, "CONFLICT");
      expect(await snapshot(db.pool)).toEqual(before);
    },
  );

  it("answers 409 when nothing is left to refund", async () => {
    const id = await settled("100.00");
    expect((await post(id, {})).status).toBe(200);
    expectError(await post(id, {}), 409, "CONFLICT");
    expect(await refunds(id)).toHaveLength(1);
  });

  it("answers 404 for an unknown payment without asking Identity", async () => {
    expectError(await post(randomUUID(), {}), 404, "NOT_FOUND");
    expect(authorizer.calls).toEqual([]);
  });

  it.each([
    ["no X-User-Id", null],
    ["a malformed X-User-Id", "not-a-uuid"],
  ])("answers 401 for %s without asking Identity", async (_name, actor) => {
    const id = await settled("100.00");
    expectError(await post(id, {}, actor), 401, "UNAUTHENTICATED");
    expect(authorizer.calls).toEqual([]);
    expect(await refunds(id)).toEqual([]);
  });

  it("answers 401 for a duplicated X-User-Id", async () => {
    const id = await settled("100.00");
    // Two X-User-Id header lines on the wire (header smuggling attempt).
    const server = app.getHttpServer() as Server;
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { status, body } = await new Promise<{
        status: number;
        body: { error: { code: string } };
      }>((done, fail) => {
        const call = httpRequest(
          {
            host: "127.0.0.1",
            port: (server.address() as AddressInfo).port,
            method: "POST",
            path: `/internal/payments/${id}/refund`,
            headers: {
              "content-type": "application/json",
              "x-user-id": [ACTOR, randomUUID()],
            },
          },
          (res) => {
            let text = "";
            res.on("data", (chunk) => (text += chunk));
            res.on("end", () =>
              done({ status: res.statusCode!, body: JSON.parse(text) }),
            );
          },
        );
        call.on("error", fail);
        call.end("{}");
      });
      expect(status).toBe(401);
      expect(body.error.code).toBe("UNAUTHENTICATED");
    } finally {
      await new Promise((done) => server.close(done));
    }
    expect(authorizer.calls).toEqual([]);
  });

  it.each([
    ["an amount without decimals", { amount: "1" }],
    ["a zero amount", { amount: "0.00" }],
    ["a numeric amount", { amount: 10 }],
    ["an unknown property", { amount: "1.00", note: "x" }],
    ["an empty reason", { reason: "" }],
    ["a 301-character reason", { reason: "á".repeat(301) }],
    ["a numeric reason", { reason: 5 }],
    ["an array body", [{ amount: "1.00" }]],
  ])("answers 400 for %s without asking Identity", async (_name, body) => {
    const id = await settled("100.00");
    expectError(await post(id, body), 400, "VALIDATION_FAILED");
    expect(authorizer.calls).toEqual([]);
    expect(await refunds(id)).toEqual([]);
  });

  it("answers 400 for a malformed payment ID", async () => {
    expectError(await post("not-a-uuid", {}), 400, "VALIDATION_FAILED");
    expect(authorizer.calls).toEqual([]);
  });

  it("accepts a 300-character Vietnamese reason", async () => {
    const id = await settled("100.00");
    const reason = "á".repeat(300);
    expect((await post(id, { reason })).status).toBe(200);
    expect((await refunds(id))[0].reason).toBe(reason);
  });

  it("a retried partial refund is a second refund, never above the total; reconcile by lookup (TC-PAY-40)", async () => {
    const id = await settled("100.00");
    // The first response is lost by the caller; it simply sends it again.
    expect((await post(id, { amount: "40.00" })).status).toBe(200);
    expect((await post(id, { amount: "40.00" })).status).toBe(200);
    const lookup = await request(app.getHttpServer()).get(
      `/internal/payments/${id}`,
    );
    expect(lookup.body.refunded_amount).toBe("80.00");
    expectError(await post(id, { amount: "40.00" }), 409, "CONFLICT");
    expect((await refunds(id)).map((row) => row.amount)).toEqual([
      "40.00",
      "40.00",
    ]);
  });
});

// The default wiring talks to Identity over HTTP (IDENTITY_URL,
// PAYMENT_IDENTITY_TIMEOUT_MS). A local stand-in plays Identity.
describe("PAY-16 refund API with the real Identity adapter", () => {
  const db = isolatedDatabase();
  let app: INestApplication;
  let identity: Server;
  let mode: "allow" | "deny" | "error" | "hang" = "allow";
  const asked: unknown[] = [];

  beforeAll(async () => {
    identity = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        asked.push({
          url: req.url,
          method: req.method,
          body: JSON.parse(body),
        });
        if (mode === "hang") return;
        if (mode === "error") return res.writeHead(500).end();
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            allowed: mode === "allow",
            reason: mode === "allow" ? "ALLOWED" : "PERMISSION_DENIED",
          }),
        );
      });
    });
    await new Promise<void>((done) => identity.listen(0, "127.0.0.1", done));
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
    app = await createPaymentApp(
      paymentConfig({
        DATABASE_URL: db.url,
        RABBITMQ_URL: "amqp://127.0.0.1:1",
        IDENTITY_URL: `http://127.0.0.1:${(identity.address() as AddressInfo).port}`,
        PAYMENT_IDENTITY_TIMEOUT_MS: "200",
        PAYMENT_SIMULATE_HMAC_SECRET: randomBytes(32).toString("hex"),
      }),
      { check: async () => true, close: async () => undefined },
    );
    await app.init();
  }, 60000);
  afterAll(async () => {
    await app?.close();
    identity.closeAllConnections();
    await new Promise((done) => identity.close(done));
    await db.close();
  });

  const settled = async () => {
    const id = await payment(db.pool, "100.00");
    await db.pool.query("UPDATE payments SET status='SUCCEEDED' WHERE id=$1", [
      id,
    ]);
    return id;
  };
  const refundCount = async () =>
    Number((await db.pool.query("SELECT count(*) FROM refunds")).rows[0].count);
  const post = (id: string) =>
    request(app.getHttpServer())
      .post(`/internal/payments/${id}/refund`)
      .set("x-user-id", ACTOR)
      .send({});

  it("refunds when Identity allows the EVENT-scope check", async () => {
    const id = await settled();
    mode = "allow";
    asked.length = 0;
    expect((await post(id)).status).toBe(200);
    const row = (
      await db.pool.query(
        "SELECT event_id::text, organization_id::text FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];
    expect(asked).toEqual([
      {
        url: "/internal/authorization/check",
        method: "POST",
        body: {
          user_id: ACTOR,
          organization_id: row.organization_id,
          resource_type: "EVENT",
          resource_id: row.event_id,
          permission: "payment.refund",
        },
      },
    ]);
  });

  it.each([
    ["deny", 403, "FORBIDDEN"],
    ["error", 502, "UPSTREAM_UNAVAILABLE"],
    ["hang", 502, "UPSTREAM_UNAVAILABLE"],
  ] as const)(
    "maps an Identity %s to %s without a refund",
    async (next, status, code) => {
      const id = await settled();
      const before = await refundCount();
      mode = next;
      const response = await post(id);
      expect(response.status).toBe(status);
      expect(response.body.error.code).toBe(code);
      expect(await refundCount()).toBe(before);
    },
  );
});
