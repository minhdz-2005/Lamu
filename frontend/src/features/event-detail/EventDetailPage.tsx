"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  Badge,
  Banner,
  Button,
  ErrorState,
  Skeleton,
  EventStatusBadge,
} from "@/components/ui";
import { request } from "@/lib/apiClient";
import { authMode } from "@/lib/authMode";
import { copyText } from "@/lib/clipboard";
import { isAuthenticated, readSession, subscribeAuth } from "@/lib/auth";
import { ApiException, describeError } from "@/lib/errors";
import {
  formatDateTime,
  formatDateTimeWithZone,
  formatMoney,
  isPast,
} from "@/lib/format";
import { useToast } from "@/components/Toast";
import type { AvailabilityItem, EventDetailsComposition } from "@/lib/types";
import { useEventBooking } from "./useEventBooking";
import { BookingPanel, type BookingDisabled } from "./BookingPanel";

const REFRESH_AFTER_MS = 15_000;

function clampQty(qty: number, available: number): number {
  return Math.max(0, Math.min(10, Math.min(qty, available)));
}

export function EventDetailPage(props: {
  slug: string;
  degradedParam?: string;
}) {
  const generation = useSyncExternalStore(
    subscribeAuth,
    () => readSession().generation,
    () => "empty",
  );
  return (
    <EventDetailContent
      key={JSON.stringify([props.slug, generation])}
      {...props}
      generation={generation}
    />
  );
}

