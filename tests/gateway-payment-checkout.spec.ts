import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sign } from "jsonwebtoken";
import request from "supertest";
import "reflect-metadata";
import { validateConfig } from "../shared/libraries/runtime/src";
import { createGatewayApp } from "../gateway/src/app";
import { loadUpstreamUrl } from "../gateway/src/routes/events.controller";

// PAY-23 / ADR-0012 DEC-35: POST /api/payments/checkout is the only Payment
// route the Gateway exposes. JWT required; X-User-Id comes from the verified
// sub claim, never from the client; the body is forwarded unchanged.
const SECRET = "2".repeat(64);
const ISSUER = "lumasoa";
const AUDIENCE = "lumasoa-frontend";

function token(sub: string) {
  const iat = Math.floor(Date.now() / 1000);
  return sign(
    {
      sub,
      email: "buyer@example.test",
      sid: randomUUID(),
      jti: randomUUID(),
      iat,
      exp: iat + 900,
    },
    SECRET,
    { algorithm: "HS256", issuer: ISSUER, audience: AUDIENCE },
  );
}

describe("PAY-23 Gateway POST /api/payments/checkout", () => {
  let server: Server;
  let upstream: string;
  let seen: {
    method: string;
    url: string;
    headers: Record<string, unknown>;
    body: string;
  }[];

  async function gatewayWith(paymentUrl?: string) {
    const app = await createGatewayApp(
      validateConfig(
        {
          JWT_SECRET: SECRET,
          JWT_ISSUER: ISSUER,
          JWT_AUDIENCE: AUDIENCE,
          IDENTITY_URL: "http://127.0.0.1:1",
        },
        "gateway",
      ),
      undefined,
      undefined,
      undefined,
      paymentUrl,
    );
    await app.init();
    return app;
  }

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({
          method: req.method!,
          url: req.url!,
          headers: req.headers,
          body,
        });
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({ provider: "sepay", echo: req.headers["x-user-id"] }),
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    upstream = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });
  beforeEach(() => {
    seen = [];
  });

  it("forwards the buyer's checkout to Payment's internal route as the verified user", async () => {
    const app = await gatewayWith(upstream);
    const sub = randomUUID();
    const reservation_id = randomUUID();
    try {
      const res = await request(app.getHttpServer())
        .post("/api/payments/checkout")
        .set("authorization", "Bearer " + token(sub))
        .set("x-user-id", randomUUID())
        .send({ reservation_id });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ provider: "sepay", echo: sub });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        method: "POST",
        url: "/internal/payments/checkout",
        body: JSON.stringify({ reservation_id }),
      });
      expect(seen[0].headers["x-user-id"]).toBe(sub);
    } finally {
      await app.close();
    }
  });

  it("rejects an anonymous call without reaching Payment", async () => {
    const app = await gatewayWith(upstream);
    try {
      const res = await request(app.getHttpServer())
        .post("/api/payments/checkout")
        .send({ reservation_id: randomUUID() });
      expect(res.status).toBe(401);
      expect(seen).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("answers 503 when PAYMENT_URL is not configured", async () => {
    const app = await gatewayWith(undefined);
    try {
      const res = await request(app.getHttpServer())
        .post("/api/payments/checkout")
        .set("authorization", "Bearer " + token(randomUUID()))
        .send({ reservation_id: randomUUID() });
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("SERVICE_UNAVAILABLE");
    } finally {
      await app.close();
    }
  });

  it("validates PAYMENT_URL like the other upstreams", () => {
    expect(
      loadUpstreamUrl(
        { PAYMENT_URL: "http://payment-service:8080" },
        "PAYMENT_URL",
      ),
    ).toBe("http://payment-service:8080");
    expect(loadUpstreamUrl({}, "PAYMENT_URL")).toBeUndefined();
    expect(() =>
      loadUpstreamUrl(
        { PAYMENT_URL: "http://u:p@payment-service:8080" },
        "PAYMENT_URL",
      ),
    ).toThrow("Invalid PAYMENT_URL");
  });

  it("is in the Gateway contract with JWT security and the Payment response schema", () => {
    const contract = JSON.parse(
      readFileSync(
        resolve("shared/contracts/http/gateway.openapi.json"),
        "utf8",
      ),
    );
    const operation = contract.paths["/api/payments/checkout"]?.post;
    expect(operation).toBeDefined();
    expect(operation.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys(operation.responses).sort()).toEqual(
      ["200", "400", "401", "404", "409", "503"].sort(),
    );
  });
});
