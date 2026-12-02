import { fail } from "@lamu/runtime";
import type { Authorizer, Permission, ResourceRef } from "../application/authorization.port";
import { currentRequestId } from "./request-context";

// Adapter for Identity's single authorization point,
// POST /internal/authorization/check (Identity HTTP v1.2.0, D05).
// Event sends organization_id from its own event row, so Identity needs no
// call back to Event for this check. Fail-closed: anything other than an
// explicit {allowed: true} denies or errors; there is no retry and no cache.
export class IdentityAuthorizer implements Authorizer {
  constructor(
    private readonly identityUrl: string,
    private readonly timeoutMs: number,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async require(userId: string, permission: Permission, resource: ResourceRef) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const requestId = currentRequestId();
    if (requestId) headers["x-request-id"] = requestId;
    const signal = AbortSignal.timeout(this.timeoutMs);
    let result: unknown;
    try {
      const res = await this.fetcher(
        this.identityUrl.replace(/\/$/, "") + "/internal/authorization/check",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            user_id: userId,
            organization_id: resource.organizationId,
            resource_type: resource.type,
            resource_id: resource.id,
            permission,
          }),
          signal,
          redirect: "error",
        },
      );
      if (res.status !== 200) throw new Error("status " + res.status);
      result = await res.json();
    } catch {
      if (signal.aborted) fail(504, "UPSTREAM_TIMEOUT", "Identity request timed out");
      fail(502, "UPSTREAM_UNAVAILABLE", "Identity unavailable");
    }
    const allowed = (result as { allowed?: unknown } | null)?.allowed;
    if (allowed === true) return;
    if (allowed === false) fail(403, "FORBIDDEN", "Permission denied");
    fail(502, "UPSTREAM_UNAVAILABLE", "Identity returned an invalid answer");
  }
}