function EventDetailContent({
  slug,
  degradedParam,
  generation,
}: {
  slug: string;
  degradedParam?: string;
  generation: string;
}) {
  const toast = useToast();
  const [data, setData] = useState<EventDetailsComposition | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<{ message: string } | null>(null);

  const loadedAt = useRef(0);
  const mounted = useRef(false);
  const authed = isAuthenticated();

  const loadComposition = useCallback(
    async (quiet = false) => {
      if (!mounted.current || readSession().generation !== generation) return;
      if (!quiet) setLoading(true);
      try {
        const composition = await request<EventDetailsComposition>(
          // ?degraded= is a mock-only switch; the real proxy forwards no query here.
          `/public/events/${slug}/details${degradedParam && authMode === "mock" ? `?degraded=${degradedParam}` : ""}`,
        );
        if (!mounted.current || readSession().generation !== generation) return;
        setData(composition);
        loadedAt.current = Date.now();
        setError(null);
        setNotFound(false);
        return composition;
      } catch (err) {
        if (!mounted.current || readSession().generation !== generation) return;
        if (err instanceof ApiException && err.status === 404)
          setNotFound(true);
        else setError(describeError(err));
      } finally {
        if (mounted.current && readSession().generation === generation)
          setLoading(false);
      }
    },
    [slug, degradedParam, generation],
  );

  useEffect(() => {
    mounted.current = true;
    void loadComposition();
    return () => {
      mounted.current = false;
    };
  }, [loadComposition]);

  const booking = useEventBooking({
    slug,
    eventId: data?.event?.id ?? "",
    generation,
    availability: data?.availability ?? null,
    refresh: async () => (await loadComposition(true))?.availability ?? null,
  });
  const { cart, phase, submitting, bookingError, paying } = booking;

  // 03 §2: quay lại tab và dữ liệu cũ hơn 15 giây thì refetch, giữ nguyên cart.
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - loadedAt.current > REFRESH_AFTER_MS)
        void loadComposition(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadComposition]);

  const availability = data?.availability ?? null;
  const setQty = (id: string, next: number) =>
    booking.setQty(
      id,
      clampQty(
        next,
        availability?.find((item) => item.ticket_type_id === id)?.available ??
          0,
      ),
    );

  const disabledFrom = (
    rows: AvailabilityItem[] | null,
  ): BookingDisabled | null => {
    if (!rows || rows.length === 0)
      return { kind: "no_tickets", title: "Chưa có loại vé nào." };
    if (rows.every((row) => row.available === 0))
      return { kind: "sold_out", title: "Hết vé" };
    if (rows.every((row) => !row.sales_open)) {
      const upcoming = rows
        .filter((row) => !isPast(row.sales_start))
        .sort(
          (a, b) =>
            new Date(a.sales_start).getTime() -
            new Date(b.sales_start).getTime(),
        )[0];
      if (upcoming) {
        return {
          kind: "sales_closed",
          title: "Chưa mở bán",
          hint: `Loại ${upcoming.name} mở bán từ ${formatDateTime(upcoming.sales_start)}.`,
          countdownTo: upcoming.sales_start,
        };
      }
      const last = [...rows].sort(
        (a, b) =>
          new Date(b.sales_end).getTime() - new Date(a.sales_end).getTime(),
      )[0];
      return {
        kind: "sales_closed",
        title: "Đã đóng bán",
        hint: `Cửa bán đóng từ ${formatDateTime(last.sales_end)}.`,
      };
    }
    return null;
  };

  if (loading && !data) {
    return (
      <div className="split">
        <div className="stack">
          <Skeleton height={36} />
          <Skeleton height={20} />
          <Skeleton height={180} />
        </div>
        <div>
          <Skeleton height={260} />
        </div>
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="card">
        <EmptyNotFound slug={slug} />
      </div>
    );
  }

  if (error && !data) {
    return (
      <ErrorState
        message={error.message}
        onRetry={() => void loadComposition()}
      />
    );
  }

  const event = data?.event ?? null;
  const degraded = data?.degraded ?? false;
  const degradedSources = data?.degraded_sources ?? [];
  const degradedAvailability = degradedSources.includes("availability");
  const disabled =
    event && event.status === "PUBLISHED" && !degradedAvailability
      ? disabledFrom(availability)
      : null;
  const draftTotal = formatMoney(
    (availability ?? []).reduce(
      (sum, item) =>
        sum + Number(item.price) * (cart[item.ticket_type_id] ?? 0),
      0,
    ),
  );

  return (
    <div className="event-detail-page">
      {degraded && (
        <Banner kind="warn">
          Một số thông tin ({degradedSources.join(", ") || "không rõ nguồn"})
          chưa tải được.
        </Banner>
      )}
      <div className="split">
        <div className="stack">
          <nav className="muted small no-print">
            <Link href="/events">Sự kiện</Link> /{" "}
            <span>{event?.title ?? slug}</span>
          </nav>
          {event ? (
            <>
              <div
                className={`event-detail-art event-art-${Array.from(event.slug).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4}`}
                aria-hidden="true"
              >
                <span className="detail-art-orbit" />
                <span className="detail-art-spark">✳</span>
                <span className="detail-art-word">
                  MEET
                  <br />
                  HERE.
                </span>
              </div>
              <div className="spread">
                <h1 style={{ margin: 0 }}>{event.title}</h1>
                <EventStatusBadge status={event.status} />
              </div>
              <div className="row event-meta">
                <span className="meta-pill">
                  <span aria-hidden="true">🗓</span>{" "}
                  {formatDateTimeWithZone(event.starts_at, event.timezone)}
                </span>
                <span className="meta-pill">
                  <span aria-hidden="true">📍</span>{" "}
                  {event.venue?.name || event.venue?.address
                    ? [event.venue.name, event.venue.address]
                        .filter(Boolean)
                        .join(" — ")
                    : "Địa điểm đang cập nhật"}
                </span>
                {isPast(event.starts_at) && event.status === "PUBLISHED" && (
                  <Badge tone="muted">Đã diễn ra</Badge>
                )}
                {new Date(event.ends_at) < new Date(event.starts_at) && (
                  <Badge
                    tone="warn"
                    title="Dữ liệu seed sai: ends_at trước starts_at"
                  >
                    dữ liệu giờ bất thường
                  </Badge>
                )}
              </div>
              <hr className="hr" />
              <p style={{ whiteSpace: "pre-wrap" }}>
                {event.description || "Ban tổ chức chưa mô tả sự kiện."}
              </p>
              <hr className="hr" />
              <div>
                <h3>Ban tổ chức</h3>
                {data?.organization ? (
                  <p style={{ margin: 0 }}>
                    <Link
                      href={`/org/${encodeURIComponent(data.organization.slug)}`}
                    >
                      {data.organization.name}
                    </Link>
                    <span className="muted small">
                      {" "}
                      · {data.organization.slug}
                    </span>
                  </p>
                ) : (
                  <p className="muted">
                    Thông tin ban tổ chức tạm không tải được.
                  </p>
                )}
              </div>
            </>
          ) : (
            <Banner kind="warn">Thông tin sự kiện tạm không tải được.</Banner>
          )}
        </div>

        <div>
          <BookingPanel
            availability={availability}
            availabilityLoading={loading}
            degradedAvailability={degradedSources.includes("availability")}
            cancelled={event?.status === "CANCELLED"}
            authed={authed}
            cart={cart}
            phase={phase}
            submitting={submitting}
            error={bookingError}
            disabled={disabled}
            draftTotal={draftTotal}
            onQtyChange={setQty}
            onReserve={() => void booking.reserve()}
            onCancelHold={() => void booking.cancelHold()}
            onReloadAvailability={() => void loadComposition()}
            onCheckAgain={() => void booking.checkAgain()}
            onPaySepay={() => void booking.paySepay()}
            paying={paying}
            checkoutProgress={booking.checkoutProgress}
            checkoutNotice={booking.checkoutNotice}
            checkoutRetry={booking.checkoutRetry}
            checkoutRedirecting={booking.checkoutRedirecting}
            checkoutRecovery={booking.checkoutRecovery}
            onRecoverCheckout={() => void booking.recoverCheckout()}
            confirmingCancellation={booking.confirming}
            cancellationNotice={booking.notice}
            onDismissCancellation={booking.dismissConfirmation}
            ownedTickets={booking.owned}
            restoringHold={booking.restoring}
            restoreFailed={booking.restoreFailed}
            paymentBlocked={booking.paymentBlocked}
          />
          {event?.status === "PUBLISHED" && (
            <p className="muted small no-print" style={{ marginTop: 10 }}>
              Link chia sẻ: <span className="mono">/events/{event.slug}</span>{" "}
              <Button
                size="sm"
                onClick={async () => {
                  const ok = await copyText(
                    `${window.location.origin}/events/${event.slug}`,
                  );
                  toast.push(
                    ok
                      ? "Đã chép link sự kiện."
                      : "Trình duyệt chặn sao chép link.",
                    ok ? "success" : "error",
                  );
                }}
              >
                Copy
              </Button>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function EmptyNotFound({ slug }: { slug: string }) {
  return (
    <div className="stack" style={{ textAlign: "center" }}>
      <h1>Không tìm thấy sự kiện</h1>
      <p className="muted">
        <span className="mono">/events/{slug}</span> chưa publish hoặc đã bị
        xóa.
      </p>
      <div className="row" style={{ justifyContent: "center" }}>
        <Link href="/events" className="btn btn-primary">
          Về danh sách sự kiện
        </Link>
      </div>
    </div>
  );
}
