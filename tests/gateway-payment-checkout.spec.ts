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

// Payment checkout and cancellation require JWT; X-User-Id comes from the verified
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
  let upstreamStatus: number;
  let upstreamBody: Record<string, unknown> | undefined;
  let upstreamDelayMs: number;
  let seen: {
    method: string;
    url: string;
    headers: Record<string, unknown>;
    body: string;
  }[];

  async function gatewayWith(paymentUrl?: string, timeoutMs = 3000) {
    const app = await createGatewayApp(
      validateConfig(
        {
          JWT_SECRET: SECRET,
          JWT_ISSUER: ISSUER,
          JWT_AUDIENCE: AUDIENCE,
          IDENTITY_URL: "http://127.0.0.1:1",
          UPSTREAM_TIMEOUT_MS: String(timeoutMs),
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
        res.statusCode = upstreamStatus;
        const response = JSON.stringify(
          upstreamBody ?? { provider: "sepay", echo: req.headers["x-user-id"] },
        );
        if (upstreamDelayMs)
          setTimeout(() => res.end(response), upstreamDelayMs);
        else res.end(response);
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
    upstreamStatus = 200;
    upstreamBody = undefined;
    upstreamDelayMs = 0;
  });

  describe("POST /api/payments/cancel", () => {
    it("forwards cancellation with verified identity instead of spoofed headers", async () => {
      const app = await gatewayWith(upstream);
      const sub = randomUUID();
      const reservation_id = randomUUID();
      const authorization = "Bearer " + token(sub);
      try {
        const res = await request(app.getHttpServer())
          .post("/api/payments/cancel")
          .set("authorization", authorization)
          .set("x-user-id", randomUUID())
          .set("x-user-email", "spoofed@example.test")
          .set("x-session-id", "spoofed-session")
          .send({ reservation_id });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ provider: "sepay", echo: sub });
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({
          method: "POST",
          url: "/internal/payments/cancel",
          body: JSON.stringify({ reservation_id }),
          headers: {
            "x-user-id": sub,
            "x-user-email": "buyer@example.test",
            authorization,
          },
        });
        expect(seen[0].headers["x-session-id"]).toEqual(expect.any(String));
        expect(seen[0].headers["x-session-id"]).not.toBe("spoofed-session");
        expect(seen[0].headers["x-request-id"]).toBe(
          res.headers["x-request-id"],
        );
      } finally {
        await app.close();
      }
    });

    it("rejects anonymous cancellation without reaching Payment", async () => {
      const app = await gatewayWith(upstream);
      try {
        const res = await request(app.getHttpServer())
          .post("/api/payments/cancel")
          .send({ reservation_id: randomUUID() });
        expect(res.status).toBe(401);
        expect(seen).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it("answers 503 for cancellation when PAYMENT_URL is not configured", async () => {
      const app = await gatewayWith(undefined);
      try {
        const res = await request(app.getHttpServer())
          .post("/api/payments/cancel")
          .set("authorization", "Bearer " + token(randomUUID()))
          .send({ reservation_id: randomUUID() });
        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe("SERVICE_UNAVAILABLE");
        expect(seen).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it("propagates Payment's 202 PROCESSING response unchanged", async () => {
      upstreamStatus = 202;
      upstreamBody = { status: "PROCESSING", reservation_id: randomUUID() };
      const app = await gatewayWith(upstream);
      try {
        const res = await request(app.getHttpServer())
          .post("/api/payments/cancel")
          .set("authorization", "Bearer " + token(randomUUID()))
          .send({ reservation_id: upstreamBody.reservation_id });
        expect(res.status).toBe(202);
        expect(res.body).toEqual(upstreamBody);
        expect(seen).toHaveLength(1);
      } finally {
        await app.close();
      }
    });

    it("allows delayed cancellation beyond config timeout while checkout still times out", async () => {
      upstreamDelayMs = 300;
      const app = await gatewayWith(upstream, 100);
      const authorization = "Bearer " + token(randomUUID());
      try {
        const cancelled = await request(app.getHttpServer())
          .post("/api/payments/cancel")
          .set("authorization", authorization)
          .send({ reservation_id: randomUUID() });
        expect(cancelled.status).toBe(200);
        const checkout = await request(app.getHttpServer())
          .post("/api/payments/checkout")
          .set("authorization", authorization)
          .send({ reservation_id: randomUUID() });
        expect(checkout.status).toBe(504);
        expect(checkout.body.error.code).toBe("UPSTREAM_TIMEOUT");
        expect(seen.map(({ url }) => url)).toEqual([
          "/internal/payments/cancel",
          "/internal/payments/checkout",
        ]);
      } finally {
        await app.close();
      }
    });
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

  it("documents cancellation as a JWT command with uncertain and failure responses", () => {
    const contract = JSON.parse(
      readFileSync(
        resolve("shared/contracts/http/gateway.openapi.json"),
        "utf8",
      ),
    );
    const operation = contract.paths["/api/payments/cancel"]?.post;
    expect(operation).toBeDefined();
    expect(operation.security).toEqual([{ bearerAuth: [] }]);
    expect(Object.keys(operation.responses).sort()).toEqual(
      ["200", "202", "400", "401", "404", "409", "502", "503", "504"].sort(),
    );
    expect(
      operation.responses["202"].content["application/json"].schema.$ref,
    ).toBe("#/components/schemas/PaymentCancellationResponse");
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
