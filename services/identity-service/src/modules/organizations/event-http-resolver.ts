import { randomUUID } from "node:crypto";
import { fail } from "@lamu/runtime";
import type { EventContextResolver } from "./event-context";

// D09 internal Event provider. Identity reads only the organization that owns
// an event; it never trusts a client-supplied organization. No cache, no
// fixture fallback: every provider failure fails closed.
export function loadEventUrl(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.EVENT_URL?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid EVENT_URL");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid EVENT_URL");
  return raw.replace(/\/+$/, "");
}

export class HttpEventContextResolver implements EventContextResolver {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 1000,
  ) {}

  async resolve(eventId: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(
        `${this.baseUrl}/internal/events/${encodeURIComponent(eventId)}/authorization-context`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "X-Request-Id": randomUUID(),
          },
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch (error) {
      const name =
        error && typeof error === "object" && "name" in error
          ? (error as { name?: unknown }).name
          : undefined;
      if (name === "TimeoutError" || name === "AbortError")
        fail(504, "UPSTREAM_TIMEOUT", "Event resolver timed out");
      fail(502, "UPSTREAM_UNAVAILABLE", "Event resolver unavailable");
    }
    if (response.status === 404) fail(404, "NOT_FOUND", "Event not found");
    if (response.status !== 200)
      fail(502, "UPSTREAM_UNAVAILABLE", "Event resolver unavailable");
    try {
      return await response.json();
    } catch {
      fail(502, "UPSTREAM_UNAVAILABLE", "Invalid Event context");
    }
  }
}
