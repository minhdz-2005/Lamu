import {
  AuthorizationUnavailableError,
  type RefundAuthorization,
  type RefundAuthorizer,
} from "../application/ops-refund";

const MAX_TIMEOUT_MS = 60000;

// Adapter for Identity's single authorization point,
// POST /internal/authorization/check (BR-RBAC-01/02). Payment sends the
// organization_id stored on its own payment row, so neither Identity nor
// Payment calls Event (DEC-06). Fail-closed: only an explicit
// {allowed: true} allows, {allowed: false} denies, anything else (status,
// body, network, timeout) is unavailable. No retry, no cache.
export class IdentityRefundAuthorizer implements RefundAuthorizer {
  private readonly endpoint: string;

  constructor(
    identityUrl: string,
    private readonly timeoutMs: number,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > MAX_TIMEOUT_MS
    )
      throw new Error("Invalid Identity timeout");
    this.endpoint =
      identityUrl.replace(/\/+$/, "") + "/internal/authorization/check";
  }

  async authorizeRefund(ask: RefundAuthorization): Promise<boolean> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (ask.requestId) headers["x-request-id"] = ask.requestId;
    let answer: unknown;
    try {
      const response = await this.fetcher(this.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          user_id: ask.actorUserId,
          organization_id: ask.organizationId,
          resource_type: "EVENT",
          resource_id: ask.eventId,
          permission: "payment.refund",
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
      if (response.status !== 200) throw new Error("unexpected status");
      answer = await response.json();
    } catch {
      throw new AuthorizationUnavailableError();
    }
    const allowed = (answer as { allowed?: unknown } | null)?.allowed;
    if (allowed === true) return true;
    if (allowed === false) return false;
    throw new AuthorizationUnavailableError();
  }
}
