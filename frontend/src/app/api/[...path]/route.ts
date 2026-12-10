import { createHash, randomUUID } from "node:crypto";

import {
  HttpError,
  HOLD_SECONDS,
  PAYMENT_DELAY_SECONDS,
  availabilityFor,
  cancelEvent,
  canManageEvent,
  confirmReservation,
  consumeRefresh,
  db,
  eventSnapshot,
  findUserByToken,
  hasPermission,
  inventoryOf,
  issueTokens,
  membershipsOf,
  mockPasswordHash,
  releaseReservation,
  revokeRefresh,
  salesOpen,
  settleReservation,
  totals,
  verifyMockPassword,
  type EventRecord,
  type Reservation,
  type TicketType,
  type User,
} from "@/mock/store";
import type { NextRequest } from "next/server";
import { avatarFormats, maxAvatarBytes } from "@/lib/avatar";
import { isIdentityUuid } from "@/lib/authMode";
import { isValidSlug } from "@/lib/format";
import { emptyCover, maxCoverBytes, validOrganizationDescription } from "@/lib/organizationProfile";
import { validPassword } from "@/features/auth/validation";

type Ctx = { params: Promise<{ path: string[] }> };

function json(payload: unknown, status = 200, requestId = "") {
  return Response.json(payload, { status, headers: { "X-Request-Id": requestId } });
}

function fail(status: number, code: string, message: string, requestId: string) {
  return json({ error: { code, message, request_id: requestId } }, status, requestId);
}

function iso(date: Date): string {
  return date.toISOString();
}

const localTime = new Intl.DateTimeFormat("vi-VN", {
  hour: "2-digit",
  minute: "2-digit",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "Asia/Ho_Chi_Minh",
});

/** Message cho nhân viên cửa, dùng giờ địa phương thay vì RFC3339. */
function hhmm(isoString: string | null): string {
  if (!isoString) return "—";
  const date = new Date(isoString);
  return Number.isNaN(date.getTime()) ? isoString : localTime.format(date);
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text) return {};
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "VALIDATION_FAILED", "Body không phải JSON hợp lệ.");
  }
}

