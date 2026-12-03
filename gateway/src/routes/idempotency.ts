// Writes the Gateway refuses without an Idempotency-Key. This is the code half
// of a rule whose normative half is the OpenAPI documents: a route is added here
// only when it declares the header, and tests/gateway-idempotency.spec.ts fails
// if the two lists drift apart.
export interface IdempotentWrite {
  readonly method: string;
  // Upstream path template, Gateway prefix removed, {param} for a path segment.
  readonly path: string;
}
export const IDEMPOTENT_WRITES: readonly IdempotentWrite[] = Object.freeze([
  { method: "POST", path: "/organizations" },
  { method: "PUT", path: "/organizations/{orgId}/members/{userId}/roles" },
  { method: "POST", path: "/organizations/{orgId}/members/invitations" },
  {
    method: "POST",
    path: "/organizations/{orgId}/members/invitations/{invitationId}/revoke",
  },
  { method: "POST", path: "/users/me/invitations/{invitationId}/accept" },
  { method: "POST", path: "/users/me/invitations/{invitationId}/decline" },
  // Catalog §Idempotency: the only Registration write that takes a key.
  { method: "POST", path: "/events/{eventId}/reservations" },
]);
const patterns = new Map<string, RegExp>(
  IDEMPOTENT_WRITES.map(({ path }) => [
    path,
    new RegExp(
      "^" +
        path
          .split("/")
          .map((segment) =>
            segment.startsWith("{")
              ? "[^/]+"
              : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          )
          .join("/") +
        "$",
    ),
  ]),
);
export function requiresIdempotencyKey(method: string, path: string): boolean {
  return IDEMPOTENT_WRITES.some(
    (write) => write.method === method && patterns.get(write.path)!.test(path),
  );
}
