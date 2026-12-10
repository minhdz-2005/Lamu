import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeNext } from "../src/lib/auth";
import { allowsIdentityRequest, identityPath } from "../src/lib/authMode";
import { proxyIdentity } from "../src/lib/identityProxy";
import { idKey } from "../src/lib/idKey";

const org = "b899e38d-3fcb-4568-9cf6-11d92bdbde40";
const user = "257093ad-c7d4-4a0d-97d6-aa7a36af0802";

test("Identity routing recognizes only supported paths; deep links accept literal UUIDs", () => {
  assert.ok(
    identityPath(
      `/organizations/${org}/members/invitations?limit=20&offset=40`,
    ),
  );
  assert.ok(identityPath("/users/me/invitations?offset=0"));
  assert.ok(!identityPath("/organizations/not-an-id/members"));
  assert.equal(sanitizeNext(`/organizations/${org}`), `/organizations/${org}`);
  assert.equal(sanitizeNext("/me/invitations"), "/me/invitations");
  assert.equal(sanitizeNext("/organizations?next=//evil.test"), "/events");
});

test("profile mutations expose only the required method and path pairs", () => {
  const routes = [
    ["/users/me/avatar/upload-intents", "POST"],
    ["/users/me/avatar", "PUT"],
    ["/users/me/password", "POST"],
    [`/organizations/${org}/cover/upload-intents`, "POST"],
    [`/organizations/${org}/cover`, "PUT"],
  ];
  for (const [path, method] of routes) {
    assert.ok(identityPath(path));
    for (const candidate of ["GET", "POST", "PUT", "PATCH", "DELETE"])
      assert.equal(
        allowsIdentityRequest(candidate, path),
        candidate === method,
      );
    assert.ok(!allowsIdentityRequest(method, path + "/"));
  }
  assert.ok(!allowsIdentityRequest("POST", "/users/me/password/reset"));
  assert.ok(allowsIdentityRequest("PATCH", `/organizations/${org}`));
  assert.ok(allowsIdentityRequest("GET", `/organizations/${org}`));
  assert.ok(!allowsIdentityRequest("PATCH", `/organizations/${org}/members`));
});

