"use client";

import { request } from "@/lib/apiClient";
import { isIdentityUuid } from "@/lib/authMode";
import type {
  MyNotifications,
  NotificationItem,
  NotificationsReadResult,
} from "@/lib/types";

// Shape: shared/contracts/http/gateway-notification.openapi.json. The bell is the
// only reader of these two routes, so the validators live next to it.
const KINDS = [
  "RegistrationConfirmed",
  "TicketIssued",
  "ReservationReleased",
  "BookingCancelled",
];
const STATUSES = ["PENDING", "SENT", "FAILED"];

const obj = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const stamp = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

export const validNotification = (value: unknown): value is NotificationItem => {
  const item = value as NotificationItem;
  return (
    obj(item) &&
    isIdentityUuid(item.id) &&
    KINDS.includes(item.event_type) &&
    typeof item.template_key === "string" &&
    STATUSES.includes(item.status) &&
    (item.read_at === null || stamp(item.read_at)) &&
    stamp(item.created_at) &&
    obj(item.payload)
  );
};

export const validInbox = (value: unknown): value is MyNotifications => {
  const page = value as MyNotifications;
  return (
    obj(page) &&
    Array.isArray(page.items) &&
    page.items.every(validNotification) &&
    Number.isSafeInteger(page.total) &&
    page.total >= 0 &&
    Number.isSafeInteger(page.unread) &&
    page.unread >= 0 &&
    page.items.length <= page.total
  );
};

export const validReadResult = (value: unknown): value is NotificationsReadResult => {
  const result = value as NotificationsReadResult;
  return (
    obj(result) &&
    Number.isSafeInteger(result.marked_read) &&
    result.marked_read >= 0 &&
    result.unread === 0
  );
};

export interface InboxFilter {
  status?: (typeof STATUSES)[number];
  unreadOnly?: boolean;
  limit: number;
  offset: number;
}

export function fetchInbox(
  filter: InboxFilter,
  options: { signal?: AbortSignal; generation?: string } = {},
) {
  const params = new URLSearchParams({
    limit: String(filter.limit),
    offset: String(filter.offset),
  });
  if (filter.status) params.set("status", filter.status);
  if (filter.unreadOnly) params.set("unread", "1");
  return request<MyNotifications>(`/users/me/notifications?${params.toString()}`, {
    validate: validInbox,
    signal: options.signal,
    generation: options.generation,
  });
}

export function markAllRead(generation?: string) {
  return request<NotificationsReadResult>("/users/me/notifications/read", {
    method: "POST",
    validate: validReadResult,
    generation,
  });
}
