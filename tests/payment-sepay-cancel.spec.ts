import { randomUUID } from "node:crypto";
import type { SettleResult } from "../services/payment-service/src/application/settle-payment";
import {
  cancelSepayPayment,
  type CancellationTarget,
  type SepayCancellationDependencies,
  type SepayCancellationGateway,
} from "../services/payment-service/src/application/cancel-sepay-payment";

const invoice = "LAMU" + "a".repeat(32);
const reservationId = randomUUID();
const userId = randomUUID();
const paymentId = randomUUID();
const target: CancellationTarget = {
  paymentId,
  reservationId,
  invoiceNumber: invoice,
  amount: "2000.00",
  currency: "VND",
  status: "PENDING",
  providerClosed: false,
  captured: false,
};
function order(status: string) {
  return {
    found: true as const,
    body: {
      data: {
        order_invoice_number: invoice,
        order_amount: "2000",
        order_currency: "VND",
        order_status: status,
        transactions:
          status === "CAPTURED"
            ? [
                {
                  id: "sandbox-receipt",
                  transaction_type: "PAYMENT",
                  transaction_status: "APPROVED",
                  transaction_amount: "2000",
                  transaction_currency: "VND",
                  payment_method: "BANK_TRANSFER",
                },
              ]
            : [],
      },
    },
  };
}
function fixture() {
  let current: CancellationTarget | null = { ...target };
  const findOwnedCancellation = jest.fn(async () => current);
  const applyOrder = jest.fn(
    async (_id: string, outcome: { kind: string }): Promise<SettleResult> => {
      current = {
        ...target,
        status: outcome.kind === "PAID" ? "SUCCEEDED" : "FAILED",
        providerClosed: true,
        captured: outcome.kind === "PAID",
      };
      return outcome.kind === "PAID"
        ? ("SUCCEEDED" as const)
        : ("FAILED" as const);
    },
  );
  const orderDetail = jest.fn(
    async (
      _invoice: string,
      _signal?: AbortSignal,
    ): ReturnType<SepayCancellationGateway["orderDetail"]> =>
      order("CANCELLED"),
  );
  const cancelOrder = jest.fn(
    async (_invoice: string, _signal?: AbortSignal) => true,
  );
  const deps: SepayCancellationDependencies = {
    store: { findOwnedCancellation, applyOrder },
    gateway: { orderDetail, cancelOrder },
  };
  return {
    deps,
    findOwnedCancellation,
    applyOrder,
    orderDetail,
    cancelOrder,
    set: (value: CancellationTarget | null) => {
      current = value;
    },
  };
}

describe("SePay buyer cancellation command", () => {
  it("does no provider work for a missing/wrong-owner payment", async () => {
    const f = fixture();
    f.set(null);
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "NOT_FOUND" },
    );
    expect(f.findOwnedCancellation).toHaveBeenCalledWith(reservationId, userId);
    expect(f.orderDetail).not.toHaveBeenCalled();
    expect(f.applyOrder).not.toHaveBeenCalled();
  });
  it("rejects a captured payment and refuses checkout that has never started", async () => {
    const f = fixture();
    f.set({ ...target, status: "SUCCEEDED", captured: true });
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "NOT_PENDING" },
    );
    f.set({ ...target, invoiceNumber: null });
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "NOT_READY" },
    );
    expect(f.orderDetail).not.toHaveBeenCalled();
  });
  it("confirms cancellation from provider detail and committed local state", async () => {
    const f = fixture();
    f.orderDetail
      .mockResolvedValueOnce(order("AUTHENTICATION_NOT_NEEDED"))
      .mockResolvedValueOnce(order("CANCELLED"));
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "CANCELLED", reservationId },
    );
    expect(f.cancelOrder).toHaveBeenCalledWith(
      invoice,
      expect.any(AbortSignal),
    );
    expect(f.applyOrder).toHaveBeenCalledWith(paymentId, { kind: "CANCELLED" });
    expect(f.findOwnedCancellation).toHaveBeenCalledTimes(2);
  });
  it("is repeatable for a failed, provider-closed order without a capture", async () => {
    const f = fixture();
    f.set({ ...target, status: "FAILED", providerClosed: true });
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "CANCELLED", reservationId },
    );
    expect(f.orderDetail).not.toHaveBeenCalled();
    expect(f.applyOrder).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    "does not infer cancellation from cancel response %s",
    async (accepted) => {
      const f = fixture();
      f.cancelOrder.mockResolvedValue(accepted);
      f.orderDetail.mockResolvedValue(order("AUTHENTICATION_NOT_NEEDED"));
      expect(
        await cancelSepayPayment(f.deps, { reservationId, userId }),
      ).toEqual({ kind: "PROCESSING", reservationId });
      expect(f.applyOrder).not.toHaveBeenCalled();
    },
  );
  it("leaves a missing remote order unresolved instead of closing it", async () => {
    const f = fixture();
    f.orderDetail.mockResolvedValue({ found: false });
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "PROCESSING", reservationId },
    );
    expect(f.applyOrder).not.toHaveBeenCalled();
    expect(f.cancelOrder).not.toHaveBeenCalled();
  });
  it("records capture that wins the provider race, never reports canceled", async () => {
    const f = fixture();
    f.orderDetail
      .mockResolvedValueOnce(order("AUTHENTICATION_NOT_NEEDED"))
      .mockResolvedValueOnce(order("CAPTURED"));
    f.cancelOrder.mockResolvedValue(false);
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "NOT_PENDING" },
    );
    expect(f.applyOrder).toHaveBeenCalledWith(
      paymentId,
      expect.objectContaining({
        kind: "PAID",
        transactionId: "sandbox-receipt",
      }),
    );
  });
  it("checks local capture again when cancellation detail loses a concurrent settlement race", async () => {
    const f = fixture();
    f.applyOrder.mockImplementationOnce(async () => {
      f.set({
        ...target,
        status: "SUCCEEDED",
        providerClosed: true,
        captured: true,
      });
      return "ALREADY_FINAL";
    });
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "NOT_PENDING" },
    );
  });
  it("continues reconciling other local failed reasons with an unresolved provider", async () => {
    const f = fixture();
    f.set({ ...target, status: "FAILED" });
    f.orderDetail.mockResolvedValue(order("CAPTURED"));
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "NOT_PENDING" },
    );
    expect(f.applyOrder).toHaveBeenCalledWith(
      paymentId,
      expect.objectContaining({ kind: "PAID" }),
    );
  });
  it("rejects mismatching provider proof without changing local payment", async () => {
    const f = fixture();
    const response = order("CAPTURED");
    response.body.data.order_amount = "3000";
    f.orderDetail.mockResolvedValue(response);
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "PROVIDER_UNAVAILABLE" },
    );
    expect(f.applyOrder).not.toHaveBeenCalled();
  });
  it("sanitizes provider errors but does not mislabel repository errors as upstream errors", async () => {
    const f = fixture();
    f.orderDetail.mockRejectedValue(new Error("private provider details"));
    expect(await cancelSepayPayment(f.deps, { reservationId, userId })).toEqual(
      { kind: "PROVIDER_UNAVAILABLE" },
    );
    const g = fixture();
    g.applyOrder.mockRejectedValue(new Error("database failed"));
    await expect(
      cancelSepayPayment(g.deps, { reservationId, userId }),
    ).rejects.toThrow("database failed");
  });
});
