import * as fs from "node:fs";
import * as path from "node:path";
import { HttpException } from "@nestjs/common";
import {
  CONTRACT_ERROR_CODES,
  extractVerifiedIdentity,
  MONEY_DECIMAL_REGEX,
  PERMISSION_CODES,
  readHeaderValues,
  resolveRequestId,
  SLUG_REGEX,
  TICKET_CODE_REGEX,
  UUID_REGEX,
} from "@lamu/runtime";

describe("Payment contract freeze & @lamu/runtime helpers", () => {
  it("exposes the frozen permission codes including payment.refund", () => {
    expect(PERMISSION_CODES).toContain("payment.refund");
    expect(CONTRACT_ERROR_CODES).toContain("CONFLICT");
    expect(MONEY_DECIMAL_REGEX.test("150000.00")).toBe(true);
    expect(MONEY_DECIMAL_REGEX.test("150000")).toBe(false);
    expect(SLUG_REGEX.test("lamu-tech-summit")).toBe(true);
    expect(TICKET_CODE_REGEX.test("LUMA-7F3A-91C4")).toBe(true);
  });

  it("reads duplicate raw headers without collapsing and validates UUID request id", () => {
    const req = {
      rawHeaders: [
        "x-request-id",
        "10000000-0000-4000-8000-000000000001",
        "X-Custom",
        "a",
        "x-custom",
        "b",
      ],
    };
    expect(readHeaderValues(req, "X-CUSTOM")).toEqual(["a", "b"]);
    expect(resolveRequestId(req)).toBe("10000000-0000-4000-8000-000000000001");
    expect(
      UUID_REGEX.test(resolveRequestId({ headers: { "x-request-id": "bad" } })),
    ).toBe(true);
    expect(readHeaderValues({ headers: { foo: ["1", "2"] } }, "foo")).toEqual([
      "1",
      "2",
    ]);
  });

  it("extracts single verified identity and rejects smuggled or missing headers", () => {
    const id = extractVerifiedIdentity({
      headers: {
        "x-user-id": "20000000-0000-4000-8000-000000000001",
        "x-user-email": "  Buyer@Example.com ",
      },
    });
    expect(id).toEqual({
      userId: "20000000-0000-4000-8000-000000000001",
      email: "buyer@example.com",
    });

    expect(() =>
      extractVerifiedIdentity({
        rawHeaders: [
          "x-user-id",
          "20000000-0000-4000-8000-000000000001",
          "x-user-id",
          "20000000-0000-4000-8000-000000000002",
        ],
      }),
    ).toThrow(HttpException);

    expect(() =>
      extractVerifiedIdentity(
        { headers: { "x-user-id": "20000000-0000-4000-8000-000000000001" } },
        { requireEmail: true },
      ),
    ).toThrow(HttpException);
  });

  it("keeps Payment OpenAPI and event catalog synchronized with DEC-01..DEC-10", () => {
    const openapi = JSON.parse(
      fs.readFileSync(
        path.resolve("shared/contracts/http/payment.openapi.json"),
        "utf8",
      ),
    );
    expect(
      openapi.paths["/internal/payments/{paymentId}/simulate"],
    ).toBeDefined();
    expect(
      openapi.paths["/internal/payments/{paymentId}/refund"],
    ).toBeDefined();

    const catalog = JSON.parse(
      fs.readFileSync(
        path.resolve("shared/contracts/events/payment.catalog.v1.json"),
        "utf8",
      ),
    );
    expect(catalog.queues.map((q: { name: string }) => q.name)).toEqual([
      "payment.checkout",
      "payment.event-cancelled",
    ]);
  });
});
