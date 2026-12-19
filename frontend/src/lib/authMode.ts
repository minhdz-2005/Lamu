export const authMode =
  process.env.NEXT_PUBLIC_AUTH_MODE === "real" ? "real" : "mock";
const uuidPattern =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const uuid = new RegExp(`^${uuidPattern}$`, "i");
export const isIdentityUuid = (value: unknown): value is string =>
  typeof value === "string" && value.length === 36 && uuid.test(value);
const org = `/organizations/${uuidPattern}`;
const members = `${org}/members`;
const sent = `${members}/invitations`;
const inbox = "/users/me/invitations";
// Event Service organizer API, also reached through the Gateway in real mode.
const orgEvents = `${org}/events`;
const event = `/events/${uuidPattern}`;
// Anonymous discovery: Event's public list and the Gateway composition used by
// the detail page (catalog §6). Slug rule BR-FMT-04.
const slug = "[a-z0-9](?:-?[a-z0-9]){2,59}";
const publicEvents = "/public/events";
const publicDetails = `/public/events/${slug}/details`;
// Registration & Ticketing (catalog §5) via the Gateway. Public reads mirror
// PublicTicketCatalogController (no JWT); the rest are JWT-guarded routes.
const et = `/events/${uuidPattern}`;
const reservations = `${et}/reservations`;
const reservation = `/reservations/${uuidPattern}`;
const ticketsBoard = `${et}/tickets`;
const ticketTypes = `${et}/ticket-types`;
const availability = `${et}/availability`;
const ticketType = `/ticket-types/${uuidPattern}`;
const myTickets = "/users/me/tickets";
const checkIn = "/tickets/check-in";
// Hộp thư thông báo của người dùng đang đăng nhập (Gateway -> Notification).
const myNotifications = "/users/me/notifications";
const markNotificationsRead = "/users/me/notifications/read";
// Trang công khai của tổ chức: Identity chiếu theo slug, không cần phiên.
const publicOrg = `/public/organizations/${slug}`;
const get = new RegExp(
  `^(?:/users/me|${inbox}|${org}|${members}|${sent}|${orgEvents}|${event}|${publicEvents}|${publicDetails}|${publicOrg}|${myTickets}|${myNotifications}|${reservation}|${ticketsBoard}|${ticketTypes}|${availability})$`,
);
const publicRoute = new RegExp(
  `^(?:${publicEvents}|${publicDetails}|${publicOrg}|${availability}|${ticketTypes})$`,
);
const post = new RegExp(
  `^(?:/auth/(?:register|login|refresh|logout|forgot-password|verify-reset-code|reset-password)|/users/me/(?:avatar/upload-intents|password|notifications/read)|/organizations|${org}/cover/upload-intents|${sent}|${sent}/${uuidPattern}/revoke|${inbox}/${uuidPattern}/(?:accept|decline)|/events|${event}/(?:publish|cancel)|${reservations}|${checkIn}|${ticketTypes}|/payments/(?:checkout|cancel))$`,
);
const put = new RegExp(
  `^(?:/users/me/avatar|${org}/cover|${members}/${uuidPattern}/roles)$`,
);
const patch = new RegExp(`^(?:${org}|${event}|${ticketType})$`);
const del = new RegExp(`^(?:${reservation})$`);
const boardRoute = new RegExp(`^${ticketsBoard}$`);
const paginated = new RegExp(
  `^(?:${members}|${sent}|${inbox}|${orgEvents}|${ticketsBoard})$`,
);
const matches = (pattern: RegExp, pathname: string) =>
  !/[\s%\\]/.test(pathname) && pattern.test(pathname);
export const identityPath = (path: string) => {
  const pathname = path.split("?")[0];
  return [get, post, put, patch, del].some((pattern) =>
    matches(pattern, pathname),
  );
};
export const allowsIdentityRequest = (method: string, pathname: string) =>
  (method === "GET" && matches(get, pathname)) ||
  (method === "POST" && matches(post, pathname)) ||
  (method === "PUT" && matches(put, pathname)) ||
  (method === "PATCH" && matches(patch, pathname)) ||
  (method === "DELETE" && matches(del, pathname));
export const paginatedIdentityPath = (pathname: string) =>
  matches(paginated, pathname);
/** Public routes: sent without a bearer token, never trigger a refresh. */
export const publicEventPath = (pathname: string) =>
  matches(publicRoute, pathname);
/** Query keys the same-origin proxy forwards for a GET path. */
export const identityQueryKeys = (pathname: string): readonly string[] =>
  pathname === publicEvents
    ? ["q", "from", "limit", "offset", "organization"]
    : pathname === myNotifications
      ? ["status", "unread", "limit", "offset"]
      : matches(boardRoute, pathname)
        ? ["limit", "offset", "status"]
        : paginatedIdentityPath(pathname)
          ? ["limit", "offset"]
          : [];
export const sessionKey = `lamu.session.v2.${authMode}`;
