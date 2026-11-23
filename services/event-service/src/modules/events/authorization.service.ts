import { Injectable } from "@nestjs/common";
import { fail } from "@lamu/runtime";
import type { EventConfig } from "../../config";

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

// Single place every mutation/read asks "may this user do X on Y?".
// Phase 5 replaces the body with POST {IDENTITY_URL}/internal/authorization/check.
// Until then it is FAIL-CLOSED outside APP_ENV=local, so this stub can never
// open access in a shared or production environment.
@Injectable()
export class AuthorizationService {
  constructor(private readonly config: EventConfig) {}

  async require(
    _userId: string,
    _permission: Permission,
    _resource: ResourceRef,
  ): Promise<void> {
    if (this.config.appEnv !== "local")
      fail(503, "SERVICE_UNAVAILABLE", "Authorization check not configured");
  }
}
