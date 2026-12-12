import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AuthorizationUnavailableError } from "../services/payment-service/src/application/ops-refund";
import { IdentityRefundAuthorizer } from "../services/payment-service/src/infrastructure/identity.client";

const ACTOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EVENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REQUEST = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ask = {
  actorUserId: ACTOR,
  eventId: EVENT,
  organizationId: ORG,
  requestId: REQUEST,
};

const reply = (status: number, body: unknown) =>
  jest.fn(async () => new Response(JSON.stringify(body), { status }));

// PAY-16 adapter for Identity POST /internal/authorization/check
// (BR-RBAC-01/02). Fail-closed: only an explicit {allowed:true} allows.
describe("PAY-16 Identity refund authorizer", () => {
  it("asks for payment.refund on the EVENT scope with the payment's own organization", async () => {
    const fetcher = reply(200, { allowed: true, reason: "ALLOWED" });
    const authorizer = new IdentityRefundAuthorizer(
      "http://identity:8080/",
      1000,
      fetcher as unknown as typeof fetch,
    );
    await expect(authorizer.authorizeRefund(ask)).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://identity:8080/internal/authorization/check");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.headers).toEqual({
      "content-type": "application/json",
      "x-request-id": REQUEST,
    });
    expect(JSON.parse(String(init.body))).toEqual({
      user_id: ACTOR,
      organization_id: ORG,
      resource_type: "EVENT",
      resource_id: EVENT,
      permission: "payment.refund",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("omits the request ID header when there is none", async () => {
    const fetcher = reply(200, { allowed: true });
    await new IdentityRefundAuthorizer(
      "http://identity:8080",
      1000,
      fetcher as unknown as typeof fetch,
    ).authorizeRefund({ ...ask, requestId: null });
    const init = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toEqual({ "content-type": "application/json" });
  });

  it("returns false only for an explicit {allowed:false}", async () => {
    const authorizer = new IdentityRefundAuthorizer(
      "http://identity:8080",
      1000,
      reply(200, {
        allowed: false,
        reason: "NOT_MEMBER",
      }) as unknown as typeof fetch,
    );
    await expect(authorizer.authorizeRefund(ask)).resolves.toBe(false);
  });

  it.each([
    ["a 500", reply(500, { allowed: true })],
    ["a 400", reply(400, { allowed: false })],
    ["a 204", jest.fn(async () => new Response(null, { status: 204 }))],
    ["a missing answer", reply(200, { reason: "ALLOWED" })],
    ["a string answer", reply(200, { allowed: "true" })],
    ["a null body", reply(200, null)],
    [
      "a non-JSON body",
      jest.fn(async () => new Response("<html>", { status: 200 })),
    ],
    [
      "a network error",
      jest.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    ],
  ])("fails closed on %s", async (_name, fetcher) => {
    const authorizer = new IdentityRefundAuthorizer(
      "http://identity:8080",
      1000,
      fetcher as unknown as typeof fetch,
    );
    const error = await authorizer.authorizeRefund(ask).catch((e) => e);
    expect(error).toBeInstanceOf(AuthorizationUnavailableError);
    // Never carries upstream details out of the adapter.
    expect(error.message).toBe("Identity authorization unavailable");
  });

  describe("on a real socket", () => {
    let server: Server;
    let url: string;
    beforeAll(async () => {
      server = createServer(() => {
        // Never answers: a hung Identity.
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    });

    it("gives up after the configured timeout", async () => {
      const started = Date.now();
      const error = await new IdentityRefundAuthorizer(url, 100)
        .authorizeRefund(ask)
        .catch((e) => e);
      expect(error).toBeInstanceOf(AuthorizationUnavailableError);
      expect(Date.now() - started).toBeLessThan(2000);
    });
  });

  it.each([0, -1, 1.5, 60001])("rejects timeout %s", (timeout) => {
    expect(
      () => new IdentityRefundAuthorizer("http://identity:8080", timeout),
    ).toThrow("Invalid Identity timeout");
  });
});
