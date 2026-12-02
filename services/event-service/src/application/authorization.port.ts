// Dependency inversion: use cases depend on this port, not on how the answer
// is obtained. IdentityAuthorizer (POST /internal/authorization/check) and
// LocalAuthorizer (local development only) both implement it; the composition
// root (events.module.ts) picks one.

export type Permission =
  | "event.create"
  | "event.read"
  | "event.update"
  | "event.publish"
  | "event.cancel";

export interface ResourceRef {
  type: "ORG" | "EVENT";
  id: string;
  /** Owning organization. For ORG it equals id; for EVENT it comes from
   *  event_db, never from the caller. */
  organizationId: string;
}

export interface Authorizer {
  /** Resolves when allowed; throws an HTTP error (403/502/503/504) otherwise. */
  require(userId: string, permission: Permission, resource: ResourceRef): Promise<void>;
}

export const AUTHORIZER = Symbol("AUTHORIZER");

export const orgResource = (organizationId: string): ResourceRef => ({
  type: "ORG",
  id: organizationId,
  organizationId,
});

export const eventResource = (event: { id: string; organization_id: string }): ResourceRef => ({
  type: "EVENT",
  id: event.id,
  organizationId: event.organization_id,
});
