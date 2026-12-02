import { HttpException } from "@nestjs/common";
import {
  orgResource,
  eventResource,
} from "../services/event-service/src/application/authorization.port";
import { loadConfig } from "../services/event-service/src/config";
import { IdentityAuthorizer } from "../services/event-service/src/infrastructure/identity-authorizer";
import { LocalAuthorizer } from "../services/event-service/src/infrastructure/local-authorizer";

// IdentityAuthorizer against a fake fetch: request shape, fail-closed mapping.
const user = "22222222-2222-4222-8222-222222222222";
const org = "11111111-1111-4111-8111-111111111111";
const event = {
  id: "44444444-4444-4444-8444-444444444444",
  organization_id: org,
};

type Call = { url: string; init: RequestInit };
function fake(answer: (call: Call) => Promise<Response> | Response) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    return answer(call);
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

async function status(promise: Promise<unknown>) {
  try {
    await promise;
    return 200;
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const body = error.getResponse() as { code?: string };
    return `${error.getStatus()} ${body.code ?? ""}`.trim();
  }
}

describe("IdentityAuthorizer", () => {
  it("sends the D05 check with organization_id taken from the event row", async () => {
    const { calls, fetcher } = fake(() =>
      json(200, { allowed: true, reason: "PERMISSION_GRANTED" }),
    );
    const authz = new IdentityAuthorizer(
      "http://identity:8080/",
      1000,
      fetcher,
    );
    await authz.require(user, "event.publish", eventResource(event));
    expect(calls[0].url).toBe(
      "http://identity:8080/internal/authorization/check",
    );
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      user_id: user,
      organization_id: org,
      resource_type: "EVENT",
      resource_id: event.id,
      permission: "event.publish",
    });
    await authz.require(user, "event.create", orgResource(org));
    expect(JSON.parse(String(calls[1].init.body))).toMatchObject({
      resource_type: "ORG",
      resource_id: org,
      organization_id: org,
    });
  });

  it("maps denial to 403 and every other answer to an upstream error", async () => {
    const run = (answer: () => Promise<Response> | Response) =>
      status(
        new IdentityAuthorizer(
          "http://identity",
          1000,
          fake(answer).fetcher,
        ).require(user, "event.read", orgResource(org)),
      );
    expect(
      await run(() =>
        json(200, { allowed: false, reason: "NO_ACTIVE_MEMBERSHIP" }),
      ),
    ).toBe("403 FORBIDDEN");
    expect(await run(() => json(200, { allowed: "yes" }))).toBe(
      "502 UPSTREAM_UNAVAILABLE",
    );
    expect(
      await run(() => json(400, { error: { code: "VALIDATION_FAILED" } })),
    ).toBe("502 UPSTREAM_UNAVAILABLE");
    expect(await run(() => new Response("not json", { status: 200 }))).toBe(
      "502 UPSTREAM_UNAVAILABLE",
    );
    expect(await run(() => Promise.reject(new TypeError("ECONNREFUSED")))).toBe(
      "502 UPSTREAM_UNAVAILABLE",
    );
  });

  it("times out as 504 without waiting for Identity", async () => {
    const { fetcher } = fake(
      ({ init }) =>
        new Promise((_, reject) =>
          init.signal!.addEventListener("abort", () =>
            reject(new Error("aborted")),
          ),
        ),
    );
    const authz = new IdentityAuthorizer("http://identity", 20, fetcher);
    expect(
      await status(authz.require(user, "event.read", orgResource(org))),
    ).toBe("504 UPSTREAM_TIMEOUT");
  });
});

describe("authorizer selection (config)", () => {
  const base = { DATABASE_URL: "postgresql://u:p@db:5432/event_db" };
  it("defaults to Identity when IDENTITY_URL is set, local otherwise", () => {
    expect(
      loadConfig({ ...base, IDENTITY_URL: "http://identity:8080" }).authorizer,
    ).toBe("identity");
    expect(loadConfig(base).authorizer).toBe("local");
    expect(
      loadConfig({
        ...base,
        IDENTITY_URL: "http://identity:8080",
        EVENT_AUTHORIZER: "local",
      }).authorizer,
    ).toBe("local");
  });
  it("rejects identity without a URL and unknown modes", () => {
    expect(() => loadConfig({ ...base, EVENT_AUTHORIZER: "identity" })).toThrow(
      "IDENTITY_URL",
    );
    expect(() => loadConfig({ ...base, EVENT_AUTHORIZER: "open" })).toThrow(
      "EVENT_AUTHORIZER",
    );
  });
  it("local adapter stays fail-closed outside APP_ENV=local", async () => {
    expect(
      await status(
        new LocalAuthorizer("local").require(
          user,
          "event.read",
          orgResource(org),
        ),
      ),
    ).toBe(200);
    expect(
      await status(
        new LocalAuthorizer("production").require(
          user,
          "event.read",
          orgResource(org),
        ),
      ),
    ).toBe("503 SERVICE_UNAVAILABLE");
  });
});
