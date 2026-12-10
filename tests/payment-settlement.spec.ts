import {
  decideSettlement,
  type SettlementCandidate,
} from "../services/payment-service/src/domain/settlement";

// PAY-07/08/09 decision rules, evaluated with the clock read after the locks
// (DEC-21). The late-success branch stays PENDING until PAY-13/14 exist.
describe("PAY-07/08/09 settlement decision", () => {
  const now = new Date("2026-12-10T10:00:05.000Z");
  const pending = (
    overrides: Partial<SettlementCandidate> = {},
  ): SettlementCandidate => ({
    status: "PENDING",
    dueAt: new Date("2026-12-10T10:00:05.000Z"),
    expiresAt: new Date("2026-12-10T10:02:00.000Z"),
    cancelled: false,
    ...overrides,
  });
  const success = { outcome: "SUCCEEDED" } as const;
  const failure = { outcome: "FAILED", reason: "MOCK_DECLINED" } as const;

  it("applies a due success and emits PaymentSucceeded (PAY-08)", () => {
    expect(decideSettlement(pending(), now, success)).toEqual({
      kind: "APPLY",
      settlement: success,
      event: "PaymentSucceeded",
    });
  });

  it("applies a due failure and emits PaymentFailed (PAY-09)", () => {
    expect(decideSettlement(pending(), now, failure)).toEqual({
      kind: "APPLY",
      settlement: failure,
      event: "PaymentFailed",
    });
  });

  it("waits until the persisted due time", () => {
    expect(
      decideSettlement(
        pending({ dueAt: new Date("2026-12-10T10:00:05.001Z") }),
        now,
        success,
      ),
    ).toEqual({ kind: "SKIP", reason: "NOT_DUE" });
  });

  it("never settles a payment without a schedule (manual mode)", () => {
    expect(decideSettlement(pending({ dueAt: null }), now, success)).toEqual({
      kind: "SKIP",
      reason: "NOT_DUE",
    });
  });

  it.each(["SUCCEEDED", "FAILED"])("is a no-op for a %s payment", (status) => {
    expect(decideSettlement(pending({ status }), now, success)).toEqual({
      kind: "SKIP",
      reason: "ALREADY_FINAL",
    });
  });

  it("treats an unknown status as already final, never as PENDING", () => {
    expect(
      decideSettlement(pending({ status: "REFUNDED" }), now, success),
    ).toEqual({ kind: "SKIP", reason: "ALREADY_FINAL" });
  });

  it("fails a cancelled event's payment without PaymentFailed", () => {
    expect(
      decideSettlement(pending({ cancelled: true }), now, success),
    ).toEqual({
      kind: "APPLY",
      settlement: { outcome: "FAILED", reason: "EVENT_CANCELLED" },
      event: null,
    });
  });

  it("does not wait for the due time once the event is cancelled", () => {
    expect(
      decideSettlement(pending({ cancelled: true, dueAt: null }), now, success)
        .kind,
    ).toBe("APPLY");
  });

  it("keeps a late success PENDING for PAY-14 instead of emitting PaymentSucceeded", () => {
    expect(
      decideSettlement(
        pending({ expiresAt: new Date("2026-12-10T10:00:04.999Z") }),
        now,
        success,
      ),
    ).toEqual({ kind: "SKIP", reason: "EXPIRED" });
  });

  it("is not late exactly at expiry (strict >)", () => {
    expect(
      decideSettlement(pending({ expiresAt: now }), now, success).kind,
    ).toBe("APPLY");
  });

  it("still records a failure after expiry: no money moved", () => {
    expect(
      decideSettlement(
        pending({ expiresAt: new Date("2026-12-10T10:00:00.000Z") }),
        now,
        failure,
      ),
    ).toEqual({ kind: "APPLY", settlement: failure, event: "PaymentFailed" });
  });

  it("rejects a malformed settlement", () => {
    expect(() =>
      decideSettlement(pending(), now, {
        outcome: "FAILED",
        reason: "lowercase",
      }),
    ).toThrow("INVALID_SETTLEMENT");
  });

  it("rejects an invalid clock", () => {
    expect(() =>
      decideSettlement(pending(), new Date(Number.NaN), success),
    ).toThrow("INVALID_SETTLEMENT");
  });

  // PAY-11: a manual simulate does not wait for the mock schedule.
  describe("manual trigger (PAY-11)", () => {
    it.each([
      ["a future due time", new Date("2026-12-10T10:01:00.000Z")],
      ["no schedule (manual mode)", null],
    ])("settles despite %s", (_label, dueAt) => {
      expect(
        decideSettlement(pending({ dueAt }), now, success, "MANUAL"),
      ).toEqual({
        kind: "APPLY",
        settlement: success,
        event: "PaymentSucceeded",
      });
      expect(
        decideSettlement(pending({ dueAt }), now, failure, "MANUAL"),
      ).toEqual({ kind: "APPLY", settlement: failure, event: "PaymentFailed" });
    });

    it("keeps every other rule: final, cancelled and late success", () => {
      expect(
        decideSettlement(pending({ status: "FAILED" }), now, success, "MANUAL"),
      ).toEqual({ kind: "SKIP", reason: "ALREADY_FINAL" });
      expect(
        decideSettlement(
          pending({ cancelled: true, dueAt: null }),
          now,
          success,
          "MANUAL",
        ),
      ).toEqual({
        kind: "APPLY",
        settlement: { outcome: "FAILED", reason: "EVENT_CANCELLED" },
        event: null,
      });
      expect(
        decideSettlement(
          pending({
            dueAt: null,
            expiresAt: new Date("2026-12-10T10:00:04.999Z"),
          }),
          now,
          success,
          "MANUAL",
        ),
      ).toEqual({ kind: "SKIP", reason: "EXPIRED" });
    });

    it("still waits for the schedule when triggered by the scheduler", () => {
      expect(
        decideSettlement(pending({ dueAt: null }), now, success, "SCHEDULED"),
      ).toEqual({ kind: "SKIP", reason: "NOT_DUE" });
    });

    it("rejects an unknown trigger", () => {
      expect(() =>
        decideSettlement(pending(), now, success, "OTHER" as never),
      ).toThrow("INVALID_SETTLEMENT");
    });
  });
});
