import {
  decideRefund,
  OPS_REFUND_REASON,
  RefundRequestError,
  validateRefundRequest,
  type RefundableState,
} from "../services/payment-service/src/domain/refund";
import {
  refundPayment,
  type RefundCommand,
  type RefundRepository,
  type RefundResult,
} from "../services/payment-service/src/application/refund-payment";

// PAY-13 refund rules (BR-PAY-07), pure: minor units as bigint, no I/O. The
// repository applies them under the event and payment locks (DEC-13).
describe("PAY-13 refund decision", () => {
  const succeeded = (
    overrides: Partial<RefundableState> = {},
  ): RefundableState => ({
    status: "SUCCEEDED",
    amountMinor: 10000n,
    refundedMinor: 0n,
    ...overrides,
  });

  it("refunds an exact partial amount (TC-PAY-13)", () => {
    expect(decideRefund(succeeded(), 3000n)).toEqual({
      kind: "REFUND",
      amountMinor: 3000n,
    });
  });

  it("refunds the full remaining amount when none is requested (TC-PAY-44)", () => {
    expect(decideRefund(succeeded({ refundedMinor: 3000n }), null)).toEqual({
      kind: "REFUND",
      amountMinor: 7000n,
    });
  });

  it("allows a request equal to the remaining amount", () => {
    expect(decideRefund(succeeded({ refundedMinor: 3000n }), 7000n)).toEqual({
      kind: "REFUND",
      amountMinor: 7000n,
    });
  });

  it("rejects a request above the remaining amount (TC-PAY-14)", () => {
    expect(decideRefund(succeeded({ refundedMinor: 3000n }), 7100n)).toEqual({
      kind: "REJECT",
      reason: "REFUND_EXCEEDS_REMAINING",
    });
  });

  it("rejects an explicit amount once the payment is fully refunded", () => {
    expect(decideRefund(succeeded({ refundedMinor: 10000n }), 1n)).toEqual({
      kind: "REJECT",
      reason: "REFUND_EXCEEDS_REMAINING",
    });
  });

  it("rejects an omitted amount when nothing remains (TC-PAY-44 exhausted)", () => {
    expect(decideRefund(succeeded({ refundedMinor: 10000n }), null)).toEqual({
      kind: "REJECT",
      reason: "NOTHING_TO_REFUND",
    });
  });

  it("treats an over-refunded ledger as nothing remaining, never negative", () => {
    expect(decideRefund(succeeded({ refundedMinor: 10001n }), null)).toEqual({
      kind: "REJECT",
      reason: "NOTHING_TO_REFUND",
    });
  });

  it.each(["PENDING", "FAILED", "REFUNDED", ""])(
    "refunds only SUCCEEDED payments, not %j",
    (status) => {
      expect(decideRefund(succeeded({ status }), 100n)).toEqual({
        kind: "REJECT",
        reason: "PAYMENT_NOT_SUCCEEDED",
      });
    },
  );

  it("never refunds a non-positive amount even if one slips past validation", () => {
    expect(() => decideRefund(succeeded(), 0n)).toThrow(RefundRequestError);
    expect(() => decideRefund(succeeded(), -1n)).toThrow(RefundRequestError);
  });
});

