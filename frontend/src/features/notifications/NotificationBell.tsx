"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "@/lib/errors";
import { formatDateTime, formatMoney } from "@/lib/format";
import { fetchInbox, markAllRead } from "./notificationApi";
import type { NotificationItem, NotificationKind } from "@/lib/types";

const PAGE = 10;

// Văn bản đọc trường thật của payload (xem ReservationService, EventSnapshotService).
const title: Record<NotificationKind, string> = {
  RegistrationConfirmed: "Đăng ký vé thành công",
  TicketIssued: "Vé đã được phát",
  ReservationReleased: "Giữ vé đã được hoàn",
  BookingCancelled: "Sự kiện đã bị hủy",
};

const text = (payload: NotificationItem["payload"], key: string) => {
  const value = payload[key];
  return typeof value === "string" && value ? value : "";
};

function line(item: NotificationItem): string {
  const event = text(item.payload, "event_title");
  const starts = text(item.payload, "event_starts_at");
  // `total_amount` bằng 0 với vé miễn phí — formatMoney biến nó thành "Miễn phí",
  // nên chỉ hiển thị khi thực sự có tiền.
  const rawAmount = text(item.payload, "total_amount");
  const amount = Number(rawAmount);
  const detail = [
    event,
    starts ? `Bắt đầu ${formatDateTime(starts)}` : "",
    item.event_type === "TicketIssued"
      ? text(item.payload, "ticket_type_name")
      : "",
    item.event_type === "RegistrationConfirmed" &&
    Number.isFinite(amount) &&
    amount > 0
      ? `Tạm tính ${formatMoney(rawAmount)}`
      : "",
    item.event_type === "ReservationReleased"
      ? text(item.payload, "reason")
      : "",
    item.event_type === "BookingCancelled"
      ? text(item.payload, "cancelled_reason")
      : "",
  ].filter(Boolean);
  return detail.join(" · ");
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [unread, setUnread] = useState(0);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const itemsRef = useRef<NotificationItem[]>([]);
  itemsRef.current = items;

  const load = useCallback(
    async (append: boolean) => {
      const mine = ++seq.current;
      setLoading(true);
      setError("");
      try {
        const data = await fetchInbox({
          unreadOnly: unreadOnly || undefined,
          limit: PAGE,
          offset: append ? itemsRef.current.length : 0,
        });
        if (mine !== seq.current) return;
        setItems((current) => (append ? [...current, ...data.items] : data.items));
        setTotal(data.total);
        setUnread(data.unread);
      } catch (err) {
        if (mine !== seq.current) return;
        setError(describeError(err).message);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [unreadOnly],
  );

  // Mở hoặc đóng panel đều tải lại: mở để thấy bản ghi mới, đóng để badge
  // khớp với những gì vừa đọc. Đổi bộ lọc làm `load` đổi nên cũng tải lại.
  useEffect(() => {
    void load(false);
  }, [load, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const markRead = async () => {
    setBusy(true);
    setError("");
    try {
      await markAllRead();
      await load(false);
    } catch (err) {
      setError(describeError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="notif" ref={root}>
      <button
        type="button"
        className="notif-trigger"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={unread > 0 ? `Thông báo, ${unread} chưa đọc` : "Thông báo"}
        title="Thông báo của bạn"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7" />
          <path d="M13.7 20a2 2 0 0 1-3.4 0" />
        </svg>
        {unread > 0 && <span className="notif-count">{unread > 9 ? "9+" : unread}</span>}
      </button>

      {open && (
        <div className="notif-panel card" role="region" aria-label="Hộp thư thông báo">
          <div className="spread">
            <strong>Thông báo</strong>
            <button
              type="button"
              className="notif-link"
              onClick={() => setUnreadOnly((value) => !value)}
              aria-pressed={unreadOnly}
            >
              {unreadOnly ? "Hiện tất cả" : "Chỉ chưa đọc"}
            </button>
          </div>
          <p className="muted small" role="status" style={{ margin: 0 }}>
            {loading && !items.length
              ? "Đang tải…"
              : `${total} thông báo${unread ? `, ${unread} chưa đọc` : ""}`}
          </p>

          {error && (
            <p className="notif-error small">
              {error} <button type="button" className="notif-link" onClick={() => void load(false)}>Thử lại</button>
            </p>
          )}

          {!loading && !items.length && !error && (
            <p className="muted small" style={{ margin: "8px 0" }}>
              Chưa có thông báo nào. Vé và đăng ký của bạn sẽ hiện ở đây.
            </p>
          )}

          <ul className="notif-list">
            {items.map((item) => (
              <li key={item.id} className={item.read_at ? undefined : "unread"}>
                <span className="notif-kind">{title[item.event_type]}</span>
                <span className="notif-line">{line(item)}</span>
                <span className="muted small">{formatDateTime(item.created_at)}</span>
              </li>
            ))}
          </ul>

          {items.length > 0 && items.length < total && (
            <button type="button" className="notif-link" onClick={() => void load(true)} disabled={loading}>
              {loading ? "Đang tải…" : "Xem thêm"}
            </button>
          )}

          {unread > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void markRead()}
              disabled={busy}
            >
              {busy ? "Đang đánh dấu…" : "Đánh dấu tất cả đã đọc"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
