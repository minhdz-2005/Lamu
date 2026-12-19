import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, jest } from "@jest/globals";
import {
  reconcileSepayOnce,
  startSepayReconciler,
  type SepayGateway,
  type SepayStore,
} from "../services/payment-service/src/messaging/sepay-reconciler.worker";
import { SepayHttpClient } from "../services/payment-service/src/infrastructure/sepay.client";
import type { PollCandidate } from "../services/payment-service/src/infrastructure/sepay.repository";

// PAY-23 / ADR-0012 DEC-38: the reconciler asks SePay with no lock held, then
// hands the outcome to one short transaction. Fakes here; the client is
// exercised against a local HTTP stub shaped like SePay's documented API.
const INVOICE = "LAMU1f0c2b3a8d4e41f09a1b0242ac120002";
const candidate = (patch: Partial<PollCandidate> = {}): PollCandidate => ({
  paymentId: "1f0c2b3a-8d4e-41f0-9a1b-0242ac120002",
  eventId: "2f0c2b3a-8d4e-41f0-9a1b-0242ac120002",
  invoiceNumber: INVOICE,
  amount: "150000.00",
  currency: "VND",
  expired: false,
  ...patch,
});
const order = (status: string, transactions: unknown[] = []) => ({
  data: {
    order_id: "SEPAY-1",
    order_invoice_number: INVOICE,
    order_status: status,
    order_amount: "150000.00",
    order_currency: "VND",
    transactions,
  },
});
const approved = {
  id: "tx-1",
  payment_method: "BANK_TRANSFER",
  transaction_type: "PAYMENT",
  transaction_amount: "150000",
  transaction_currency: "VND",
  transaction_status: "APPROVED",
  transaction_date: "2026-12-11 21:10:05",
};

function harness(candidates: PollCandidate[], details: unknown[]) {
  const calls: string[] = [];
  const store: SepayStore = {
    pollCandidates: jest.fn(async () => candidates),
    markChecked: jest.fn(async (id: string) => {
      calls.push("checked:" + id.slice(0, 4));
    }),
    applyOrder: jest.fn(async (id: string, outcome: { kind: string }) => {
      calls.push("apply:" + outcome.kind);
      return "SUCCEEDED" as const;
    }),
  };
  const gateway: SepayGateway = {
    orderDetail: jest.fn(async () => {
      calls.push("detail");
      const next = details.shift();
      if (next instanceof Error) throw next;
      return next === undefined
        ? { found: false as const }
        : { found: true as const, body: next };
    }),
    cancelOrder: jest.fn(async () => {
      calls.push("cancel");
      return true;
    }),
  };
  const report = jest.fn();
  return { store, gateway, report, calls };
}
const options = { batchSize: 10, intervalSeconds: 5 };

