import { fail } from "@lamu/runtime";
import type { Authorizer, Permission, ResourceRef } from "../application/authorization.port";

// Placeholder adapter until Identity's POST /internal/authorization/check is
// wired (it needs the EVENT-scope resolver, D09, agreed with Identity).
// FAIL-CLOSED: it allows only when APP_ENV=local, so it can never open access
// in a shared or production environment.
export class LocalAuthorizer implements Authorizer {
  constructor(private readonly appEnv: string) {}

  async require(_userId: string, _permission: Permission, _resource: ResourceRef) {
    if (this.appEnv !== "local")
      fail(503, "SERVICE_UNAVAILABLE", "Authorization check not configured");
  }
}
