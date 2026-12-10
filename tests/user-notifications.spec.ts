import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { sign } from "jsonwebtoken";
import request from "supertest";
import "reflect-metadata";
import { validateConfig } from "../shared/libraries/runtime/src";
import { createGatewayApp } from "../gateway/src/app";

// Không cần Identity thật: Gateway chỉ ký/verify HS256, nên config tự dựng đủ
// cho JwtGuard và không đụng .env hay database nào.
const SECRET = "1".repeat(64);
const ISSUER = "lumasoa";
const AUDIENCE = "lumasoa-frontend";

function token(sub: string) {
  const iat = Math.floor(Date.now() / 1000);
  return sign(
    { sub, sid: randomUUID(), jti: randomUUID(), iat, exp: iat + 900 },
    SECRET,
    { algorithm: "HS256", issuer: ISSUER, audience: AUDIENCE },
  );
}

describe("GET/POST /api/users/me/notifications", () => {
  let server: Server;
  let seen: { method: string; url: string; headers: Record<string, unknown> }[];
  let upstream: string;

  async function gatewayWith(notificationUrl?: string) {
    const config = validateConfig(
      {
        JWT_SECRET: SECRET,
        JWT_ISSUER: ISSUER,
        JWT_AUDIENCE: AUDIENCE,
        IDENTITY_URL: "http://127.0.0.1:1",
      },
      "gateway",
    );
    const app = await createGatewayApp(
      config,
      undefined,
      undefined,
      notificationUrl,
    );
    await app.init();
    return app;
  }

  beforeAll(async () => {
    seen = [];
    server = createServer((req, res) => {
      seen.push({
        method: req.method!,
        url: req.url!,
        headers: req.headers,
      });
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          items: [],
          total: 0,
          unread: 0,
          echo: req.headers["x-user-id"] ?? null,
        }),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    upstream = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    seen = [];
  });

  test("rejects a request without a verified session and never reaches Notification", async () => {
    const app = await gatewayWith(upstream);
    const res = await request(app.getHttpServer()).get(
      "/api/users/me/notifications",
    );
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
    expect(seen).toHaveLength(0);
    await app.close();
  });

  test("takes the owner from the sub claim and forwards query and method", async () => {
    const app = await gatewayWith(upstream);
    const sub = randomUUID();
    const res = await request(app.getHttpServer())
      .get("/api/users/me/notifications")
      .query({ status: "SENT", unread: "1", limit: 5, offset: 10 })
      .set("authorization", "Bearer " + token(sub));
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(
      "/users/me/notifications?status=SENT&unread=1&limit=5&offset=10",
    );
    expect(seen[0].headers["x-user-id"]).toBe(sub);

    const read = await request(app.getHttpServer())
      .post("/api/users/me/notifications/read")
      .set("authorization", "Bearer " + token(sub));
    expect(read.status).toBe(200);
    expect(seen[1].method).toBe("POST");
    expect(seen[1].url).toBe("/users/me/notifications/read");
    expect(seen[1].headers["x-user-id"]).toBe(sub);
    // Monotone write: the Gateway must not demand an Idempotency-Key here.
    expect(seen[1].headers["idempotency-key"]).toBeUndefined();
    await app.close();
  });

  test("a client-supplied identity header cannot choose whose inbox is read", async () => {
    const app = await gatewayWith(upstream);
    const sub = randomUUID();
    const res = await request(app.getHttpServer())
      .get("/api/users/me/notifications")
      .set("authorization", "Bearer " + token(sub))
      .set("x-user-id", randomUUID());
    expect(res.status).toBe(200);
    expect(seen[0].headers["x-user-id"]).toBe(sub);
    await app.close();
  });

  test("answers 503 when NOTIFICATION_URL is not configured", async () => {
    const app = await gatewayWith(undefined);
    const res = await request(app.getHttpServer())
      .get("/api/users/me/notifications")
      .set("authorization", "Bearer " + token(randomUUID()));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("SERVICE_UNAVAILABLE");
    await app.close();
  });
});
