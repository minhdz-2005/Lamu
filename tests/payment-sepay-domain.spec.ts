import { describe, expect, it } from "@jest/globals";
import {
  buildSepayCheckout,
  decideSepayOrder,
  sepayInvoiceNumber,
  sepayOrderAmount,
  signSepayFields,
} from "../services/payment-service/src/domain/sepay";

// ADR-0012 DEC-36: SePay checkout form fields and their signature; DEC-38: the
// reconciler's reading of GET /v1/order/detail. Pure, no network, no clock.
const PAYMENT_ID = "1F0C2B3A-8D4E-41F0-9A1B-0242AC120002";
const RESERVATION_ID = "79568694-a9cd-486b-9cfd-3b1cca14b858";
const INVOICE = "LAMU1f0c2b3a8d4e41f09a1b0242ac120002";
const PUBLIC_TEST_VECTOR_KEY = "spsk_test_vector_only_not_a_real_key";
const RETURN =
  "http://localhost:3000/payments/return?reservation_id=" + RESERVATION_ID;
// Computed with: printf '%s' '<signed string>' | openssl dgst -sha256
//   -hmac "$PUBLIC_TEST_VECTOR_KEY" -binary | base64 (not with the code under test).
const OPENSSL_SIGNATURE = "85C8KuftVAPefspGaulErWmkkS6wYW5rrTV7mrKKDQc=";

const input = {
  merchantId: "SP-TEST-LAMU",
  paymentId: PAYMENT_ID,
  reservationId: RESERVATION_ID,
  amount: "150000.00",
  currency: "VND",
  paymentMethod: "BANK_TRANSFER" as const,
  returnUrl: "http://localhost:3000/payments/return",
};

describe("SePay invoice number and amount (DEC-36)", () => {
  it("derives a stable invoice number from the payment id", () => {
    expect(sepayInvoiceNumber(PAYMENT_ID)).toBe(INVOICE);
    expect(sepayInvoiceNumber(PAYMENT_ID.toLowerCase())).toBe(INVOICE);
    expect(() => sepayInvoiceNumber("not-a-uuid")).toThrow();
  });

  it("sends whole VND only", () => {
    expect(sepayOrderAmount("150000.00")).toBe("150000");
    expect(sepayOrderAmount("2000.00")).toBe("2000");
    for (const bad of ["150000.50", "0.00", "-1.00", "1e5", "150000", ""])
      expect(() => sepayOrderAmount(bad)).toThrow();
  });
});

describe("SePay checkout signature (DEC-36)", () => {
  it("matches the openssl vector in SePay's documented field order", () => {
    const checkout = buildSepayCheckout(input, PUBLIC_TEST_VECTOR_KEY);
    expect(checkout.fields).toEqual([
      ["order_amount", "150000"],
      ["merchant", "SP-TEST-LAMU"],
      ["currency", "VND"],
      ["operation", "PURCHASE"],
      ["order_description", "Thanh toan dat cho " + RESERVATION_ID],
      ["order_invoice_number", INVOICE],
      ["payment_method", "BANK_TRANSFER"],
      ["success_url", RETURN],
      ["error_url", RETURN],
      ["cancel_url", RETURN],
      ["signature", OPENSSL_SIGNATURE],
    ]);
    expect(checkout.invoiceNumber).toBe(INVOICE);
  });

  it("skips empty, 0 and unknown fields and keeps the signed order", () => {
    const signed = signSepayFields(
      {
        cancel_url: "c",
        order_amount: "1",
        customer_id: "",
        lang: "vi",
        merchant: "0",
      },
      "k",
    );
    // order_amount then cancel_url; merchant "0", empty customer_id and the
    // unsigned lang are left out, exactly as SePay's own signer does.
    const reference = signSepayFields(
      { order_amount: "1", cancel_url: "c" },
      "k",
    );
    expect(signed).toBe(reference);
    expect(
      signSepayFields({ order_amount: "2", cancel_url: "c" }, "k"),
    ).not.toBe(reference);
    expect(
      signSepayFields({ order_amount: "1", cancel_url: "c" }, "k2"),
    ).not.toBe(reference);
  });

  it("refuses inputs that cannot form a valid order", () => {
    expect(() =>
      buildSepayCheckout({ ...input, currency: "USD" }, PUBLIC_TEST_VECTOR_KEY),
    ).toThrow();
    expect(() =>
      buildSepayCheckout({ ...input, amount: "1.50" }, PUBLIC_TEST_VECTOR_KEY),
    ).toThrow();
    expect(() => buildSepayCheckout(input, "")).toThrow();
    expect(() =>
      buildSepayCheckout(
        { ...input, returnUrl: "javascript:alert(1)" },
        PUBLIC_TEST_VECTOR_KEY,
      ),
    ).toThrow();
  });
});

