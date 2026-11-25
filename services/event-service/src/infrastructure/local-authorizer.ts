import { fail } from "@lamu/runtime";
import type { Authorizer, Permission, ResourceRef } from "../application/authorization.port";

// Development adapter (EVENT_AUTHORIZER=local), used when Identity is not
// running, e.g. by the smoke test. The default is IdentityAuthorizer.
// FAIL-CLOSED: it allows only when APP_ENV=local, so it can never open access
// in a shared or production environment.
export class LocalAuthorizer implements Authorizer {
  constructor(private readonly appEnv: string) {}

  async require(_userId: string, _permission: Permission, _resource: ResourceRef) {
    if (this.appEnv !== "local")
      fail(503, "SERVICE_UNAVAILABLE", "Authorization check not configured");
  }
}