function requireUser(req: Request): User {
  const user = findUserByToken(req.headers.get("authorization"));
  if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Chưa đăng nhập.");
  return user;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function mockMediaUrl(req: Request, id: string, cover = false) {
  const url = new URL(req.url);
  // Next can normalize the request URL to localhost while the browser uses 127.0.0.1.
  url.host = req.headers.get("host") ?? url.host;
  return new URL(`/api/${cover ? "mock-cover" : "mock-avatar"}/${id}`, url).href;
}

function descriptionOf(value: unknown) {
  const description = typeof value === "string" ? value.trim() || null : value;
  if (!validOrganizationDescription(description))
    throw new HttpError(400, "VALIDATION_FAILED", "Mô tả tổ chức không hợp lệ.");
  return description;
}

function asNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function pageOf(url: URL) {
  const limit = Math.min(100, Math.max(1, asNumber(url.searchParams.get("limit")) || 20));
  const offset = Math.max(0, asNumber(url.searchParams.get("offset")));
  return { limit, offset };
}

function reservationView(reservation: Reservation) {
  const store = db();
  return {
    status: reservation.status,
    expires_at: reservation.expires_at,
    items: reservation.items.map((item) => ({
      ticket_type_id: item.ticket_type_id,
      name: store.ticketTypes.find((t) => t.id === item.ticket_type_id)?.name ?? item.ticket_type_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
    })),
    total_amount: reservation.total_amount,
    currency: reservation.currency,
    payment_status: reservation.payment_status,
  };
}

function ticketsOfEvent(eventId: string) {
  return db().tickets.filter((t) => t.event_id === eventId);
}

function publicEventItem(event: EventRecord) {
  const org = db().organizations.find((o) => o.id === event.organization_id);
  return {
    id: event.id,
    slug: event.slug,
    title: event.title,
    starts_at: event.starts_at,
    organization_slug: org?.slug ?? "",
  };
}

async function handle(req: NextRequest, path: string[]): Promise<Response> {
  const requestId = req.headers.get("x-request-id") ?? `req-${randomUUID().slice(0, 8)}`;
  const method = req.method.toUpperCase();
  const url = new URL(req.url);
  const joined = path.join("/");
  const store = db();

  // ---------------- Identity ----------------
  if (method === "POST" && joined === "auth/register") {
    const body = await readBody(req);
    const email = asString(body.email).trim().toLowerCase();
    const password = asString(body.password);
    const displayName = asString(body.display_name).trim();
    if (!email.includes("@") || !validPassword(password) || !displayName) {
      throw new HttpError(400, "VALIDATION_FAILED", "Email, mật khẩu (≥ 8 ký tự) và tên hiển thị là bắt buộc.");
    }
    if (store.users.some((u) => u.email === email)) {
      throw new HttpError(409, "EMAIL_TAKEN", "Email này đã có tài khoản.");
    }
    const user: User = { id: randomUUID(), email, display_name: displayName, password_hash: mockPasswordHash(password), status: "ACTIVE" };
    store.users.push(user);
    return json({ user_id: user.id }, 200, requestId);
  }

  if (method === "POST" && joined === "auth/login") {
    const body = await readBody(req);
    const email = asString(body.email).trim().toLowerCase();
    const password = asString(body.password);
    const user = store.users.find((u) => u.email === email);
    if (!user || !validPassword(password) || !verifyMockPassword(user, password)) {
      throw new HttpError(401, "UNAUTHENTICATED", "Email hoặc mật khẩu không đúng.");
    }
    if (user.status === "LOCKED") throw new HttpError(403, "FORBIDDEN", "Tài khoản bị khóa. Liên hệ ban tổ chức demo.");
    return json(issueTokens(user), 200, requestId);
  }

  if (method === "POST" && joined === "auth/refresh") {
    const body = await readBody(req);
    const user = consumeRefresh(asString(body.refresh_token));
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Refresh token không còn hiệu lực.");
    return json(issueTokens(user), 200, requestId);
  }

  if (method === "POST" && joined === "auth/logout") {
    const body = await readBody(req);
    revokeRefresh(asString(body.refresh_token));
    return json({ status: "OK" }, 200, requestId);
  }

  if (method === "GET" && joined === "users/me") {
    const user = requireUser(req);
    const memberships = membershipsOf(user.id).map((m) => {
      const org = store.organizations.find((o) => o.id === m.organization_id);
      return { organization_id: m.organization_id, name: org?.name ?? "", slug: org?.slug ?? "", roles: m.roles,
        description: org?.description ?? null, cover: org?.cover ?? emptyCover };
    });
    return json({ id: user.id, email: user.email, display_name: user.display_name, memberships,
      avatar: user.avatar ?? { url: null, revision: "0" } }, 200, requestId);
  }

  if (method === "POST" && joined === "users/me/password") {
    requireUser(req);
    const body = await readBody(req);
    const user = requireUser(req);
    const current = asString(body.current_password);
    const next = asString(body.new_password);
    if (Object.keys(body).length !== 2 || !validPassword(current) || !validPassword(next))
      throw new HttpError(400, "VALIDATION_FAILED", "Mật khẩu cần từ 8 đến 128 ký tự.");
    const window = Math.floor(Date.now() / 900_000);
    const previous = store.passwordAttempts.get(user.id);
    const count = previous?.window === window ? previous.count + 1 : 1;
    store.passwordAttempts.set(user.id, { window, count });
    if (count > 5) {
      const response = fail(429, "RATE_LIMITED", "Bạn đã thử quá nhiều lần.", requestId);
      response.headers.set("Retry-After", String(Math.ceil(((window + 1) * 900_000 - Date.now()) / 1000)));
      return response;
    }
    if (!verifyMockPassword(user, current))
      throw new HttpError(400, "CURRENT_PASSWORD_INCORRECT", "Mật khẩu hiện tại không đúng.");
    user.password_hash = mockPasswordHash(next);
    const at = iso(new Date());
    for (const session of store.sessions)
      if (session.user_id === user.id && !session.revoked_at) session.revoked_at = at;
    const response = json({ status: "OK" }, 200, requestId);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  const coverPath = path[0] === "organizations" && path[2] === "cover";
  const coverIntent = coverPath && path.length === 4 && path[3] === "upload-intents";
  const coverCommit = coverPath && path.length === 3;
  function coverTarget(user: User) {
    if (!isIdentityUuid(path[1])) throw new HttpError(400, "VALIDATION_FAILED", "Mã tổ chức không hợp lệ.");
    const org = store.organizations.find((row) => row.id === path[1]);
    if (!org) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy tổ chức.");
    if (!hasPermission(user, org.id, "org.profile.update"))
      throw new HttpError(403, "FORBIDDEN", "Không có quyền cập nhật tổ chức.");
    return org;
  }

  if (method === "POST" && (joined === "users/me/avatar/upload-intents" || coverIntent)) {
    const body = await readBody(req);
    const user = requireUser(req);
    if (Object.keys(body).length !== 1 || !/^\d{1,18}$/.test(asString(body.expected_revision)))
      throw new HttpError(400, "VALIDATION_FAILED", "Phiên bản ảnh không hợp lệ.");
    const org = coverIntent ? coverTarget(user) : undefined;
    const revision = (org ? org.cover : user.avatar)?.revision ?? "0";
    if (BigInt(asString(body.expected_revision)) !== BigInt(revision))
      throw new HttpError(409, "REVISION_CONFLICT", "Phiên bản ảnh đã thay đổi.");
    const id = randomUUID(), expiresAt = Date.now() + 15 * 60_000;
    store.avatarIntents.set(id, { userId: user.id, orgId: org?.id, revision, expiresAt });
    return json({
      intent_id: id, expected_revision: revision, expires_at: iso(new Date(expiresAt)),
      upload_url: mockMediaUrl(req, id, coverIntent), cloud_name: "mock",
      api_key: "mock", params: {
        timestamp: Math.floor(Date.now() / 1000), public_id: id,
        overwrite: false, upload_preset: "mock", signature: "mock",
      },
    }, 200, requestId);
  }

  if (["mock-avatar", "mock-cover"].includes(path[0]) && path.length === 2) {
    const intent = store.avatarIntents.get(path[1]);
    const cover = path[0] === "mock-cover";
    if (!intent || Boolean(intent.orgId) !== cover) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy ảnh.");
    const maxBytes = cover ? maxCoverBytes : maxAvatarBytes;
    if (method === "GET" && intent.image && intent.committed)
      return new Response(intent.image, { headers: { "Content-Type": intent.image.type } });
    if (method === "POST" && !intent.image && intent.expiresAt > Date.now()) {
      if (Number(req.headers.get("content-length")) > maxBytes + 8192)
        throw new HttpError(413, "VALIDATION_FAILED", "Ảnh quá lớn.");
      const form = await req.formData();
      const image = form.get("file");
      if (!(image instanceof File) || !image.size || image.size > maxBytes || !avatarFormats.includes(image.type))
        throw new HttpError(400, "VALIDATION_FAILED", "Ảnh không hợp lệ.");
      if (intent.image) throw new HttpError(409, "CONFLICT", "Ảnh đã được tải lên.");
      intent.image = image;
      return json({ status: "OK" }, 200, requestId);
    }
    throw new HttpError(404, "NOT_FOUND", "Không tìm thấy ảnh.");
  }

  if (method === "PUT" && (joined === "users/me/avatar" || coverCommit)) {
    const body = await readBody(req);
    const user = requireUser(req);
    const id = asString(body.intent_id);
    if (Object.keys(body).length !== 1 || !isIdentityUuid(id))
      throw new HttpError(400, "VALIDATION_FAILED", "Lượt tải ảnh không hợp lệ.");
    const org = coverCommit ? coverTarget(user) : undefined;
    const intent = store.avatarIntents.get(id);
    if (!intent || intent.userId !== user.id || intent.orgId !== org?.id)
      throw new HttpError(404, "NOT_FOUND", "Không tìm thấy lượt tải ảnh.");
    if (intent.committed) return json(intent.committed, 200, requestId);
    if (intent.expiresAt <= Date.now() || !intent.image)
      throw new HttpError(409, "INTENT_CONFLICT", "Lượt tải ảnh không còn khả dụng.");
    if (intent.revision !== ((org ? org.cover : user.avatar)?.revision ?? "0"))
      throw new HttpError(409, "REVISION_CONFLICT", "Phiên bản ảnh đã thay đổi.");
    const media = { url: mockMediaUrl(req, id, coverCommit), revision: (BigInt(intent.revision) + 1n).toString() };
    intent.committed = media;
    if (org) org.cover = media;
    else user.avatar = media;
    return json(media, 200, requestId);
  }

  if (method === "POST" && joined === "organizations") {
    const user = requireUser(req);
    const body = await readBody(req);
    const name = asString(body.name).trim();
    const explicit = body.slug === undefined ? null : asString(body.slug).trim().toLowerCase();
    if (!name || Array.from(name).length > 100 || (explicit !== null &&
        (explicit.length < 3 || explicit.length > 63 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(explicit))) ||
        Object.keys(body).some((field) => !["name", "slug", "description"].includes(field)))
      throw new HttpError(400, "VALIDATION_FAILED", "Tên hoặc slug tổ chức không hợp lệ.");
    const description = descriptionOf(body.description === undefined ? null : body.description);
    const key = req.headers.get("idempotency-key");
    if (!key) throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "Cần có Idempotency-Key.");
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(key))
      throw new HttpError(400, "VALIDATION_FAILED", "Idempotency-Key không hợp lệ.");
    const cacheKey = `create-org:${user.id}:${key}`;
    const payload = JSON.stringify({ name, slug: explicit, ...(description === null ? {} : { description }) });
    const previous = store.idempotency[cacheKey];
    if (previous) {
      const { payload: saved, id } = JSON.parse(previous);
      if (!membershipsOf(user.id).some((row) => row.organization_id === id))
        throw new HttpError(403, "FORBIDDEN", "Bạn không thuộc tổ chức này.");
      if (saved !== payload) throw new HttpError(409, "CONFLICT", "Idempotency-Key đã được sử dụng.");
      return json({ organization_id: id }, 201, requestId);
    }
    const base = name.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    let slug = explicit ?? (base ? (base.length < 3 ? `org-${base}` : base) : "organization").slice(0, 63).replace(/-+$/g, "");
    if (store.organizations.some((o) => o.slug === slug)) {
      if (explicit !== null) throw new HttpError(409, "SLUG_TAKEN", "Đường dẫn (slug) này đã tồn tại.");
      slug = `${slug.slice(0, 26).replace(/-+$/g, "")}-${randomUUID()}`;
    }
    const id = randomUUID();
    store.organizations.push({ id, name, slug, description, cover: emptyCover, created_by: user.id });
    store.memberships.push({ id: randomUUID(), organization_id: id, user_id: user.id, status: "ACTIVE", roles: ["OWNER"] });
    store.idempotency[cacheKey] = JSON.stringify({ payload, id });
    return json({ organization_id: id }, 201, requestId);
  }

  if (method === "GET" && path[0] === "public" && path[1] === "organizations") {
    const org = store.organizations.find((o) => o.slug === path[2]);
    if (!org) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy tổ chức.");
    return json(
      { id: org.id, name: org.name, slug: org.slug, description: org.description ?? null, cover: org.cover ?? emptyCover },
      200,
      requestId,
    );
  }

  if (method === "GET" && path[0] === "organizations" && path[2] === "members") {
    const user = requireUser(req);
    const orgId = path[1];
    if (!hasPermission(user, orgId, "org.member.read")) throw new HttpError(403, "FORBIDDEN", "Không có quyền xem thành viên.");
    const members = store.memberships
      .filter((m) => m.organization_id === orgId)
      .map((m) => {
        const u = store.users.find((x) => x.id === m.user_id);
        return { user_id: m.user_id, display_name: u?.display_name ?? "", status: m.status, roles: m.roles };
      });
    return json({ items: members, total: members.length }, 200, requestId);
  }

  if (method === "GET" && path[0] === "organizations" && path.length === 2) {
    const user = requireUser(req);
    const org = store.organizations.find((o) => o.id === path[1]);
    if (!org) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy tổ chức.");
    const membership = store.memberships.find((m) => m.organization_id === org.id && m.user_id === user.id);
    if (!membership) throw new HttpError(403, "FORBIDDEN", "Bạn không thuộc tổ chức này.");
    return json({ id: org.id, name: org.name, slug: org.slug, my_roles: membership.roles,
      description: org.description ?? null, cover: org.cover ?? emptyCover }, 200, requestId);
  }

  if (method === "PATCH" && path[0] === "organizations" && path.length === 2) {
    requireUser(req);
    const body = await readBody(req);
    if (!Object.hasOwn(body, "description") || Object.keys(body).length !== 1)
      throw new HttpError(400, "VALIDATION_FAILED", "Cần có trường mô tả tổ chức.");
    const description = descriptionOf(body.description);
    const org = coverTarget(requireUser(req));
    org.description = description;
    return json({ description: org.description }, 200, requestId);
  }

  if (method === "GET" && path[0] === "organizations" && path[2] === "events") {
    const user = requireUser(req);
    const orgId = path[1];
    if (!hasPermission(user, orgId, "event.read")) throw new HttpError(403, "FORBIDDEN", "Bạn không có quyền xem event của tổ chức này.");
    const statusFilter = url.searchParams.get("status");
    const items = store.events
      .filter((e) => e.organization_id === orgId && (!statusFilter || e.status === statusFilter))
      .map((e) => ({ id: e.id, title: e.title, slug: e.slug, status: e.status, starts_at: e.starts_at }));
    return json({ items, total: items.length }, 200, requestId);
  }

  // ---------------- Event ----------------
  if (method === "POST" && joined === "events") {
    const user = requireUser(req);
    const body = await readBody(req);
    const orgId = asString(body.organization_id);
    const org = store.organizations.find((o) => o.id === orgId);
    if (!org) throw new HttpError(404, "NOT_FOUND", "Tổ chức không tồn tại.");
    if (!hasPermission(user, orgId, "event.create")) throw new HttpError(403, "FORBIDDEN", "Bạn không có quyền tạo event.");
    const title = asString(body.title).trim();
    const slug = asString(body.slug).trim().toLowerCase();
    const startsAt = asString(body.starts_at);
    const endsAt = asString(body.ends_at);
    if (!title || !slug || !startsAt || !endsAt) {
      throw new HttpError(400, "VALIDATION_FAILED", "title, slug, starts_at, ends_at là bắt buộc.");
    }
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      throw new HttpError(400, "VALIDATION_FAILED", "ends_at phải sau starts_at.");
    }
    const venue = (body.venue ?? {}) as { name?: string; address?: string };
    // Giống Event Service: không dùng Idempotency-Key, slug trùng trong tổ chức chặn tạo hai lần.
    if (store.events.some((e) => e.organization_id === orgId && e.slug === slug)) {
      throw new HttpError(409, "SLUG_TAKEN", "Đường dẫn (slug) này đã tồn tại trong tổ chức.");
    }
    const event: EventRecord = {
      id: randomUUID(), organization_id: orgId, created_by: user.id, title, slug,
      description: asString(body.description), status: "DRAFT", starts_at: startsAt, ends_at: endsAt,
      timezone: asString(body.timezone) || "Asia/Ho_Chi_Minh",
      venue: { name: asString(venue.name), address: asString(venue.address) }, version: 1,
    };
    store.events.push(event);
    return json({ event_id: event.id, version: event.version }, 201, requestId);
  }

  if (method === "GET" && path[0] === "events" && path.length === 2) {
    const user = requireUser(req);
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (!canManageEvent(user, event, "event.read")) throw new HttpError(403, "FORBIDDEN", "Không có quyền xem event này.");
    return json({ ...event }, 200, requestId);
  }

  // Cùng quy tắc với Event Service (domain/event.ts planUpdate + If-Match):
  // CANCELLED chỉ đọc, PUBLISHED khoá slug và giờ, version lệch thì 409.
  if (method === "PATCH" && path[0] === "events" && path.length === 2) {
    const user = requireUser(req);
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (!canManageEvent(user, event, "event.update")) throw new HttpError(403, "FORBIDDEN", "Không có quyền sửa event này.");
    const raw = req.headers.get("if-match") ?? "";
    const match = /^"?([1-9]\d{0,14})"?$/.exec(raw.trim());
    if (!match) throw new HttpError(400, "VALIDATION_FAILED", "Thiếu hoặc sai header If-Match.");
    if (Number(match[1]) !== event.version)
      throw new HttpError(409, "CONFLICT", "Bản ghi đã thay đổi ở nơi khác, tải lại rồi thử lại.");
    const body = await readBody(req);
    const allowed = ["title", "slug", "description", "starts_at", "ends_at", "venue"];
    if (!Object.keys(body).some((field) => allowed.includes(field)))
      throw new HttpError(400, "VALIDATION_FAILED", "Cần ít nhất một field để sửa.");
    const published = event.status === "PUBLISHED";
    const changes: Partial<EventRecord> = {};
    if (body.title !== undefined) {
      const title = asString(body.title).trim();
      if (!title || Array.from(title).length > 120)
        throw new HttpError(400, "VALIDATION_FAILED", "title phải dài 1–120 ký tự.");
      if (title !== event.title) changes.title = title;
    }
    if (body.slug !== undefined) {
      const slug = asString(body.slug).trim().toLowerCase();
      if (!isValidSlug(slug))
        throw new HttpError(400, "VALIDATION_FAILED", "Slug chỉ dùng a-z, 0-9, dấu `-`, dài 3–60 ký tự.");
      if (slug !== event.slug) {
        if (published) throw new HttpError(409, "CONFLICT", "Không đổi được slug sau publish.");
        if (store.events.some((e) => e.organization_id === event.organization_id && e.slug === slug && e.id !== event.id))
          throw new HttpError(409, "SLUG_TAKEN", "Đường dẫn (slug) này đã tồn tại trong tổ chức.");
        changes.slug = slug;
      }
    }
    if (body.description !== undefined) {
      const description = asString(body.description).trim();
      if (!description || description.length > 2000)
        throw new HttpError(400, "VALIDATION_FAILED", "description phải dài 1–2000 ký tự.");
      if (description !== event.description) changes.description = description;
    }
    for (const field of ["starts_at", "ends_at"] as const) {
      if (body[field] === undefined) continue;
      const value = asString(body[field]);
      if (Number.isNaN(new Date(value).getTime()))
        throw new HttpError(400, "VALIDATION_FAILED", `${field} không phải thời gian hợp lệ.`);
      if (new Date(value).getTime() !== new Date(event[field]).getTime()) {
        if (published) throw new HttpError(409, "TIME_LOCKED", "Event đã publish nên không đổi được giờ.");
        changes[field] = value;
      }
    }
    if (changes.starts_at || changes.ends_at) {
      const start = new Date(changes.starts_at ?? event.starts_at).getTime();
      const end = new Date(changes.ends_at ?? event.ends_at).getTime();
      if (end <= start) throw new HttpError(400, "VALIDATION_FAILED", "ends_at phải sau starts_at.");
    }
    if (body.venue !== undefined) {
      const venue = (body.venue ?? {}) as { name?: unknown; address?: unknown };
      if (typeof venue !== "object" || Array.isArray(venue))
        throw new HttpError(400, "VALIDATION_FAILED", "venue phải là object {name, address}.");
      const next = { name: asString(venue.name).slice(0, 200), address: asString(venue.address).slice(0, 500) };
      if (next.name !== event.venue.name || next.address !== event.venue.address) changes.venue = next;
    }
    if (Object.keys(changes).length === 0)
      return json({ event_id: event.id, version: event.version }, 200, requestId);
    Object.assign(event, changes);
    event.version += 1;
    return json({ event_id: event.id, version: event.version }, 200, requestId);
  }

  if (method === "POST" && path[0] === "events" && path[2] === "publish") {
    const user = requireUser(req);
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (!canManageEvent(user, event, "event.publish")) throw new HttpError(403, "FORBIDDEN", "Không có quyền publish event.");
    if (event.status !== "DRAFT") throw new HttpError(409, "CONFLICT", "Event không ở trạng thái DRAFT.");
    event.status = "PUBLISHED";
    event.version += 1;
    return json({ status: "PUBLISHED" }, 200, requestId);
  }

  if (method === "POST" && path[0] === "events" && path[2] === "cancel") {
    const user = requireUser(req);
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (!canManageEvent(user, event, "event.cancel")) throw new HttpError(403, "FORBIDDEN", "Không có quyền hủy event.");
    const body = await readBody(req);
    const reason = asString(body.reason).trim();
    if (!reason) throw new HttpError(400, "VALIDATION_FAILED", "Lý do hủy là bắt buộc.");
    if (event.status === "CANCELLED") throw new HttpError(409, "CONFLICT", "Event đã bị hủy trước đó.");
    return json({ status: "CANCELLED", ...cancelEvent(event, reason) }, 200, requestId);
  }

  if (method === "GET" && joined === "public/events") {
    const { limit, offset } = pageOf(url);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const from = url.searchParams.get("from");
    // Event v0.5.0: ?organization=<uuid> là cách trang công khai của tổ chức lọc sự kiện.
    const organization = url.searchParams.get("organization");
    if (organization && !isIdentityUuid(organization))
      throw new HttpError(400, "VALIDATION_FAILED", "organization phải là một UUID.");
    // Giống Event publicList: danh sách công khai chỉ có PUBLISHED. Event đã
    // publish rồi bị hủy vẫn xem qua slug (publiclyVisible), không xuất hiện ở đây.
    let items = store.events.filter((e) => e.status === "PUBLISHED");
    if (organization) items = items.filter((e) => e.organization_id === organization.toLowerCase());
    if (q) items = items.filter((e) => e.title.toLowerCase().includes(q) || e.slug.includes(q));
    if (from) items = items.filter((e) => new Date(e.starts_at).getTime() >= new Date(from).getTime());
    const sorted = [...items].sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
    return json(
      { items: sorted.slice(offset, offset + limit).map(publicEventItem), total: sorted.length },
      200,
      requestId,
    );
  }

  if (method === "GET" && path[0] === "public" && path[1] === "events" && path[3] === "details") {
    const event = store.events.find((e) => e.slug === path[2]);
    if (!event || event.status === "DRAFT") throw new HttpError(404, "NOT_FOUND", "Không tìm thấy sự kiện.");
    const org = store.organizations.find((o) => o.id === event.organization_id) ?? null;
    // ?degraded=availability|organization|event để demo nhánh degraded của Gateway.
    const degradedParam = (url.searchParams.get("degraded") ?? "").split(",").filter(Boolean);
    const eventView = degradedParam.includes("event") ? null : { ...event };
    const organization = degradedParam.includes("organization") ? null : org && { name: org.name, slug: org.slug };
    const availability = degradedParam.includes("availability") ? null : availabilityFor(event.id);
    const degraded_sources = degradedParam;
    return json(
      { event: eventView, organization, availability, degraded: degraded_sources.length > 0, degraded_sources },
      200,
      requestId,
    );
  }

  if (method === "GET" && path[0] === "public" && path[1] === "events" && path.length === 3) {
    const event = store.events.find((e) => e.slug === path[2]);
    if (!event || event.status !== "PUBLISHED") throw new HttpError(404, "NOT_FOUND", "Không tìm thấy sự kiện.");
    return json(
      {
        id: event.id, title: event.title, slug: event.slug, description: event.description,
        starts_at: event.starts_at, ends_at: event.ends_at, timezone: event.timezone,
        venue: event.venue, status: event.status, organization_id: event.organization_id,
      },
      200,
      requestId,
    );
  }

  // ---------------- Registration ----------------
  if (method === "POST" && path[0] === "events" && path[2] === "ticket-types") {
    const user = requireUser(req);
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (!canManageEvent(user, event, "event.update")) throw new HttpError(403, "FORBIDDEN", "Không có quyền thêm loại vé.");
    if (event.status !== "PUBLISHED") throw new HttpError(409, "CONFLICT", "Publish event trước khi mở bán.");
    const body = await readBody(req);
    const name = asString(body.name).trim();
    const capacity = asNumber(body.capacity);
    const price = asString(body.price) || "0.00";
    const salesStart = asString(body.sales_start);
    const salesEnd = asString(body.sales_end);
    if (!name || capacity < 1 || !salesStart || !salesEnd) {
      throw new HttpError(400, "VALIDATION_FAILED", "name, capacity ≥ 1, sales_start, sales_end là bắt buộc.");
    }
    if (new Date(salesEnd).getTime() <= new Date(salesStart).getTime()) {
      throw new HttpError(400, "VALIDATION_FAILED", "sales_end phải sau sales_start.");
    }
    const id = randomUUID();
    store.ticketTypes.push({
      id, event_id: event.id, name, price, currency: asString(body.currency) || "VND",
      capacity, sales_start: salesStart, sales_end: salesEnd, status: "ACTIVE",
    });
    store.inventory.push({ ticket_type_id: id, capacity, sold: 0, reserved: 0 });
    return json({ ticket_type_id: id }, 200, requestId);
  }

  if (method === "GET" && path[0] === "events" && path[2] === "ticket-types") {
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (event.status !== "PUBLISHED") throw new HttpError(409, "CONFLICT", "Event chưa publish.");
    return json(
      store.ticketTypes
        .filter((t) => t.event_id === event.id)
        .map((t) => ({ id: t.id, name: t.name, price: t.price, currency: t.currency, status: t.status, sales_start: t.sales_start, sales_end: t.sales_end })),
      200,
      requestId,
    );
  }

  // Cùng quy tắc với Registration (TicketTypeService.patch): sales_end phải sau
  // sales_start sau khi ghép field, capacity chỉ được tăng.
  if (method === "PATCH" && path[0] === "ticket-types" && path.length === 2) {
    const user = requireUser(req);
    const type = store.ticketTypes.find((t) => t.id === path[1]);
    if (!type) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy loại vé.");
    const event = store.events.find((e) => e.id === type.event_id);
    if (!event || !canManageEvent(user, event, "event.update"))
      throw new HttpError(403, "FORBIDDEN", "Không có quyền sửa loại vé này.");
    const body = await readBody(req);
    const allowed = ["price", "status", "sales_start", "sales_end", "capacity"];
    if (!Object.keys(body).some((field) => allowed.includes(field)))
      throw new HttpError(400, "VALIDATION_FAILED", "Cần ít nhất một field để sửa.");
    if (body.price !== undefined && !/^\d{1,10}(\.\d{1,2})?$/.test(asString(body.price)))
      throw new HttpError(400, "VALIDATION_FAILED", "price không hợp lệ.");
    if (body.status !== undefined && !["ACTIVE", "CLOSED"].includes(asString(body.status)))
      throw new HttpError(400, "VALIDATION_FAILED", "status chỉ nhận ACTIVE hoặc CLOSED.");
    const salesStart = body.sales_start === undefined ? type.sales_start : asString(body.sales_start);
    const salesEnd = body.sales_end === undefined ? type.sales_end : asString(body.sales_end);
    if (Number.isNaN(new Date(salesStart).getTime()) || Number.isNaN(new Date(salesEnd).getTime()))
      throw new HttpError(400, "VALIDATION_FAILED", "sales_start/sales_end không phải thời gian hợp lệ.");
    if (new Date(salesEnd).getTime() <= new Date(salesStart).getTime())
      throw new HttpError(400, "VALIDATION_FAILED", "sales_end phải sau sales_start.");
    const inv = inventoryOf(type.id);
    if (body.capacity !== undefined) {
      const capacity = asNumber(body.capacity);
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000)
        throw new HttpError(400, "VALIDATION_FAILED", "capacity là số nguyên 1–100000.");
      if (capacity < inv.capacity)
        throw new HttpError(409, "CONFLICT", `Capacity chỉ được tăng (hiện tại ${inv.capacity}).`);
      inv.capacity = capacity;
      type.capacity = capacity;
    }
    if (body.price !== undefined) type.price = asString(body.price);
    if (body.status !== undefined) type.status = asString(body.status) as TicketType["status"];
    if (body.sales_start !== undefined) type.sales_start = salesStart;
    if (body.sales_end !== undefined) type.sales_end = salesEnd;
    return json({ status: "OK" }, 200, requestId);
  }

  if (method === "GET" && path[0] === "events" && path[2] === "availability") {    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (event.status !== "PUBLISHED") throw new HttpError(409, "CONFLICT", "Event chưa publish.");
    return json(availabilityFor(event.id), 200, requestId);
  }

  if (method === "GET" && path[0] === "events" && path[2] === "tickets") {
    const user = requireUser(req);
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    if (!canManageEvent(user, event, "event.read")) throw new HttpError(403, "FORBIDDEN", "Không có quyền xem bảng vé.");
    const { limit, offset } = pageOf(url);
    const statusFilter = url.searchParams.get("status");
    let rows = ticketsOfEvent(event.id);
    if (statusFilter) rows = rows.filter((t) => t.status === statusFilter);
    const items = rows.slice(offset, offset + limit).map((t) => ({
      ticket_id: t.id, code: t.code, ticket_type_name:
        store.ticketTypes.find((x) => x.id === t.ticket_type_id)?.name ?? "",
      status: t.status, checked_in_at: t.checked_in_at,
    }));
    return json({ items, total: rows.length }, 200, requestId);
  }

  if (method === "POST" && path[0] === "events" && path[2] === "reservations") {
    const user = requireUser(req);
    const event = store.events.find((e) => e.id === path[1]);
    if (!event) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy event.");
    const key = req.headers.get("idempotency-key");
    if (!key) throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "Thiếu header Idempotency-Key.");
    const body = await readBody(req);
    const rawItems = Array.isArray(body.items) ? (body.items as { ticket_type_id?: string; quantity?: number }[]) : [];
    const payloadHash = createHash("sha256")
      .update(JSON.stringify(rawItems.map((i) => ({ id: asString(i.ticket_type_id), qty: asNumber(i.quantity) }))))
      .digest("hex");
    const existingRecord = store.reservationIdempotency[key];
    if (existingRecord) {
      if (
        existingRecord.user_id !== user.id ||
        existingRecord.event_id !== event.id ||
        existingRecord.payload_hash !== payloadHash
      ) {
        throw new HttpError(409, "CONFLICT", "Idempotency-Key đã dùng cho yêu cầu khác.");
      }
      const existing = store.reservations.find((r) => r.id === existingRecord.reservation_id);
      if (existing) {
        settleReservation(existing);
        return json(viewOfCreateResult(existing), 200, requestId);
      }
    }
    if (event.status !== "PUBLISHED") throw new HttpError(409, "SALES_CLOSED", "Sự kiện chưa mở bán hoặc đã đóng bán.");
    if (!rawItems.length) throw new HttpError(400, "VALIDATION_FAILED", "Chọn ít nhất một loại vé.");

    const items = rawItems.map((item) => {
      const type = store.ticketTypes.find((t) => t.id === asString(item.ticket_type_id) && t.event_id === event.id);
      if (!type) throw new HttpError(404, "NOT_FOUND", "Loại vé không thuộc sự kiện này.");
      const quantity = asNumber(item.quantity);
      if (quantity < 1 || quantity > 10) throw new HttpError(400, "VALIDATION_FAILED", "Mỗi loại vé từ 1 đến 10 chỗ.");
      if (!salesOpen(type)) throw new HttpError(409, "SALES_CLOSED", "Cửa bán của loại vé này chưa mở hoặc đã đóng.");
      return { ticket_type_id: type.id, quantity, unit_price: type.price };
    });

    for (const item of items) {
      const inv = inventoryOf(item.ticket_type_id);
      if (inv.sold + inv.reserved + item.quantity > inv.capacity) {
        throw new HttpError(409, "SOLD_OUT", "Vé này đã hết. Chọn loại vé khác hoặc số lượng ít hơn.");
      }
    }
    for (const item of items) inventoryOf(item.ticket_type_id).reserved += item.quantity;

    const total = totals(items);
    const currency = store.ticketTypes.find((t) => t.id === items[0].ticket_type_id)?.currency ?? "VND";
    const reservation: Reservation = {
      id: randomUUID(), user_id: user.id, event_id: event.id,
      status: "HELD", payment_status: Number(total) === 0 ? null : "PENDING",
      expires_at: iso(new Date(Date.now() + HOLD_SECONDS * 1000)), release_reason: null,
      idempotency_key: key, items, total_amount: total, currency,
      payment_ready_at: iso(new Date(Date.now() + PAYMENT_DELAY_SECONDS * 1000)), registration_id: null,
    };
    store.reservations.push(reservation);
    store.reservationIdempotency[key] = {
      reservation_id: reservation.id,
      user_id: user.id,
      event_id: event.id,
      payload_hash: payloadHash,
    };

    if (Number(total) === 0) {
      // Quyết định 2: vé miễn phí confirm ngay trong cùng "transaction".
      confirmReservation(reservation);
    }
    return json(viewOfCreateResult(reservation), 200, requestId);
  }

  if (method === "GET" && path[0] === "reservations" && path.length === 2) {
    const user = requireUser(req);
    const reservation = store.reservations.find((r) => r.id === path[1]);
    if (!reservation) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy giữ chỗ.");
    if (reservation.user_id !== user.id) throw new HttpError(403, "FORBIDDEN", "Không phải giữ chỗ của bạn.");
    return json(reservationView(settleReservation(reservation)), 200, requestId);
  }

  if (method === "DELETE" && path[0] === "reservations" && path.length === 2) {
    const user = requireUser(req);
    const reservation = store.reservations.find((r) => r.id === path[1]);
    if (!reservation) throw new HttpError(404, "NOT_FOUND", "Không tìm thấy giữ chỗ.");
    if (reservation.user_id !== user.id) throw new HttpError(403, "FORBIDDEN", "Không phải giữ chỗ của bạn.");
    settleReservation(reservation);
    if (reservation.status !== "HELD") throw new HttpError(409, "CONFLICT", "Giữ chỗ đã chốt trạng thái, không hủy được.");
    releaseReservation(reservation, "CANCELLED");
    return json({ status: "RELEASED" }, 200, requestId);
  }

  if (method === "GET" && joined === "users/me/tickets") {
    const user = requireUser(req);
    const items = store.tickets
      .filter((t) => t.user_id === user.id)
      .map((t) => {
        const type = store.ticketTypes.find((x) => x.id === t.ticket_type_id);
        const event = eventSnapshot(t.event_id);
        return {
          ticket_id: t.id, code: t.code, event_id: t.event_id,
          event_title: event?.title ?? null, event_slug: event?.slug ?? null,
          event_starts_at: event?.starts_at ?? null, event_status: event?.status ?? null,
          ticket_type_name: type?.name ?? "", status: t.status, checked_in_at: t.checked_in_at,
        };
      })
      .sort((a, b) => new Date(a.event_starts_at ?? 0).getTime() - new Date(b.event_starts_at ?? 0).getTime());
    return json(items, 200, requestId);
  }

  if (method === "GET" && joined === "users/me/notifications") {
    const user = requireUser(req);
    const status = url.searchParams.get("status");
    if (status && !["PENDING", "SENT", "FAILED"].includes(status))
      throw new HttpError(400, "VALIDATION_FAILED", "Trạng thái không hợp lệ.");
    const unreadOnly = ["1", "true"].includes(url.searchParams.get("unread") ?? "");
    const { limit, offset } = pageOf(url);
    const all = mockInbox(user.id);
    const rows = all.filter((n) => (!status || n.status === status) && (!unreadOnly || !n.read_at));
    return json(
      { items: rows.slice(offset, offset + limit), total: rows.length, unread: all.filter((n) => !n.read_at).length },
      200,
      requestId,
    );
  }

  if (method === "POST" && joined === "users/me/notifications/read") {
    const user = requireUser(req);
    const unread = mockInbox(user.id).filter((n) => !n.read_at);
    const at = iso(new Date());
    for (const item of unread) store.notificationRead[item.id] = at;
    return json({ marked_read: unread.length, unread: 0 }, 200, requestId);
  }

  if (method === "POST" && joined === "tickets/check-in") {
    const user = requireUser(req);
    const body = await readBody(req);
    const code = asString(body.code).trim().toUpperCase();
    if (!code) throw new HttpError(400, "VALIDATION_FAILED", "Mã vé không được để trống.");
    const ticket = store.tickets.find((t) => t.code.toUpperCase() === code);
    if (!ticket) throw new HttpError(404, "NOT_FOUND", "Mã vé không tồn tại.");
    const event = store.events.find((e) => e.id === ticket.event_id);
    if (!event || !canManageEvent(user, event, "ticket.checkin")) {
      throw new HttpError(403, "FORBIDDEN", "Bạn không có quyền check-in event này.");
    }
    if (ticket.status === "VOIDED") throw new HttpError(409, "TICKET_VOIDED", "Vé đã bị hủy vì sự kiện bị hủy.");
    if (ticket.status === "USED") {
      throw new HttpError(409, "ALREADY_CHECKED_IN", `Mã vé đã được check-in lúc ${ticket.checked_in_at ?? "—"}.`);
    }
    ticket.status = "USED";
    ticket.checked_in_at = iso(new Date());
    return json(
      {
        ticket_id: ticket.id,
        status: "USED",
        checked_in_at: ticket.checked_in_at,
        event_id: event.id,
        event_title: event.title,
        ticket_type_name: store.ticketTypes.find((x) => x.id === ticket.ticket_type_id)?.name ?? "",
      },
      200,
      requestId,
    );
  }

  throw new HttpError(404, "NOT_FOUND", `Mock gateway chưa cài đặt ${method} /${joined}`);
}

