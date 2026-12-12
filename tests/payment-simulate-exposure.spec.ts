import "reflect-metadata";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { validateConfig } from "../shared/libraries/runtime/src";
import { createGatewayApp } from "../gateway/src/app";

// PAY-11/12 AC "không public": simulate and lookups are internal to the service network. The
// Gateway exposes no route to it, and no Gateway contract projects it.
describe("PAY-11 simulate is not exposed through the Gateway", () => {
  let gateway: INestApplication;

  beforeAll(async () => {
    gateway = await createGatewayApp(
      validateConfig(
        {
          JWT_SECRET: randomBytes(32).toString("hex"),
          JWT_ISSUER: "lamu-test",
          JWT_AUDIENCE: "lamu-test",
          IDENTITY_URL: "http://127.0.0.1:1",
          DATABASE_URL: "postgresql://127.0.0.1:1/unused",
        },
        "gateway",
      ),
    );
    await gateway.init();
  });
  afterAll(async () => {
    await gateway?.close();
  });

  it.each([
    "/api/payments/{id}/simulate",
    "/api/internal/payments/{id}/simulate",
    "/internal/payments/{id}/simulate",
  ])("answers 404 for POST %s", async (path) => {
    const response = await request(gateway.getHttpServer())
      .post(path.replace("{id}", randomUUID()))
      .send({ outcome: "SUCCESS" });
    expect(response.status).toBe(404);
  });

  it.each([
    "/api/payments/{id}/refund",
    "/api/internal/payments/{id}/refund",
    "/internal/payments/{id}/refund",
  ])("answers 404 for the PAY-16 refund POST %s", async (path) => {
    const response = await request(gateway.getHttpServer())
      .post(path.replace("{id}", randomUUID()))
      .set("x-user-id", randomUUID())
      .send({});
    expect(response.status).toBe(404);
  });

  it.each([
    "/api/payments/{id}",
    "/api/payments/by-reservation/{id}",
    "/api/internal/payments/{id}",
    "/internal/payments/{id}",
    "/internal/payments/by-reservation/{id}",
  ])("answers 404 for the PAY-12 lookup GET %s", async (path) => {
    const response = await request(gateway.getHttpServer()).get(
      path.replace("{id}", randomUUID()),
    );
    expect(response.status).toBe(404);
  });

  it("no Gateway contract lists a simulate or internal payment path", () => {
    const dir = resolve("shared/contracts/http");
    const gatewayContracts = readdirSync(dir).filter((file) =>
      file.startsWith("gateway"),
    );
    expect(gatewayContracts.length).toBeGreaterThan(0);
    for (const file of gatewayContracts) {
      const paths = Object.keys(
        JSON.parse(readFileSync(resolve(dir, file), "utf8")).paths ?? {},
      );
      expect(
        paths.filter((path) => /simulate|\/internal\//.test(path)),
      ).toEqual([]);
    }
  });
});