describe("PAY-23 SePay reconciler pass", () => {
  it("settles a paid order with the SePay transaction as proof", async () => {
    const h = harness([candidate()], [order("CAPTURED", [approved])]);
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["detail", "apply:PAID"]);
    expect(h.store.applyOrder).toHaveBeenCalledWith(candidate().paymentId, {
      kind: "PAID",
      transactionId: "tx-1",
      paymentMethod: "BANK_TRANSFER",
      paidAt: "2026-12-11 21:10:05",
      sepayOrderId: "SEPAY-1",
    });
  });

  it("keeps waiting while the buyer has not paid, and before the order exists", async () => {
    const h = harness(
      [candidate(), candidate()],
      [order("AUTHENTICATION_NOT_NEEDED"), undefined],
    );
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual([
      "detail",
      "checked:1f0c",
      "detail",
      "checked:1f0c",
    ]);
    expect(h.gateway.cancelOrder).not.toHaveBeenCalled();
  });

  it("fails an order the buyer cancelled on SePay", async () => {
    const h = harness([candidate()], [order("CANCELLED")]);
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["detail", "apply:CANCELLED"]);
  });

  it("cancels an expired unpaid order at SePay, then fails it", async () => {
    const h = harness(
      [candidate({ expired: true })],
      [order("AUTHENTICATION_NOT_NEEDED"), order("CANCELLED")],
    );
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["detail", "cancel", "detail", "apply:EXPIRED"]);
  });

  it("keeps reconciling when SePay still shows pending after cancellation", async () => {
    // Registration may expire its hold, but money remains unresolved until
    // SePay authoritatively cancels or captures the order.
    const h = harness(
      [candidate({ expired: true })],
      [order("AUTHENTICATION_NOT_NEEDED"), order("AUTHENTICATION_NOT_NEEDED")],
    );
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["detail", "cancel", "detail", "checked:1f0c"]);
  });

  it("treats a payment that lands while cancelling as a (late) success", async () => {
    const h = harness(
      [candidate({ expired: true })],
      [order("AUTHENTICATION_NOT_NEEDED"), order("CAPTURED", [approved])],
    );
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["detail", "cancel", "detail", "apply:PAID"]);
  });

  it("fails an expired payment that never reached SePay without calling it", async () => {
    const h = harness([candidate({ expired: true, invoiceNumber: null })], []);
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["apply:EXPIRED"]);
  });

  it("never pays a mismatched order and reports it without data", async () => {
    const h = harness(
      [candidate()],
      [order("CAPTURED", [{ ...approved, transaction_amount: "1000" }])],
    );
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["detail", "checked:1f0c"]);
    expect(h.report).toHaveBeenCalledWith({
      kind: "order-mismatch",
      payment_id: candidate().paymentId,
      // The transaction amount differs, so no approved payment matches.
      reason: "NO_APPROVED_PAYMENT",
    });
  });

  it("isolates a SePay outage to one payment and paces the retry", async () => {
    const h = harness(
      [
        candidate(),
        candidate({ paymentId: "9f0c2b3a-8d4e-41f0-9a1b-0242ac120002" }),
      ],
      [
        new Error("ECONNRESET secret-ish detail"),
        order("CAPTURED", [approved]),
      ],
    );
    await reconcileSepayOnce(h, options);
    expect(h.calls).toEqual(["detail", "checked:1f0c", "detail", "apply:PAID"]);
    expect(h.report).toHaveBeenCalledWith({
      kind: "provider-unavailable",
      payment_id: candidate().paymentId,
    });
    expect(JSON.stringify(h.report.mock.calls)).not.toContain("ECONNRESET");
  });

  it("reports a failed poll query and keeps running", async () => {
    const h = harness([], []);
    (h.store.pollCandidates as jest.Mock).mockImplementationOnce(async () => {
      throw new Error("db down");
    });
    await reconcileSepayOnce(h, options);
    expect(h.report).toHaveBeenCalledWith({ kind: "poll-failed" });
  });

  it("runs passes on an interval and stops cleanly", async () => {
    const h = harness([], []);
    const loop = startSepayReconciler(h, { ...options, intervalMs: 5 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    await loop.stop();
    const passes = (h.store.pollCandidates as jest.Mock).mock.calls.length;
    expect(passes).toBeGreaterThan(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((h.store.pollCandidates as jest.Mock).mock.calls.length).toBe(
      passes,
    );
    expect(() =>
      startSepayReconciler(h, { ...options, intervalMs: 0 }),
    ).toThrow();
  });
});

describe("PAY-23 SePay HTTP client against a local stub", () => {
  async function stub(
    handler: (req: IncomingMessage, body: string) => [number, string],
  ): Promise<{
    server: Server;
    url: string;
    seen: { method: string; url: string; auth: string; body: string }[];
  }> {
    const seen: { method: string; url: string; auth: string; body: string }[] =
      [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({
          method: req.method ?? "",
          url: req.url ?? "",
          auth: req.headers.authorization ?? "",
          body,
        });
        const [status, text] = handler(req, body);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(text);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    return { server, url: `http://127.0.0.1:${port}`, seen };
  }
  const basic =
    "Basic " + Buffer.from("SP-TEST:spsk_test_key").toString("base64");

  it("reads order detail with Basic auth and maps 404 to a missing order", async () => {
    const s = await stub((req) =>
      req.url?.endsWith(INVOICE)
        ? [200, JSON.stringify(order("CAPTURED"))]
        : [404, "{}"],
    );
    const client = new SepayHttpClient({
      apiUrl: s.url,
      merchantId: "SP-TEST",
      secretKey: "spsk_test_key",
      timeoutMs: 2000,
    });
    try {
      expect(await client.orderDetail(INVOICE)).toEqual({
        found: true,
        body: order("CAPTURED"),
      });
      expect(await client.orderDetail("LAMU0")).toEqual({ found: false });
      expect(s.seen[0]).toMatchObject({
        method: "GET",
        url: "/v1/order/detail/" + INVOICE,
        auth: basic,
      });
    } finally {
      s.server.close();
    }
  });

  it.each([401, 403, 408, 429])(
    "does not hide cancellation HTTP %s as a state conflict",
    async (status) => {
      const s = await stub(() => [status, "{}"]);
      const client = new SepayHttpClient({
        apiUrl: s.url,
        merchantId: "SP-TEST",
        secretKey: "spsk_test_key",
        timeoutMs: 2000,
      });
      try {
        await expect(client.cancelOrder(INVOICE)).rejects.toThrow(
          "SePay HTTP " + status,
        );
      } finally {
        s.server.close();
      }
    },
  );

  it("honors the shared cancellation budget before issuing detail or cancel HTTP", async () => {
    const s = await stub(() => [200, JSON.stringify(order("CAPTURED"))]);
    const client = new SepayHttpClient({
      apiUrl: s.url,
      merchantId: "SP-TEST",
      secretKey: "spsk_test_key",
      timeoutMs: 2000,
    });
    const signal = AbortSignal.abort();
    try {
      await expect(client.orderDetail(INVOICE, signal)).rejects.toThrow(
        "SePay unreachable",
      );
      await expect(client.cancelOrder(INVOICE, signal)).rejects.toThrow(
        "SePay unreachable",
      );
      expect(s.seen).toEqual([]);
    } finally {
      s.server.close();
    }
  });

  it("cancels with a JSON body; a refused cancel is false, an outage throws", async () => {
    let status = 200;
    const s = await stub(() => [status, '{"message":"ok"}']);
    const client = new SepayHttpClient({
      apiUrl: s.url,
      merchantId: "SP-TEST",
      secretKey: "spsk_test_key",
      timeoutMs: 2000,
    });
    try {
      expect(await client.cancelOrder(INVOICE)).toBe(true);
      expect(s.seen[0]).toMatchObject({
        method: "POST",
        url: "/v1/order/cancel",
        auth: basic,
        body: JSON.stringify({ order_invoice_number: INVOICE }),
      });
      status = 400;
      expect(await client.cancelOrder(INVOICE)).toBe(false);
      status = 503;
      await expect(client.cancelOrder(INVOICE)).rejects.toThrow(
        "SePay HTTP 503",
      );
      await expect(client.orderDetail(INVOICE)).rejects.toThrow(
        "SePay HTTP 503",
      );
      status = 200;
    } finally {
      s.server.close();
    }
  });

  it("times out instead of hanging and rejects non-JSON bodies", async () => {
    const s = await stub(() => [200, "not json"]);
    const client = new SepayHttpClient({
      apiUrl: s.url,
      merchantId: "SP-TEST",
      secretKey: "spsk_test_key",
      timeoutMs: 2000,
    });
    try {
      await expect(client.orderDetail(INVOICE)).rejects.toThrow(
        "SePay response",
      );
    } finally {
      s.server.close();
    }
    const silent = createServer(() => {});
    await new Promise<void>((resolve) =>
      silent.listen(0, "127.0.0.1", resolve),
    );
    const port = (silent.address() as AddressInfo).port;
    const slow = new SepayHttpClient({
      apiUrl: `http://127.0.0.1:${port}`,
      merchantId: "SP-TEST",
      secretKey: "spsk_test_key",
      timeoutMs: 100,
    });
    try {
      await expect(slow.orderDetail(INVOICE)).rejects.toThrow(
        "SePay unreachable",
      );
    } finally {
      silent.closeAllConnections();
      silent.close();
    }
  });
});
