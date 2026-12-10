import { createHmac } from "node:crypto";
import { verifySimulateRequest } from "../services/payment-service/src/domain/simulate-signature";

// DEC-05: HMAC-SHA256 over `${timestamp}.${paymentId}.${outcome}`, a ±300 s
// window, sha256=<64 lowercase hex>, constant-time comparison.
describe("PAY-11 simulate signature (DEC-05)", () => {
  const secret = "s".repeat(32);
  const paymentId = "10000000-0000-4000-8000-000000000001";
  const now = 1_800_000_000;
  const sign = (
    timestamp: string,
    outcome = "SUCCESS",
    key = secret,
    id = paymentId,
  ) =>
    "sha256=" +
    createHmac("sha256", key)
      .update(`${timestamp}.${id}.${outcome}`)
      .digest("hex");
  const request = (
    overrides: Partial<Parameters<typeof verifySimulateRequest>[0]> = {},
  ) => ({
    timestamps: [String(now)],
    signatures: [sign(String(now))],
    paymentId,
    outcome: "SUCCESS",
    secret,
    nowSeconds: now,
    ...overrides,
  });

  it("accepts a valid signature at the window edges", () => {
    expect(verifySimulateRequest(request())).toBe(true);
    for (const skew of [-300, 300]) {
      const timestamp = String(now + skew);
      expect(
        verifySimulateRequest(
          request({ timestamps: [timestamp], signatures: [sign(timestamp)] }),
        ),
      ).toBe(true);
    }
  });

  it.each([
    ["missing timestamp", { timestamps: [] }],
    ["missing signature", { signatures: [] }],
    ["duplicate timestamp", { timestamps: [String(now), String(now)] }],
    [
      "duplicate signature",
      { signatures: [sign(String(now)), sign(String(now))] },
    ],
    ["timestamp just outside the window", { timestamps: [String(now - 301)] }],
    [
      "future timestamp outside the window",
      { timestamps: [String(now + 301)] },
    ],
    ["non-digit timestamp", { timestamps: ["1.8e9"] }],
    ["signed timestamp with sign", { timestamps: ["+" + now] }],
    ["oversized timestamp", { timestamps: ["9".repeat(40)] }],
    [
      "uppercase hex",
      {
        signatures: [
          sign(String(now)).toUpperCase().replace("SHA256=", "sha256="),
        ],
      },
    ],
    ["missing prefix", { signatures: [sign(String(now)).slice(7)] }],
    ["short digest", { signatures: [sign(String(now)).slice(0, -2)] }],
    [
      "wrong secret",
      { signatures: [sign(String(now), "SUCCESS", "x".repeat(32))] },
    ],
    ["other outcome", { outcome: "FAILURE" }],
    ["other payment", { paymentId: "10000000-0000-4000-8000-000000000002" }],
  ])("rejects %s", (_label, overrides) => {
    expect(verifySimulateRequest(request(overrides))).toBe(false);
  });

  it("rejects a secret shorter than 32 bytes", () => {
    const key = "k".repeat(31);
    expect(
      verifySimulateRequest(
        request({
          secret: key,
          signatures: [sign(String(now), "SUCCESS", key)],
        }),
      ),
    ).toBe(false);
  });
});
