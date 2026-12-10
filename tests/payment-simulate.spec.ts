import { randomUUID } from "node:crypto";
import type { SettleResult } from "../services/payment-service/src/application/settle-payment";
import { simulatePayment } from "../services/payment-service/src/application/simulate-payment";

// PAY-11 use case mapping; storage behaviour is covered on PostgreSQL by
// payment-simulate-db.spec.ts and payment-simulate-http.spec.ts.
describe("PAY-11 simulatePayment", () => {
  const paymentId = randomUUID();
  const eventId = randomUUID();
  const repository = (result: SettleResult, found = true) => ({
    findEventId: jest.fn(async () => (found ? eventId : null)),
    settle: jest.fn(async () => result),
  });

  it("settles through the MANUAL trigger with the mapped settlement", async () => {
    const success = repository("SUCCEEDED");
    expect(await simulatePayment(success, paymentId, "SUCCESS")).toEqual({
      kind: "SETTLED",
      status: "SUCCEEDED",
    });
    expect(success.settle).toHaveBeenCalledWith(
      { paymentId, eventId },
      { outcome: "SUCCEEDED" },
      "MANUAL",
    );
    const failure = repository("FAILED");
    expect(await simulatePayment(failure, paymentId, "FAILURE")).toEqual({
      kind: "SETTLED",
      status: "FAILED",
    });
    expect(failure.settle).toHaveBeenCalledWith(
      { paymentId, eventId },
      { outcome: "FAILED", reason: "MOCK_DECLINED" },
      "MANUAL",
    );
  });

  it("does not settle an unknown payment", async () => {
    const missing = repository("SUCCEEDED", false);
    expect(await simulatePayment(missing, paymentId, "SUCCESS")).toEqual({
      kind: "NOT_FOUND",
    });
    expect(missing.settle).not.toHaveBeenCalled();
  });

  it("reports NOT_FOUND when the row disappears between lookup and lock", async () => {
    expect(
      await simulatePayment(repository("NOT_FOUND"), paymentId, "SUCCESS"),
    ).toEqual({ kind: "NOT_FOUND" });
  });

  // PAY-14: a late success is applied (SUCCEEDED + full refund), so simulate
  // reports it as settled; EXPIRED is no longer a settlement result.
  it("reports a late success as SUCCEEDED (PAY-14)", async () => {
    expect(
      await simulatePayment(repository("LATE_SUCCEEDED"), paymentId, "SUCCESS"),
    ).toEqual({ kind: "SETTLED", status: "SUCCEEDED" });
  });

  it.each(["ALREADY_FINAL", "CANCELLED"] as const)(
    "maps %s to a conflict",
    async (result) => {
      expect(
        await simulatePayment(repository(result), paymentId, "SUCCESS"),
      ).toEqual({ kind: "CONFLICT", reason: result });
    },
  );

  it.each(["LOCKED", "NOT_DUE"] as const)(
    "treats %s as impossible for a manual settlement",
    async (result) => {
      await expect(
        simulatePayment(repository(result), paymentId, "SUCCESS"),
      ).rejects.toThrow("Unexpected manual settlement result");
    },
  );
});