describe("SePay order detail decision (DEC-38)", () => {
  const expected = {
    invoiceNumber: INVOICE,
    amount: "150000.00",
    currency: "VND",
  };
  const transaction = {
    id: "7a2d3c4b-8d4e-11f0-9a1b-0242ac120002",
    payment_method: "BANK_TRANSFER",
    transaction_type: "PAYMENT",
    transaction_amount: "150000",
    transaction_currency: "VND",
    transaction_status: "APPROVED",
    transaction_date: "2026-12-11 21:10:05",
  };
  const order = (patch: Record<string, unknown> = {}) => ({
    data: {
      id: "6f1c2b3a-8d4e-11f0-9a1b-0242ac120002",
      order_id: "SEPAY-68B01673A77FF",
      order_invoice_number: INVOICE,
      order_status: "CAPTURED",
      order_amount: "150000.00",
      order_currency: "VND",
      transactions: [transaction],
      ...patch,
    },
  });

  it("accepts a captured order with an approved payment of the exact amount", () => {
    expect(decideSepayOrder(order(), expected)).toEqual({
      kind: "PAID",
      transactionId: transaction.id,
      paymentMethod: "BANK_TRANSFER",
      paidAt: "2026-12-11 21:10:05",
      sepayOrderId: "SEPAY-68B01673A77FF",
    });
  });

  it("waits while the order is unpaid and reports a cancelled order", () => {
    expect(
      decideSepayOrder(
        order({ order_status: "AUTHENTICATION_NOT_NEEDED", transactions: [] }),
        expected,
      ),
    ).toEqual({ kind: "PENDING" });
    for (const status of ["CANCELLED", "CANCELED"])
      expect(
        decideSepayOrder(
          order({ order_status: status, transactions: [] }),
          expected,
        ),
      ).toEqual({ kind: "CANCELLED" });
  });

  it("never pays on a mismatched invoice, amount, currency or transaction", () => {
    // Each mismatch names its own reason, so one check cannot hide another.
    const mismatches: [Record<string, unknown>, string][] = [
      [{ order_invoice_number: "LAMU" + "0".repeat(32) }, "INVOICE"],
      [{ order_amount: "149999.00" }, "AMOUNT"],
      // Order and payment agree with each other but not with Lamu's amount.
      [
        {
          order_amount: "1000.00",
          transactions: [{ ...transaction, transaction_amount: "1000" }],
        },
        "AMOUNT",
      ],
      [{ order_currency: "USD" }, "CURRENCY"],
      [
        { transactions: [{ ...transaction, transaction_amount: "1000" }] },
        "NO_APPROVED_PAYMENT",
      ],
      [
        { transactions: [{ ...transaction, transaction_status: "DECLINED" }] },
        "NO_APPROVED_PAYMENT",
      ],
      [
        { transactions: [{ ...transaction, transaction_type: "REFUND" }] },
        "NO_APPROVED_PAYMENT",
      ],
      [
        { transactions: [{ ...transaction, transaction_currency: "USD" }] },
        "NO_APPROVED_PAYMENT",
      ],
      [{ transactions: [] }, "NO_APPROVED_PAYMENT"],
      [{ transactions: "x" }, "TRANSACTIONS"],
    ];
    for (const [patch, reason] of mismatches)
      expect(decideSepayOrder(order(patch), expected)).toEqual({
        kind: "MISMATCH",
        reason,
      });
    for (const bad of [null, {}, { data: null }, { data: [] }, "x"])
      expect(decideSepayOrder(bad, expected).kind).toBe("MISMATCH");
  });

  it("does not let an unknown order status pass as paid", () => {
    expect(
      decideSepayOrder(order({ order_status: "REFUNDED" }), expected).kind,
    ).toBe("MISMATCH");
  });
});