function viewOfCreateResult(reservation: Reservation) {
  const store = db();
  if (reservation.status === "CONFIRMED" && reservation.registration_id) {
    return {
      // Khớp FreeResponse của registration-service: cả hai id đều có mặt.
      reservation_id: reservation.id,
      registration_id: reservation.registration_id,
      tickets: store.tickets
        .filter((t) => t.registration_id === reservation.registration_id)
        .map((t) => ({
          ticket_id: t.id, code: t.code,
          ticket_type_name: store.ticketTypes.find((x) => x.id === t.ticket_type_id)?.name ?? "",
          status: t.status,
        })),
    };
  }
  return {
    reservation_id: reservation.id,
    status: reservation.status,
    expires_at: reservation.expires_at,
    total_amount: reservation.total_amount,
    currency: reservation.currency,
  };
}

export async function GET(req: NextRequest, ctx: Ctx) {
  return dispatch(req, await ctx.params);
}
export async function POST(req: NextRequest, ctx: Ctx) {
  return dispatch(req, await ctx.params);
}
export async function PUT(req: NextRequest, ctx: Ctx) {
  return dispatch(req, await ctx.params);
}
export async function PATCH(req: NextRequest, ctx: Ctx) {
  return dispatch(req, await ctx.params);
}
export async function DELETE(req: NextRequest, ctx: Ctx) {
  return dispatch(req, await ctx.params);
}

