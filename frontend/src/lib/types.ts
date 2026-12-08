// Shape khớp docs/api/catalog.md. Field UI đọc đều có trong contract, không tự thêm.

export type ErrorCode =
  | import("../../../shared/contracts/http/generated/identity").components["schemas"]["Error"]["error"]["code"]
  | "VALIDATION_FAILED"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "CONFLICT"
  | "SOLD_OUT"
  | "SALES_CLOSED"
  | "TIME_LOCKED"
  | "EMAIL_TAKEN"
  | "SLUG_TAKEN"
  | "ALREADY_CHECKED_IN"
  | "TICKET_VOIDED"
  | "UPSTREAM_UNAVAILABLE";

export interface ApiErrorBody {
  error: { code: ErrorCode; message: string; request_id: string };
}

export type AuthTokens =
  import("../../../shared/contracts/http/generated/identity").components["schemas"]["Tokens"];

type IdentitySchemas = import("../../../shared/contracts/http/generated/identity").components["schemas"];
export type Avatar = IdentitySchemas["MediaDisplay"];
type IdentityMembership = IdentitySchemas["Profile"]["memberships"][number];
// Older cached profiles may omit the description and cover.
export type Membership = Pick<IdentityMembership, "organization_id" | "name" | "slug"> &
  Partial<Pick<IdentityMembership, "description" | "cover">> & { roles: string[] };

// Cached profiles written before avatar support can omit the media field.
export type MeProfile = Pick<
  IdentitySchemas["Profile"],
  "id" | "email" | "display_name"
> & { memberships: Membership[]; avatar?: Avatar };

export type EventStatus = "DRAFT" | "PUBLISHED" | "CANCELLED";
export type TicketTypeStatus = "ACTIVE" | "CLOSED";
export type TicketStatus = "ISSUED" | "USED" | "VOIDED";
export type ReservationStatus = "HELD" | "CONFIRMED" | "RELEASED";
export type PaymentStatus = "PENDING" | "SUCCEEDED" | "FAILED" | null;

export interface PublicEventListItem {
  id: string;
  slug: string;
  title: string;
  starts_at: string;
  /** Catalog shape; absent from Event's real list until a source is agreed. */
  organization_slug?: string;
  organization_id?: string;
}

export interface OrganizerEvent {
  id: string;
  title: string;
  slug: string;
  status: EventStatus;
  starts_at: string;
}

export interface Venue {
  name: string;
  address: string;
}

export interface EventDetail {
  id: string;
  slug: string;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  timezone: string;
  venue: Venue;
  status: EventStatus;
  organization_id: string;
}

/** `GET /events/{eventId}` (bàn tổ chức) thêm `version` cho If-Match của PATCH. */
export interface ManageableEventDetail extends EventDetail {
  version: number;
}

export interface AvailabilityItem {
  ticket_type_id: string;
  name: string;
  price: string;
  currency: string;
  capacity: number;
  sold: number;
  reserved: number;
  available: number;
  sales_open: boolean;
  sales_start: string;
  sales_end: string;
  status: TicketTypeStatus;
}

export interface OrganizationInfo {
  name: string;
  slug: string;
}

export interface EventDetailsComposition {
  event: EventDetail | null;
  organization: OrganizationInfo | null;
  availability: AvailabilityItem[] | null;
  degraded: boolean;
  degraded_sources: string[];
}

export interface IssuedTicket {
  ticket_id: string;
  code: string;
  ticket_type_name: string;
  status: TicketStatus;
}

export interface FreeReservationResult {
  registration_id: string;
  tickets: IssuedTicket[];
  status?: undefined;
}

export interface HeldReservationResult {
  reservation_id: string;
  status: "HELD";
  expires_at: string;
  total_amount: string;
  currency: string;
}

export type ReservationCreateResult =
  | FreeReservationResult
  | HeldReservationResult;

export interface ReservationState {
  status: ReservationStatus;
  expires_at: string;
  items: {
    ticket_type_id: string;
    name: string;
    quantity: number;
    unit_price: string;
  }[];
  total_amount: string;
  payment_status: PaymentStatus;
}

export interface MyTicket {
  ticket_id: string;
  code: string;
  event_id: string;
  event_title: string | null;
  event_slug: string | null;
  event_starts_at: string | null;
  event_status: EventStatus | null;
  ticket_type_name: string;
  status: TicketStatus;
  checked_in_at: string | null;
}

export interface EventTicketRow {
  ticket_id: string;
  code: string;
  ticket_type_name: string;
  status: TicketStatus;
  checked_in_at: string | null;
}

export interface CheckInResult {
  ticket_id: string;
  status: "USED";
  checked_in_at: string;
  event_id: string;
  event_title: string;
  ticket_type_name: string;
}

export interface Paged<T> {
  items: T[];
  total: number;
}

// Trang công khai của tổ chức: Identity v1.6.0 thêm `id` để lọc sự kiện và
// `description` để giới thiệu đơn vị.
type IdentityPublicOrganization = IdentitySchemas["PublicOrganization"];
export type PublicOrganization = IdentityPublicOrganization;

// Hộp thư thông báo của người dùng đang đăng nhập:
// shared/contracts/http/gateway-notification.openapi.json.
export type NotificationStatus = "PENDING" | "SENT" | "FAILED";
export type NotificationKind =
  | "RegistrationConfirmed"
  | "TicketIssued"
  | "ReservationReleased"
  | "BookingCancelled";
export interface NotificationItem {
  id: string;
  event_type: NotificationKind;
  template_key: string;
  status: NotificationStatus;
  read_at: string | null;
  created_at: string;
  payload: Record<string, unknown>;
}
export interface MyNotifications {
  items: NotificationItem[];
  total: number;
  unread: number;
}
export interface NotificationsReadResult {
  marked_read: number;
  unread: number;
}