describe("PAY-13 refund request validation", () => {
  it("parses an explicit amount into minor units", () => {
    expect(validateRefundRequest({ amount: "30.00" })).toEqual({
      amountMinor: 3000n,
      reason: OPS_REFUND_REASON,
    });
  });

  it("leaves the amount open and defaults the ops reason (DEC-16)", () => {
    expect(OPS_REFUND_REASON).toBe("OPS_REFUND");
    expect(validateRefundRequest({})).toEqual({
      amountMinor: null,
      reason: "OPS_REFUND",
    });
  });

  it("keeps a caller-supplied reason up to 300 characters", () => {
    const reason = "đ".repeat(300);
    expect(validateRefundRequest({ reason }).reason).toBe(reason);
    // Code points, like PostgreSQL char_length, not UTF-16 units.
    const emoji = "😀".repeat(300);
    expect(validateRefundRequest({ reason: emoji }).reason).toBe(emoji);
  });

  it.each([["0.00"], ["-1.00"], ["1"], ["1.5"], ["abc"], ["10000000000.00"]])(
    "rejects amount %j as INVALID_REFUND_AMOUNT",
    (amount) => {
      expect(() => validateRefundRequest({ amount })).toThrow(
        expect.objectContaining({ code: "INVALID_REFUND_AMOUNT" }),
      );
    },
  );

  it("rejects a non-string amount", () => {
    expect(() =>
      validateRefundRequest({ amount: 30 as unknown as string }),
    ).toThrow(expect.objectContaining({ code: "INVALID_REFUND_AMOUNT" }));
  });

  it.each([
    ["empty", ""],
    ["too long", "x".repeat(301)],
    ["a NUL character", "bad\u0000reason"],
    ["not a string", 7 as unknown as string],
  ])("rejects a reason that is %s", (_label, reason) => {
    expect(() => validateRefundRequest({ reason })).toThrow(
      expect.objectContaining({ code: "INVALID_REFUND_REASON" }),
    );
  });
});

describe("PAY-13 refund use case", () => {
  const PAYMENT = "a0000000-0000-4000-8000-00000000000a";
  const ACTOR = "e0000000-0000-4000-8000-00000000000e";
  const refunded: RefundResult = Object.freeze({
    kind: "REFUNDED",
    refund: Object.freeze({
      refundId: "f0000000-0000-4000-8000-00000000000f",
      paymentId: PAYMENT,
      status: "SUCCEEDED",
      amount: "30.00",
      currency: "VND",
    }),
  });
  function repository(result: RefundResult = refunded) {
    const calls: RefundCommand[] = [];
    const repo: RefundRepository = {
      async refund(command) {
        calls.push(command);
        return result;
      },
    };
    return { repo, calls };
  }

  it("passes the validated command to the repository", async () => {
    const { repo, calls } = repository();
    await expect(
      refundPayment(repo, {
        paymentId: PAYMENT,
        actorUserId: ACTOR,
        amount: "30.00",
        reason: "Customer request",
      }),
    ).resolves.toBe(refunded);
    expect(calls).toEqual([
      {
        paymentId: PAYMENT,
        actorUserId: ACTOR,
        amountMinor: 3000n,
        reason: "Customer request",
      },
    ]);
  });

  it("defaults the amount and reason, and allows no actor for automation", async () => {
    const { repo, calls } = repository();
    await refundPayment(repo, { paymentId: PAYMENT, actorUserId: null });
    expect(calls).toEqual([
      {
        paymentId: PAYMENT,
        actorUserId: null,
        amountMinor: null,
        reason: "OPS_REFUND",
      },
    ]);
  });

  it("returns the repository's rejection unchanged", async () => {
    const rejection: RefundResult = {
      kind: "REJECTED",
      reason: "REFUND_EXCEEDS_REMAINING",
    };
    const { repo } = repository(rejection);
    await expect(
      refundPayment(repo, {
        paymentId: PAYMENT,
        actorUserId: ACTOR,
        amount: "71.00",
      }),
    ).resolves.toBe(rejection);
  });

  it("rejects an invalid request before touching the repository", async () => {
    const { repo, calls } = repository();
    await expect(
      refundPayment(repo, {
        paymentId: PAYMENT,
        actorUserId: ACTOR,
        amount: "0.00",
      }),
    ).rejects.toBeInstanceOf(RefundRequestError);
    await expect(
      refundPayment(repo, { paymentId: PAYMENT, actorUserId: "not-a-uuid" }),
    ).rejects.toThrow(
      expect.objectContaining({ code: "INVALID_REFUND_ACTOR" }),
    );
    expect(calls).toEqual([]);
  });
});
