import { isIdentityUuid } from "@/lib/authMode";
import type { InboxInvitation, InvitationAction } from "./invitationsData";

export function canRespondToInvitation(
  invitation: Pick<InboxInvitation, "status" | "roles" | "organization_id">,
  action: InvitationAction,
): boolean {
  if (invitation.status !== "PENDING") return false;
  if (action === "decline") return true;
  return invitation.roles.every((role) =>
    role.resource_type === "ORG"
      ? role.resource_id === invitation.organization_id &&
        (role.code === "OWNER" || role.code === "ADMIN")
      : role.resource_type === "EVENT" &&
          (role.code === "SPEAKER" || role.code === "ATTENDEE") &&
          isIdentityUuid(role.resource_id),
  );
}

export function lastInboxPage(total: number, limit: number): number {
  return Math.max(0, Math.ceil(total / limit) - 1);
}
