// PAY-23 / ADR-0012 DEC-35: the signed SePay form comes from the Gateway
// (POST /api/payments/checkout). The browser only posts it to the SePay
// sandbox page, which shows the transfer QR; the money result is read later
// from the reservation, never from this form or the return URL (BR-PAY-08).
export const SEPAY_SANDBOX_CHECKOUT =
  "https://pay-sandbox.sepay.vn/v1/checkout/init";

/** "sepay" when the stack pays through SePay sandbox (PAYMENT_PROVIDER_MODE=sepay_sandbox). */
export const paymentProvider: "sepay" | "none" =
  process.env.NEXT_PUBLIC_PAYMENT_PROVIDER === "sepay" ? "sepay" : "none";

export interface SepayCheckout {
  payment_id: string;
  reservation_id: string;
  provider: "sepay";
  action_url: string;
  method: "POST";
  fields: { name: string; value: string }[];
  amount: string;
  currency: string;
  expires_at: string;
}

export function isSepayCheckout(value: unknown): value is SepayCheckout {
  const v = value as SepayCheckout;
  return (
    !!v &&
    v.provider === "sepay" &&
    // Never post a buyer to anything but SePay's sandbox checkout.
    v.action_url === SEPAY_SANDBOX_CHECKOUT &&
    v.method === "POST" &&
    Array.isArray(v.fields) &&
    v.fields.length > 0 &&
    v.fields.every(
      (field) =>
        !!field &&
        typeof field.name === "string" &&
        field.name.length > 0 &&
        typeof field.value === "string",
    ) &&
    v.fields[v.fields.length - 1].name === "signature"
  );
}

export interface CheckoutForm {
  action: string;
  method: "POST";
  inputs: [string, string][];
}

export function checkoutForm(checkout: SepayCheckout): CheckoutForm {
  return {
    action: checkout.action_url,
    method: "POST",
    inputs: checkout.fields.map((field) => [field.name, field.value]),
  };
}

/** Builds the hidden form in the page and submits it (leaves the app). */
export function submitCheckout(checkout: SepayCheckout): void {
  const spec = checkoutForm(checkout);
  const form = document.createElement("form");
  form.method = spec.method;
  form.action = spec.action;
  form.style.display = "none";
  for (const [name, value] of spec.inputs) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}
