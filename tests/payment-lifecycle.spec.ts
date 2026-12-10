import {
  formatMinor,
  MoneyError,
  parseMoney,
} from "../services/payment-service/src/domain/money";
import {
  isFinalStatus,
  PaymentTransitionError,
  settle,
} from "../services/payment-service/src/domain/payment";

describe("PAY-06 exact money without floating point (TC-PAY-33)", () => {
  it.each([
    ["0.00", 0n],
    ["0.01", 1n],
    ["150000.00", 15000000n],
    ["0300000.00", 30000000n],
    ["9999999999.99", 999999999999n],
  ])("parses %s into minor units", (text, minor) => {
    expect(parseMoney(text)).toBe(minor);
  });

  it.each([
    "10000000000.00",
    "-1.00",
    "1e3",
    "1.5",
    "1.000",
    "1",
    ".50",
    " 1.00",
    "1,00",
    "0x10.00",
    "١.٠٠",
    "1".repeat(10_000) + ".00",
  ])("rejects %s before it can reach the database", (text) => {
    expect(() => parseMoney(text)).toThrow(MoneyError);
  });

  it("rejects non-string input", () => {
    expect(() => parseMoney(1.5 as unknown as string)).toThrow(MoneyError);
  });

  it.each([
    [0n, "0.00"],
    [1n, "0.01"],
    [15000000n, "150000.00"],
    [999999999999n, "9999999999.99"],
  ])("formats %s as %s", (minor, text) => {
    expect(formatMinor(minor)).toBe(text);
  });

  it.each([-1n, 1000000000000n])("refuses to format %s", (minor) => {
    expect(() => formatMinor(minor)).toThrow(MoneyError);
  });
});

describe("PAY-06 payment lifecycle state machine (BR-PAY-03)", () => {
  it("allows PENDING to settle once as SUCCEEDED", () => {
    expect(settle("PENDING", { outcome: "SUCCEEDED" })).toEqual({
      status: "SUCCEEDED",
      failureReason: null,
    });
  });

  it("allows PENDING to fail with a short stable reason", () => {
    expect(
      settle("PENDING", { outcome: "FAILED", reason: "SIMULATED_FAILURE" }),
    ).toEqual({ status: "FAILED", failureReason: "SIMULATED_FAILURE" });
  });

  it.each(["SUCCEEDED", "FAILED"])(
    "keeps a %s payment final for every outcome",
    (status) => {
      for (const settlement of [
        { outcome: "SUCCEEDED" } as const,
        { outcome: "FAILED", reason: "LATE" } as const,
      ])
        expect(() => settle(status, settlement)).toThrow(
          expect.objectContaining({ code: "PAYMENT_ALREADY_FINAL" }),
        );
    },
  );

  it.each(["REFUNDED", "pending", "", "CANCELLED"])(
    "rejects unknown current status %p instead of inventing a state",
    (status) => {
      expect(() => settle(status, { outcome: "SUCCEEDED" })).toThrow(
        expect.objectContaining({ code: "INVALID_PAYMENT_STATUS" }),
      );
    },
  );

  it.each([
    { outcome: "REFUNDED" },
    { outcome: "PENDING" },
    { outcome: "FAILED" },
    { outcome: "FAILED", reason: "" },
    { outcome: "FAILED", reason: "lowercase" },
    { outcome: "FAILED", reason: "A".repeat(65) },
    { outcome: "SUCCEEDED", reason: "NOT_ALLOWED" },
  ])("rejects malformed settlement %p", (settlement) => {
    expect(() => settle("PENDING", settlement as never)).toThrow(
      expect.objectContaining({ code: "INVALID_SETTLEMENT" }),
    );
  });

  it("reports which statuses are final", () => {
    expect(isFinalStatus("PENDING")).toBe(false);
    expect(isFinalStatus("SUCCEEDED")).toBe(true);
    expect(isFinalStatus("FAILED")).toBe(true);
    expect(isFinalStatus("REFUNDED")).toBe(false);
  });

  it("uses a named error type", () => {
    try {
      settle("FAILED", { outcome: "SUCCEEDED" });
    } catch (error) {
      expect(error).toBeInstanceOf(PaymentTransitionError);
      expect((error as Error).name).toBe("PaymentTransitionError");
    }
    expect.assertions(2);
  });
});
