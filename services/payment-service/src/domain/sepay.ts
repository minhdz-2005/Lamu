import { createHmac } from "node:crypto";
import { parseMoney } from "./money";

// ADR-0012 (PAY-23): SePay payment-gateway sandbox. Pure apart from
// node:crypto: no HTTP, no clock, no database.

// The fields SePay signs, in the order its own signer walks them. Empty, "0"
// and unlisted fields (lang, signature) are never part of the signed string.
export const SEPAY_SIGNED_FIELDS = [
  "order_amount",
  "merchant",
  "currency",
  "operation",
  "order_description",
  "order_invoice_number",
  "customer_id",
  "payment_method",
  "success_url",
  "error_url",
  "cancel_url",
] as const;

export type SepayPaymentMethod = "BANK_TRANSFER" | "NAPAS_BANK_TRANSFER";

export class SepayError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "SepayError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// DEC-36: stable across retries, so a second checkout never opens a second order.
export function sepayInvoiceNumber(paymentId: string): string {
  if (!UUID.test(paymentId)) throw new SepayError("INVALID_PAYMENT_ID");
  return "LAMU" + paymentId.toLowerCase().replace(/-/g, "");
}

// SePay takes an integer VND amount; a fraction cannot be charged exactly.
export function sepayOrderAmount(amount: string): string {
  let minor: bigint;
  try {
    minor = parseMoney(amount);
  } catch {
    throw new SepayError("INVALID_AMOUNT");
  }
  if (minor <= 0n || minor % 100n !== 0n)
    throw new SepayError("INVALID_AMOUNT");
  return (minor / 100n).toString();
}

export function signSepayFields(
  fields: Readonly<Record<string, string>>,
  secretKey: string,
): string {
  if (!secretKey) throw new SepayError("MISSING_SECRET");
  const signed: string[] = [];
  for (const name of SEPAY_SIGNED_FIELDS) {
    const value = fields[name];
    if (value === undefined || value === "" || value === "0") continue;
    signed.push(name + "=" + value);
  }
  return createHmac("sha256", secretKey)
    .update(signed.join(","), "utf8")
    .digest("base64");
}

export interface SepayCheckoutInput {
  readonly merchantId: string;
  readonly paymentId: string;
  readonly reservationId: string;
  readonly amount: string;
  readonly currency: string;
  readonly paymentMethod: SepayPaymentMethod;
  readonly returnUrl: string;
}

export interface SepayCheckout {
  readonly invoiceNumber: string;
  // Ordered name/value pairs for the hidden form, signature last.
  readonly fields: readonly (readonly [string, string])[];
}

export function buildSepayCheckout(
  input: SepayCheckoutInput,
  secretKey: string,
): SepayCheckout {
  if (input.currency !== "VND") throw new SepayError("UNSUPPORTED_CURRENCY");
  if (!UUID.test(input.reservationId))
    throw new SepayError("INVALID_RESERVATION_ID");
  let returnUrl: URL;
  try {
    returnUrl = new URL(input.returnUrl);
  } catch {
    throw new SepayError("INVALID_RETURN_URL");
  }
  if (returnUrl.protocol !== "http:" && returnUrl.protocol !== "https:")
    throw new SepayError("INVALID_RETURN_URL");
  returnUrl.searchParams.set(
    "reservation_id",
    input.reservationId.toLowerCase(),
  );
  const back = returnUrl.toString();
  const invoiceNumber = sepayInvoiceNumber(input.paymentId);
  const values: Record<string, string> = {
    order_amount: sepayOrderAmount(input.amount),
    merchant: input.merchantId,
    currency: "VND",
    operation: "PURCHASE",
    // ASCII only: no user data or Vietnamese marks reach the signed string.
    order_description:
      "Thanh toan dat cho " + input.reservationId.toLowerCase(),
    order_invoice_number: invoiceNumber,
    payment_method: input.paymentMethod,
    success_url: back,
    error_url: back,
    cancel_url: back,
  };
  const fields: (readonly [string, string])[] = [];
  for (const name of SEPAY_SIGNED_FIELDS)
    if (values[name]) fields.push([name, values[name]]);
  fields.push(["signature", signSepayFields(values, secretKey)]);
  return Object.freeze({ invoiceNumber, fields: Object.freeze(fields) });
}

export interface SepayExpectedOrder {
  readonly invoiceNumber: string;
  readonly amount: string;
  readonly currency: string;
}

export type SepayOrderDecision =
  | {
      readonly kind: "PAID";
      readonly transactionId: string;
      readonly paymentMethod: string;
      readonly paidAt: string | null;
      readonly sepayOrderId: string | null;
    }
  | { readonly kind: "PENDING" }
  | { readonly kind: "CANCELLED" }
  | { readonly kind: "MISMATCH"; readonly reason: string };

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= 128
    ? value
    : null;
const minorOf = (value: unknown): bigint | null => {
  if (typeof value !== "string") return null;
  try {
    return parseMoney(/^\d+$/.test(value) ? value + ".00" : value);
  } catch {
    return null;
  }
};
const mismatch = (reason: string): SepayOrderDecision =>
  Object.freeze({ kind: "MISMATCH", reason });

// DEC-38: the only way a SePay order turns into money for Lamu. Anything not
// explicitly captured, approved and equal to the expected order is refused.
export function decideSepayOrder(
  response: unknown,
  expected: SepayExpectedOrder,
): SepayOrderDecision {
  const order = record(record(response)?.data);
  if (!order) return mismatch("MALFORMED_RESPONSE");
  if (order.order_invoice_number !== expected.invoiceNumber)
    return mismatch("INVOICE");
  const status = order.order_status;
  if (status === "AUTHENTICATION_NOT_NEEDED") return { kind: "PENDING" };
  if (status === "CANCELLED" || status === "CANCELED")
    return { kind: "CANCELLED" };
  if (status !== "CAPTURED") return mismatch("STATUS");
  const amount = minorOf(order.order_amount);
  if (amount === null || amount !== minorOf(expected.amount))
    return mismatch("AMOUNT");
  if (order.order_currency !== expected.currency) return mismatch("CURRENCY");
  if (!Array.isArray(order.transactions)) return mismatch("TRANSACTIONS");
  for (const item of order.transactions) {
    const transaction = record(item);
    if (
      !transaction ||
      transaction.transaction_type !== "PAYMENT" ||
      transaction.transaction_status !== "APPROVED" ||
      transaction.transaction_currency !== expected.currency ||
      minorOf(transaction.transaction_amount) !== amount
    )
      continue;
    const transactionId = text(transaction.id);
    if (!transactionId) continue;
    return Object.freeze({
      kind: "PAID",
      transactionId,
      paymentMethod: text(transaction.payment_method) ?? "UNKNOWN",
      paidAt: text(transaction.transaction_date),
      sepayOrderId: text(order.order_id),
    });
  }
  return mismatch("NO_APPROVED_PAYMENT");
}
