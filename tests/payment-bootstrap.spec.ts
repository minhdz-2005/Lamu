import "reflect-metadata";
import { createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { createPaymentApp } from "../services/payment-service/src/app";
import { paymentConfig } from "../services/payment-service/src/config";

const config = () =>
  paymentConfig({
    DATABASE_URL: "postgresql://host/payment_test",
    RABBITMQ_URL: "amqp://host",
    IDENTITY_URL: "http://identity-service:8080",
    PAYMENT_SIMULATE_HMAC_SECRET: "fixture-hmac-value-".repeat(3),
  });

describe("PAY-02 real Nest HTTP boundary", () => {
  let app: INestApplication;
  let ready: jest.Mock;
  let close: jest.Mock;
  beforeEach(async () => {
    ready = jest.fn().mockResolvedValue(true);
    close = jest.fn().mockResolvedValue(undefined);
    app = await createPaymentApp(config(), { check: ready, close });
    await app.init();
  });
  afterEach(async () => {
    await app.close();
  });
  it("exposes liveness without consulting dependencies", async () => {
    ready.mockRejectedValue(new Error("fixture-secret"));
    const res = await request(app.getHttpServer()).get("/healthz").expect(200);
    expect(res.body).toEqual({ status: "OK" });
    expect(ready).not.toHaveBeenCalled();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("reports ready only when the dependency probe succeeds", async () => {
    await request(app.getHttpServer())
      .get("/readyz")
      .expect(200, { status: "OK" });
    expect(ready).toHaveBeenCalledTimes(1);
  });
  it.each([false, "throw"])(
    "maps dependency failure %s to sanitized canonical503",
    async (failure) => {
      if (failure === "throw")
        ready.mockRejectedValue(
          new Error("postgresql://secret:credential@private/db"),
        );
      else ready.mockResolvedValue(false);
      const id = "10000000-0000-4000-8000-000000000001";
      const res = await request(app.getHttpServer())
        .get("/readyz")
        .set("X-Request-Id", id)
        .expect(503);
      expect(res.body).toEqual({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Payment dependencies unavailable",
          request_id: id,
        },
      });
      expect(JSON.stringify(res.body)).not.toMatch(
        /credential|postgresql|stack/,
      );
    },
  );
  it("registers no business endpoint beyond the PAY-11/12 internal ones", async () => {
    // PAY-12 registers GET /internal/payments/{id}; a malformed id is rejected
    // before any database access.
    await request(app.getHttpServer())
      .get("/internal/payments/not-a-uuid")
      .expect(400);
    await request(app.getHttpServer())
      .post("/internal/payments")
      .send({ amount: "10.00" })
      .expect(404);
    await request(app.getHttpServer()).get("/internal/payments").expect(404);
    await request(app.getHttpServer())
      .delete("/internal/payments/10000000-0000-4000-8000-000000000001")
      .expect(404);
  });
  it("releases owned dependencies on shutdown", async () => {
    await app.close();
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("applies shared rate limiting and canonical429", async () => {
    await app.close();
    app = await createPaymentApp(
      { ...config(), rateLimit: 1 },
      { check: ready, close },
    );
    await app.init();
    await request(app.getHttpServer()).get("/healthz").expect(200);
    const res = await request(app.getHttpServer()).get("/healthz").expect(429);
    expect(res.body.error.code).toBe("RATE_LIMITED");
    expect(res.headers["retry-after"]).toBeDefined();
  });
  it("bounds real stalled PostgreSQL and AMQP handshakes and closes sockets", async () => {
    await app.close();
    const sockets: Socket[] = [];
    const ended: Promise<void>[] = [];
    const tcpResources = () =>
      process
        .getActiveResourcesInfo()
        .filter((name) => name === "TCPSocketWrap").length;
    const baselineSockets = tcpResources();
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      socket.resume();
      sockets.push(socket);
      ended.push(new Promise((resolve) => socket.once("end", () => resolve())));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      app = await createPaymentApp({
        ...config(),
        databaseUrl: `postgresql://probe:fixture@127.0.0.1:${port}/test`,
        rabbitUrl: `amqp://probe:fixture@127.0.0.1:${port}`,
        probeTimeoutMs: 100,
      });
      await app.init();
      await request(app.getHttpServer()).get("/healthz").expect(200);
      await request(app.getHttpServer()).get("/readyz").expect(503);
      await Promise.race([
        Promise.all(ended),
        new Promise((_resolve, reject) => {
          deadline = setTimeout(
            () => reject(new Error("Probe transports did not end")),
            2000,
          );
        }),
      ]);
      expect(sockets.length).toBeGreaterThanOrEqual(2);
      expect(sockets.every((socket) => socket.readableEnded)).toBe(true);
      const cleanupDeadline = Date.now() + 2000;
      while (
        tcpResources() > baselineSockets + sockets.length &&
        Date.now() < cleanupDeadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      // allowHalfOpen keeps the fixture peer open; only those peer sockets may remain.
      expect(tcpResources()).toBeLessThanOrEqual(
        baselineSockets + sockets.length,
      );
    } finally {
      clearTimeout(deadline);
      await app.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
