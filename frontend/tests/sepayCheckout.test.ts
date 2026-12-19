import assert from "node:assert/strict";
import test from "node:test";
import { allowsIdentityRequest, identityPath } from "../src/lib/authMode";
import {
  SEPAY_SANDBOX_CHECKOUT,
  checkoutForm,
  isSepayCheckout,
} from "../src/lib/sepayCheckout";

// PAY-23 / ADR-0012 DEC-35: the browser asks the Gateway for a signed SePay
// form and posts it to the sandbox page, where SePay shows the transfer QR.
const response = {
  payment_id: "1f0c2b3a-8d4e-41f0-9a1b-0242ac120002",
  reservation_id: "79568694-a9cd-486b-9cfd-3b1cca14b858",
  provider: "sepay" as const,
  action_url: SEPAY_SANDBOX_CHECKOUT,
  method: "POST" as const,
  fields: [
    { name: "order_amount", value: "150000" },
    { name: "merchant", value: "SP-TEST" },
    { name: "signature", value: "abc=" },
  ],
  amount: "150000.00",
  currency: "VND",
  expires_at: "2026-12-11T14:25:00.000Z",
};

test("checkout goes through the Gateway proxy as POST only", () => {
  assert.ok(identityPath("/payments/checkout"));
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"])
    assert.equal(
      allowsIdentityRequest(method, "/payments/checkout"),
      method === "POST",
      method,
    );
  assert.ok(!identityPath("/payments/checkout/x"));
  assert.ok(!identityPath("/payments/" + response.payment_id));
});

test("accepts only a SePay sandbox form shaped like the contract", () => {
  assert.ok(isSepayCheckout(response));
  for (const bad of [
    null,
    { ...response, action_url: "https://evil.example/checkout" },
    { ...response, action_url: "https://pay.sepay.vn/v1/checkout/init" },
    { ...response, method: "GET" },
    { ...response, fields: [] },
    { ...response, fields: [{ name: "a" }] },
    { ...response, fields: [{ name: "", value: "x" }] },
    { ...response, fields: [{ name: "order_amount", value: "1" }] },
  ])
    assert.equal(isSepayCheckout(bad), false, JSON.stringify(bad));
});

test("builds a hidden POST form with the fields in order", () => {
  const form = checkoutForm(response);
  assert.deepEqual(form, {
    action: SEPAY_SANDBOX_CHECKOUT,
    method: "POST",
    inputs: [
      ["order_amount", "150000"],
      ["merchant", "SP-TEST"],
      ["signature", "abc="],
    ],
  });
});
