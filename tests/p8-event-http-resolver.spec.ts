import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { HttpException } from "@nestjs/common";
import {
  HttpEventContextResolver,
  loadEventUrl,
} from "../services/identity-service/src/modules/organizations/event-http-resolver";

const eventId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000001";

async function start(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    return { status: http.getStatus(), body: http.getResponse() };
  }
  throw new Error("Expected resolver to fail closed");
}

describe("P8 Identity HTTP Event context resolver", () => {
  it("validates EVENT_URL and normalizes trailing slashes", () => {
    expect(loadEventUrl({})).toBeUndefined();
    expect(loadEventUrl({ EVENT_URL: "   " })).toBeUndefined();
    expect(loadEventUrl({ EVENT_URL: "http://event-service:8080/" })).toBe(
      "http://event-service:8080",
    );
    for (const bad of [
      "not-a-url",
      "ftp://event-service:8080",
      "http://user:pass@event-service:8080",
      "http://event-service:8080/?x=1",
      "http://event-service:8080/#fragment",
    ])
      expect(() => loadEventUrl({ EVENT_URL: bad })).toThrow(
        "Invalid EVENT_URL",
      );
  });

  it("calls the internal D09 provider with no cache and validates response shape", async () => {
    const seen: IncomingMessage[] = [];
    const server = await start((req, res) => {
      seen.push(req);
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          event_id: eventId,
          organization_id: organizationId,
        }),
      );
    });
    try {
      const resolver = new HttpEventContextResolver(server.url, 500);
      await expect(resolver.resolve(eventId)).resolves.toEqual({
        event_id: eventId,
        organization_id: organizationId,
      });
      expect(seen).toHaveLength(1);
      expect(seen[0].method).toBe("GET");
      expect(seen[0].url).toBe(
        `/internal/events/${eventId}/authorization-context`,
      );
      expect(seen[0].headers.accept).toBe("application/json");
      expect(seen[0].headers["x-request-id"]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(seen[0].headers.authorization).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("maps provider failures to the D09 error contract", async () => {
    let mode = "missing";
    const server = await start((_req, res) => {
      if (mode === "missing") {
        res.statusCode = 404;
        res.end("{}");
      } else if (mode === "invalid-json") {
        res.statusCode = 200;
        res.end("not json");
      } else {
        res.statusCode = Number(mode);
        res.end("{}");
      }
    });
    try {
      const resolver = new HttpEventContextResolver(server.url, 500);
      mode = "missing";
      expect(await failure(resolver.resolve(eventId))).toEqual({
        status: 404,
        body: { code: "NOT_FOUND", message: "Event not found" },
      });
      for (const status of [400, 429, 500, 503]) {
        mode = String(status);
        const result = await failure(resolver.resolve(eventId));
        expect(result.status).toBe(502);
        expect(result.body).toEqual({
          code: "UPSTREAM_UNAVAILABLE",
          message: "Event resolver unavailable",
        });
      }
      mode = "invalid-json";
      expect(await failure(resolver.resolve(eventId))).toEqual({
        status: 502,
        body: {
          code: "UPSTREAM_UNAVAILABLE",
          message: "Invalid Event context",
        },
      });
    } finally {
      await server.close();
    }
  });

  it("times out with 504 and fails closed with 502 when the provider is unreachable", async () => {
    const slow = await start((_req, res) => {
      setTimeout(() => {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            event_id: eventId,
            organization_id: organizationId,
          }),
        );
      }, 250);
    });
    try {
      const resolver = new HttpEventContextResolver(slow.url, 50);
      expect(await failure(resolver.resolve(eventId))).toEqual({
        status: 504,
        body: { code: "UPSTREAM_TIMEOUT", message: "Event resolver timed out" },
      });
    } finally {
      await slow.close();
    }
    const offline = await start((_req, res) => res.end("{}"));
    const offlineUrl = offline.url;
    await offline.close();
    const resolver = new HttpEventContextResolver(offlineUrl, 500);
    expect(await failure(resolver.resolve(eventId))).toEqual({
      status: 502,
      body: {
        code: "UPSTREAM_UNAVAILABLE",
        message: "Event resolver unavailable",
      },
    });
  });
});