test("proxy forwards organization description and cover writes only at the contracted paths", async () => {
  const original = fetch;
  const observed: { path: string; method?: string; body?: BodyInit | null }[] =
    [];
  globalThis.fetch = async (url, init) => {
    observed.push({
      path: new URL(String(url)).pathname,
      method: init?.method,
      body: init?.body,
    });
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      "Bearer owner",
    );
    return Response.json({});
  };
  const detail = `/organizations/${org}`;
  try {
    const routes = [
      [detail, "PATCH", '{"description":null}'],
      [detail + "/cover/upload-intents", "POST", '{"expected_revision":"1"}'],
      [detail + "/cover", "PUT", `{"intent_id":"${user}"}`],
    ];
    for (const [path, method, body] of routes) {
      const request = (candidate: string, suffix = "") =>
        new Request("http://localhost/api/identity" + path + suffix, {
          method: candidate,
          headers: { authorization: "Bearer owner" },
          body,
        });
      const parts = path.slice(1).split("/");
      assert.equal((await proxyIdentity(request(method), parts)).status, 200);
      assert.equal((await proxyIdentity(request("DELETE"), parts)).status, 404);
      assert.equal(
        (await proxyIdentity(request(method, "?limit=1"), parts)).status,
        400,
      );
    }
    assert.deepEqual(
      observed,
      routes.map(([path, method, body]) => ({
        path: "/api" + path,
        method,
        body,
      })),
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("proxy forwards pagination, role replacement and idempotency, with a private response", async () => {
  const original = globalThis.fetch;
  const path = ["organizations", org, "members", "invitations"];
  const base = "http://localhost/api/identity/";
  const read = base + path.join("/");
  const writePath = ["organizations", org, "members", user, "roles"];
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json(
      { status: "OK" },
      {
        status: init?.method === "PUT" ? 409 : 200,
        headers: { "cache-control": "public", "set-cookie": "unsafe=1" },
      },
    );
  };
  try {
    const headers = {
      authorization: "Bearer example",
      cookie: "session=example",
      "idempotency-key": "key",
      "x-user-id": user,
    };
    const response = await proxyIdentity(
      new Request(read + "?limit=20&offset=40", { headers }),
      path,
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match(
      calls[0].url,
      /\/api\/organizations\/.*\/members\/invitations\?limit=20&offset=40$/,
    );
    const replaced = await proxyIdentity(
      new Request(base + writePath.join("/"), {
        method: "PUT",
        headers,
        body: '{"roles":[]}',
      }),
      writePath,
    );
    assert.equal(replaced.status, 409);
    assert.equal(calls[1].init?.body, '{"roles":[]}');
    const passed = new Headers(calls[1].init?.headers);
    assert.equal(passed.get("idempotency-key"), "key");
    assert.equal(passed.get("authorization"), "Bearer example");
    assert.equal(passed.get("cookie"), null);
    assert.equal(passed.get("x-user-id"), null);
    for (const query of [
      "?offset=0&offset=10",
      "?email=secret",
      "?limit=101",
      "?offset=-1",
    ]) {
      assert.equal(
        (await proxyIdentity(new Request(read + query), path)).status,
        400,
      );
    }
    const oversized = new Request(base + writePath.join("/"), {
      method: "PUT",
      body: " ".repeat(65537),
    });
    assert.equal((await proxyIdentity(oversized, writePath)).status, 413);
    assert.equal(
      (
        await proxyIdentity(new Request(read), [
          "organizations",
          "..",
          "members",
        ])
      ).status,
      404,
    );
    assert.equal(
      (
        await proxyIdentity(new Request(read), [
          "organizations",
          org + "/members/invitations",
        ])
      ).status,
      404,
    );
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("organizer event API goes through the Gateway only at the Event Service paths", () => {
  const event = "c3f1a6e2-5b7d-4e8a-9f10-2a3b4c5d6e7f";
  const routes: Array<[string, string[]]> = [
    [`/organizations/${org}/events`, ["GET"]],
    [`/events/${event}`, ["GET", "PATCH"]],
    ["/events", ["POST"]],
    [`/events/${event}/publish`, ["POST"]],
    [`/events/${event}/cancel`, ["POST"]],
  ];
  for (const [path, methods] of routes) {
    assert.ok(identityPath(path));
    for (const candidate of ["GET", "POST", "PUT", "PATCH", "DELETE"])
      assert.equal(
        allowsIdentityRequest(candidate, path),
        methods.includes(candidate),
        `${candidate} ${path}`,
      );
  }
  assert.ok(identityPath(`/organizations/${org}/events?limit=100`));
  // Registration-owned catalog reads are public on the Gateway, not on the mock.
  assert.ok(identityPath(`/events/${event}/availability`));
  assert.ok(identityPath(`/events/${event}/ticket-types`));
  assert.ok(!identityPath("/events/not-an-id/publish"));
});

test("registration flows go through the Gateway with exact method gates", () => {
  const event = "c3f1a6e2-5b7d-4e8a-9f10-2a3b4c5d6e7f";
  const reservation = "d3f1a6e2-5b7d-4e8a-9f10-2a3b4c5d6e7f";
  const ticketType = "e3f1a6e2-5b7d-4e8a-9f10-2a3b4c5d6e7f";
  const routes: Array<[string, string[]]> = [
    [`/events/${event}/reservations`, ["POST"]],
    [`/reservations/${reservation}`, ["GET", "DELETE"]],
    ["/users/me/tickets", ["GET"]],
    [`/events/${event}/tickets`, ["GET"]],
    ["/tickets/check-in", ["POST"]],
    [`/events/${event}/ticket-types`, ["GET", "POST"]],
    [`/events/${event}/availability`, ["GET"]],
    [`/ticket-types/${ticketType}`, ["PATCH"]],
  ];
  for (const [path, methods] of routes) {
    assert.ok(identityPath(path), path);
    for (const candidate of ["GET", "POST", "PUT", "PATCH", "DELETE"])
      assert.equal(
        allowsIdentityRequest(candidate, path),
        methods.includes(candidate),
        `${candidate} ${path}`,
      );
  }
  assert.ok(!identityPath("/reservations/not-an-id"));
  assert.ok(!allowsIdentityRequest("DELETE", `/events/${event}/reservations`));
});

test("idKey returns a UUID for the reservation Idempotency-Key", () => {
  assert.match(idKey(), /^[0-9a-f-]{36}$/);
});

test("public event routes go through the proxy anonymously with their own query rules", async () => {
  const list = "/public/events";
  const details = "/public/events/hoi-thao-2026/details";
  assert.ok(identityPath(list + "?q=abc&limit=20"));
  assert.ok(allowsIdentityRequest("GET", details));
  assert.ok(!allowsIdentityRequest("POST", list));
  assert.ok(!identityPath("/public/events/Bad_Slug/details"));
  assert.ok(!identityPath("/public/events/hoi-thao")); // detail page uses the composition
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ items: [], total: 0 });
  };
  try {
    const base = "http://localhost/api/identity";
    const ok = await proxyIdentity(
      new Request(base + list + "?q=h%E1%BB%99i&from=2026-12-01T00:00:00.000Z&limit=20&offset=0", {
        headers: { authorization: "Bearer example" },
      }),
      ["public", "events"],
    );
    assert.equal(ok.status, 200);
    assert.match(calls[0].url, /\/api\/public\/events\?q=.*&from=.*&limit=20&offset=0$/);
    // Public routes never carry the user's token to the Gateway.
    assert.equal(new Headers(calls[0].init?.headers).get("authorization"), null);
    // Anonymous means GET only: the ticket-type write on a public-shaped path is
    // JWT-guarded on the Gateway and must keep the bearer token.
    const event = "c3f1a6e2-5b7d-4e8a-9f10-2a3b4c5d6e7f";
    const write = await proxyIdentity(
      new Request(base + `/events/${event}/ticket-types`, {
        method: "POST",
        headers: { authorization: "Bearer example", "content-type": "application/json" },
        body: '{"name":"Ve som"}',
      }),
      ["events", event, "ticket-types"],
    );
    assert.equal(write.status, 200);
    assert.equal(
      new Headers(calls[1].init?.headers).get("authorization"),
      "Bearer example",
    );
    await proxyIdentity(
      new Request(base + `/events/${event}/availability`, {
        headers: { authorization: "Bearer example" },
      }),
      ["events", event, "availability"],
    );
    assert.equal(
      new Headers(calls[2].init?.headers).get("authorization"),
      null,
    );
    for (const query of ["?status=DRAFT", "?from=2026-12-01", "?q=" + "x".repeat(201), "?q=a&q=b"])
      assert.equal(
        (await proxyIdentity(new Request(base + list + query), ["public", "events"])).status,
        400,
      );
    // The detail composition takes no query (?degraded= is mock-only).
    const parts = details.slice(1).split("/");
    assert.equal((await proxyIdentity(new Request(base + details + "?degraded=x"), parts)).status, 400);
    assert.equal((await proxyIdentity(new Request(base + details), parts)).status, 200);
  } finally {
    globalThis.fetch = original;
  }
});

test("notification inbox and public organization routes keep their own gates", async () => {
  const inbox = "/users/me/notifications";
  const read = "/users/me/notifications/read";
  const orgPage = "/public/organizations/hoi-der";
  assert.ok(identityPath(inbox + "?status=SENT&unread=1&limit=10&offset=0"));
  assert.ok(!identityPath(inbox + "/extra"));
  assert.ok(!allowsIdentityRequest("GET", read));
  assert.ok(allowsIdentityRequest("POST", read));
  assert.ok(!allowsIdentityRequest("DELETE", inbox));
  assert.ok(allowsIdentityRequest("GET", orgPage));
  assert.ok(!allowsIdentityRequest("POST", orgPage));
  assert.ok(identityPath("/public/events?organization=6a2f1c3d-4b5e-4a6f-8a9b-0c1d2e3f4a5b"));

  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ items: [], total: 0, unread: 0 });
  };
  try {
    const base = "http://localhost/api/identity";
    await proxyIdentity(
      new Request(base + inbox + "?status=SENT&unread=1&limit=10&offset=20", {
        headers: { authorization: "Bearer example" },
      }),
      ["users", "me", "notifications"],
    );
    assert.match(
      calls[0].url,
      /\/api\/users\/me\/notifications\?status=SENT&unread=1&limit=10&offset=20$/,
    );
    // The inbox belongs to the session, so the bearer must reach the Gateway.
    assert.equal(new Headers(calls[0].init?.headers).get("authorization"), "Bearer example");
    await proxyIdentity(new Request(base + "/public/events?organization=6a2f1c3d-4b5e-4a6f-8a9b-0c1d2e3f4a5b&limit=12"), [
      "public",
      "events",
    ]);
    assert.match(calls[1].url, /organization=6a2f1c3d-4b5e-4a6f-8a9b-0c1d2e3f4a5b&limit=12$/);
    assert.equal(new Headers(calls[1].init?.headers).get("authorization"), null);
    await proxyIdentity(new Request(base + orgPage), ["public", "organizations", "hoi-der"]);
    assert.match(calls[2].url, /\/api\/public\/organizations\/hoi-der$/);
    assert.equal(new Headers(calls[2].init?.headers).get("authorization"), null);
    // Unlisted query keys never reach the Gateway; the value rules belong to
    // Event (tests/event-public-query.spec.ts) and Identity.
    for (const query of ["?page=1", "?order=asc"])
      assert.equal(
        (await proxyIdentity(new Request(base + inbox + query), ["users", "me", "notifications"])).status,
        400,
      );
    assert.equal(
      (await proxyIdentity(new Request(base + "/public/events?organization=acme"), ["public", "events"])).status,
      200,
    );
    // The proxy owns the key list only; Event is what rejects a non-UUID value.
    assert.match(calls[3].url, /\/api\/public\/events\?organization=acme$/);
    assert.equal((await proxyIdentity(new Request(base + orgPage + "?limit=1"), ["public", "organizations", "hoi-der"])).status, 400);
  } finally {
    globalThis.fetch = original;
  }
});
