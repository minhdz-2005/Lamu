// Dependency inversion: use cases depend on this port, not on how the answer
// is obtained. Today LocalAuthorizer (infrastructure) implements it; the
// Identity adapter (POST /internal/authorization/check) will be another
// implementation bound to the same token, without changing EventsService.

export type Permission =
  | "event.create"
  | "event.read"
  | "event.update"
  | "event.publish"
  | "event.cancel";

export interface ResourceRef {
  type: "ORG" | "EVENT";
  id: string;
}

export interface Authorizer {
  /** Resolves when allowed; throws an HTTP error (403/503) otherwise. */
  require(userId: string, permission: Permission, resource: ResourceRef): Promise<void>;
}

export const AUTHORIZER = Symbol("AUTHORIZER");
