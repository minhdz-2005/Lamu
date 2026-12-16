// PAY-23 / ADR-0012: SePay payment-gateway REST API (sandbox host only, see
// config). Basic Auth merchant_id:secret_key. Errors carry static text only:
// never the URL, credentials, headers or response body.
export interface SepayClientOptions {
  readonly apiUrl: string;
  readonly merchantId: string;
  readonly secretKey: string;
  readonly timeoutMs: number;
}

export type SepayOrderLookup =
  | { readonly found: true; readonly body: unknown }
  | { readonly found: false };

export class SepayHttpClient {
  private readonly authorization: string;

  constructor(private readonly options: SepayClientOptions) {
    this.authorization =
      "Basic " +
      Buffer.from(options.merchantId + ":" + options.secretKey).toString(
        "base64",
      );
  }

  private async call(path: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(this.options.apiUrl + path, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(this.options.timeoutMs),
        headers: {
          authorization: this.authorization,
          accept: "application/json",
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
      });
    } catch {
      throw new Error("SePay unreachable");
    }
  }

  async orderDetail(invoiceNumber: string): Promise<SepayOrderLookup> {
    const response = await this.call(
      "/v1/order/detail/" + encodeURIComponent(invoiceNumber),
      { method: "GET" },
    );
    if (response.status === 404) {
      await response.body?.cancel();
      return { found: false };
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error("SePay HTTP " + response.status);
    }
    try {
      return { found: true, body: await response.json() };
    } catch {
      throw new Error("SePay response is not JSON");
    }
  }

  // true: cancelled. false: SePay refused (already paid or cancelled), which
  // the caller resolves by reading the order again. Outages throw.
  async cancelOrder(invoiceNumber: string): Promise<boolean> {
    const response = await this.call("/v1/order/cancel", {
      method: "POST",
      body: JSON.stringify({ order_invoice_number: invoiceNumber }),
    });
    await response.body?.cancel();
    if (response.status === 200) return true;
    if (response.status >= 400 && response.status < 500) return false;
    throw new Error("SePay HTTP " + response.status);
  }
}
