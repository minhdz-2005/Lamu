import { Controller, Get, Inject, Param, Res } from "@nestjs/common";
import type { Response } from "express";
import { type Config, fail } from "@lamu/runtime";
import { GATEWAY_CONFIG } from "../routes/proxy.service";
import { EVENT_URL } from "../routes/events.controller";

export const REGISTRATION_URL = Symbol("REGISTRATION_URL");

type Source = "event" | "organization" | "availability";
type Fetched = { status: number; body: unknown } | null;
type DetailsOrg = { name?: unknown; slug?: unknown };
interface PublicEvent {
  id: string;
  organization_id: string;
  [field: string]: unknown;
}

// API Composition (catalog §6, LN p.108): the event detail page needs one
// request. Read-only, no cross-service write; each source is fetched with its
// own timeout and a failed source becomes null + degraded_sources instead of
// failing the page. 502 only when nothing could be read.
@Controller("api/public/events")
export class EventDetailsController {
  constructor(
    @Inject(GATEWAY_CONFIG) private readonly config: Config,
    @Inject(EVENT_URL) private readonly eventUrl: string | undefined,
    @Inject(REGISTRATION_URL)
    private readonly registrationUrl: string | undefined,
  ) {}

  @Get(":slug/details") async details(
    @Param("slug") slug: string,
    @Res() res: Response,
  ) {
    const requestId = String(res.getHeader("X-Request-Id"));
    const degraded: Source[] = [];

    const fetched = this.eventUrl
      ? await this.get(
          this.eventUrl,
          "/public/events/" + encodeURIComponent(slug),
          requestId,
        )
      : null;
    // A slug that does not exist (or a DRAFT) is an answer, not an outage.
    if (fetched?.status === 404) fail(404, "NOT_FOUND", "Event not found");
    const event = fetched?.status === 200 ? asEvent(fetched.body) : null;
    if (!event) fail(502, "UPSTREAM_UNAVAILABLE", "Event details unavailable");

    const [organization, availability] = await Promise.all([
      this.organization(event, requestId),
      this.availability(event, requestId),
    ]);
    if (organization === null) degraded.push("organization");
    if (availability === null) degraded.push("availability");

    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({
      event,
      organization,
      availability,
      degraded: degraded.length > 0,
      degraded_sources: degraded,
    });
  }

  // Identity's /public/organizations is keyed by slug while Event stores
  // organization_id, so this reads Identity's internal id lookup. A failure is
  // one degraded source, not a failed page.
  private async organization(event: PublicEvent, requestId: string) {
    const res = await this.get(
      this.config.identityUrl,
      "/internal/organizations/" +
        encodeURIComponent(event.organization_id) +
        "/summary",
      requestId,
    );
    const row = res?.status === 200 ? (res.body as DetailsOrg | null) : null;
    return row && typeof row.name === "string" && typeof row.slug === "string"
      ? { name: row.name, slug: row.slug }
      : null;
  }

  private async availability(event: PublicEvent, requestId: string) {
    if (!this.registrationUrl) return null;
    const res = await this.get(
      this.registrationUrl,
      "/events/" + encodeURIComponent(event.id) + "/availability",
      requestId,
    );
    return res?.status === 200 && Array.isArray(res.body) ? res.body : null;
  }

  private async get(
    base: string,
    path: string,
    requestId: string,
  ): Promise<Fetched> {
    try {
      const res = await fetch(base.replace(/\/$/, "") + path, {
        headers: { "x-request-id": requestId },
        signal: AbortSignal.timeout(this.config.timeoutMs),
        redirect: "error",
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch {
      return null;
    }
  }
}

function asEvent(body: unknown): PublicEvent | null {
  const e = body as Partial<PublicEvent> | null;
  return e && typeof e.id === "string" && typeof e.organization_id === "string"
    ? (e as PublicEvent)
    : null;
}