async function dispatch(req: NextRequest, params: { path: string[] }) {
  const requestId = req.headers.get("x-request-id") ?? `req-${randomUUID().slice(0, 8)}`;
  try {
    return await handle(req, params.path ?? []);
  } catch (err) {
    if (err instanceof HttpError) return fail(err.status, err.code, err.message, requestId);
    return fail(500, "UPSTREAM_UNAVAILABLE", "Mock gateway lỗi không xác định.", requestId);
  }
}

export const dynamic = "force-dynamic";

/** UUID ổn định theo ngữ cảnh, để mỗi mục hộp thư có một id cố định. */
function uuidOf(seed: string): string {
  const h = createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Hộp thư giả lập: dẫn từ dữ liệu đăng ký/vé đang có, dùng đúng các trường
 * payload mà Notification Service nhận từ outbox (event_title, code, reason…).
 */
function mockInbox(userId: string) {
  const store = db();
  const registeredAt = (registrationId: string) =>
    store.registrations.find((r) => r.id === registrationId)?.registered_at ?? new Date(0).toISOString();
  const rows = [
    ...store.registrations
      .filter((r) => r.user_id === userId)
      .map((r) => {
        const event = eventSnapshot(r.event_id);
        const reservation = store.reservations.find((x) => x.id === r.reservation_id);
        return {
          id: uuidOf(`registration:${r.id}`), event_type: "RegistrationConfirmed",
          template_key: "registration-confirmed", created_at: r.registered_at,
          payload: {
            registration_id: r.id, event_id: r.event_id, recipient_user_id: userId,
            event_title: event?.title ?? "", event_starts_at: event?.starts_at ?? "",
            total_amount: reservation?.total_amount ?? "0.00",
          },
        };
      }),
    ...store.tickets
      .filter((t) => t.user_id === userId && t.status !== "VOIDED")
      .map((t) => {
        const event = eventSnapshot(t.event_id);
        const type = store.ticketTypes.find((x) => x.id === t.ticket_type_id);
        return {
          id: uuidOf(`ticket:${t.id}`), event_type: "TicketIssued", template_key: "ticket-issued",
          created_at: registeredAt(t.registration_id),
          payload: {
            ticket_id: t.id, code: t.code, event_id: t.event_id, recipient_user_id: userId,
            event_title: event?.title ?? "", event_starts_at: event?.starts_at ?? "",
            ticket_type_name: type?.name ?? "",
          },
        };
      }),
    ...store.tickets
      .filter((t) => t.user_id === userId && t.status === "VOIDED")
      .map((t) => {
        const event = eventSnapshot(t.event_id);
        return {
          id: uuidOf(`cancelled:${t.id}`), event_type: "BookingCancelled", template_key: "booking-cancelled",
          created_at: registeredAt(t.registration_id),
          payload: {
            ticket_id: t.id, event_id: t.event_id, recipient_user_id: userId,
            event_title: event?.title ?? "", event_starts_at: event?.starts_at ?? "",
            cancelled_reason: event?.cancelled_reason ?? "",
          },
        };
      }),
    ...store.reservations
      .filter((r) => r.user_id === userId && r.status === "RELEASED")
      .map((r) => {
        const event = eventSnapshot(r.event_id);
        return {
          id: uuidOf(`released:${r.id}`), event_type: "ReservationReleased",
          template_key: "reservation-released", created_at: r.expires_at,
          payload: {
            reservation_id: r.id, event_id: r.event_id, recipient_user_id: userId,
            event_title: event?.title ?? "", event_starts_at: event?.starts_at ?? "",
            reason: r.release_reason ?? "",
          },
        };
      }),
  ];
  return rows
    .map((row) => ({ ...row, status: "SENT", read_at: store.notificationRead[row.id] ?? null }))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}
