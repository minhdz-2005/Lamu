import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { createEventApp } from "../services/event-service/src/app";
import type { EventConfig } from "../services/event-service/src/config";
import type { Database } from "../services/event-service/src/infrastructure/database";

// HTTP boundary without a database: every case below must be decided before
// the first query, so the fake database throws if it is touched.
const user = "22222222-2222-4222-8222-222222222222";
const org = "11111111-1111-4111-8111-111111111111";
const body = {
  organization_id: org,
  title: "Hội thảo",
  slug: "hoi-thao",
  description: "Mô tả",
  starts_at: "2026-12-20T09:00:00+07:00",
  ends_at: "2026-12-20T17:00:00+07:00",
  venue: {},
};
const allowed = { $disconnect: async () => {}, $queryRawUnsafe: async () => 1 };
const dataAccess = ["event", "outboxEvent", "idempotencyKey", "$transaction"];
const untouched = new Proxy(allowed, {
  get(target, prop) {
    if (prop in target) return target[prop as keyof typeof target];
    // Nest probes providers for lifecycle hooks; only data access is an error.
    if (dataAccess.includes(String(prop))) throw new Error(`database touched: ${String(prop)}`);
    return undefined;
  },
}) as unknown as Database;
const config = (appEnv: string): EventConfig => ({
  port: 0,
  databaseUrl: "postgresql://unused:unused@localhost:5432/event_db",
  identityUrl: "",
  timeoutMs: 1000,
  appEnv,
  rateLimit: 1000,
  authorizer: "local",
});

describe("Event Service HTTP boundary", () => {
  let app: INestApplication;
  let prod: INestApplication;
  beforeAll(async () => {
    app = await createEventApp(config("local"), untouched);
    prod = await createEventApp(config("production"), untouched);
    await app.init();
    await prod.init();
  });
  afterAll(async () => {
    await app.close();
    await prod.close();
  });
  const api = () => request(app.getHttpServer());
  const code = (res: request.Response) => res.body.error?.code;

  it("health and readiness", async () => {
    await api().get("/healthz").expect(200, { status: "OK" });
    await api().get("/readyz").expect(200);
  });

  it("protected routes need exactly one UUID X-User-Id (401)", async () => {
    const missing = await api().post("/events").send(body).expect(401);
    expect(code(missing)).toBe("UNAUTHENTICATED");
    await api().get(`/organizations/${org}/events`).set("X-User-Id", "abc").expect(401);
  });

  it("body, unknown fields and time offsets are validated (400)", async () => {
    const res = await api()
      .post("/events")
      .set("X-User-Id", user)
      .set("Idempotency-Key", "k1")
      .send({ ...body, status: "PUBLISHED" })
      .expect(400);
    expect(code(res)).toBe("VALIDATION_FAILED");
    await api()
      .post("/events")
      .set("X-User-Id", user)
      .set("Idempotency-Key", "k1")
      .send({ ...body, starts_at: "2026-12-20T09:00:00" })
      .expect(400);
  });

  it("POST without a valid Idempotency-Key is rejected before any work", async () => {
    const res = await api().post("/events").set("X-User-Id", user).send(body).expect(400);
    expect(code(res)).toBe("IDEMPOTENCY_KEY_REQUIRED");
    await api()
      .post("/events")
      .set("X-User-Id", user)
      .set("Idempotency-Key", "has space")
      .send(body)
      .expect(400);
  });

  it("PATCH needs a numeric If-Match", async () => {
    const id = "44444444-4444-4444-8444-444444444444";
    await api().patch(`/events/${id}`).set("X-User-Id", user).send({ title: "x" }).expect(400);
    await api()
      .patch(`/events/${id}`)
      .set("X-User-Id", user)
      .set("If-Match", "abc")
      .send({ title: "x" })
      .expect(400);
  });

  it("malformed ids and slugs answer 404 like unknown ones", async () => {
    await api().get("/events/abc").set("X-User-Id", user).expect(404);
    await api().get("/organizations/abc/events").set("X-User-Id", user).expect(404);
    await api().get("/public/events/A_B").expect(404);
  });

  it("query parameters are whitelisted and bounded", async () => {
    await api().get(`/organizations/${org}/events?page=1`).set("X-User-Id", user).expect(400);
    await api().get(`/organizations/${org}/events?limit=101`).set("X-User-Id", user).expect(400);
    await api().get("/public/events?status=DRAFT").expect(400);
    await api().get("/public/events?from=2026-12-01T00:00:00").expect(400);
  });

  it("internal D09 context rejects a malformed id with 400 (service caller)", async () => {
    const res = await api().get("/internal/events/abc/authorization-context").expect(400);
    expect(code(res)).toBe("VALIDATION_FAILED");
  });

  it("authorization is fail-closed outside APP_ENV=local (503, no DB access)", async () => {
    const res = await request(prod.getHttpServer())
      .post("/events")
      .set("X-User-Id", user)
      .set("Idempotency-Key", "k2")
      .send(body)
      .expect(503);
    expect(code(res)).toBe("SERVICE_UNAVAILABLE");
    expect(res.body.error.request_id).toEqual(expect.any(String));
  });
});
