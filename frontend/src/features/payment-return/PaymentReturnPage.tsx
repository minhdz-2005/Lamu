"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Banner, PaymentBadge, Skeleton } from "@/components/ui";
import { Countdown } from "@/components/Countdown";
import { request } from "@/lib/apiClient";
import { describeError } from "@/lib/errors";
import { formatMoney, msLeft } from "@/lib/format";
import type { ReservationState } from "@/lib/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLL_MS = 2000;

// PAY-23 / ADR-0012 DEC-35: SePay sends the buyer back here. The query string
// is never trusted for the outcome (SePay does not sign it); the page polls
// the reservation, which changes only after Payment has seen the money.
export function PaymentReturnPage() {
  const params = useSearchParams();
  const raw = params.get("reservation_id") ?? "";
  const reservationId = UUID.test(raw) ? raw.toLowerCase() : null;
  const [state, setState] = useState<ReservationState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!reservationId) return;
    let stopped = false;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await request<ReservationState>(
          `/reservations/${reservationId}`,
        );
        if (stopped) return;
        setState(next);
        setError(null);
        if (next.status !== "HELD") return;
      } catch (err) {
        if (stopped) return;
        setError(describeError(err).message);
      }
      timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [reservationId]);

  return (
    <div style={{ maxWidth: 640, margin: "32px auto" }}>
      <div className="card stack" style={{ gap: 14 }}>
        <h1 style={{ margin: 0 }}>Kết quả thanh toán</h1>
        {!reservationId && (
          <Banner kind="error">Liên kết quay về không hợp lệ.</Banner>
        )}
        {reservationId && !state && !error && <Skeleton height={80} />}
        {error && <Banner kind="warn">{error}</Banner>}
        {state && (
          <>
            <div className="spread">
              <span className="mono small">Mã giữ chỗ {reservationId}</span>
              <PaymentBadge status={state.payment_status} />
            </div>
            <div className="spread">
              <span>Số tiền</span>
              <strong>{formatMoney(state.total_amount, "VND")}</strong>
            </div>
            {state.status === "HELD" && (
              <>
                <Banner kind="warn">
                  Đang đối soát với SePay. Trang tự cập nhật khi tiền về, thường
                  trong vài giây sau khi bạn chuyển khoản.
                </Banner>
                {msLeft(state.expires_at) > 0 && (
                  <p className="small" style={{ margin: 0 }}>
                    Giữ chỗ <Countdown target={state.expires_at} />
                  </p>
                )}
              </>
            )}
            {state.status === "CONFIRMED" && (
              <>
                <Banner kind="ok">
                  Thanh toán đã được xác nhận, vé đã được phát.
                </Banner>
                <Link href="/me/tickets" className="btn btn-primary">
                  Xem vé của tôi
                </Link>
              </>
            )}
            {state.status === "RELEASED" && (
              <Banner kind="error">
                {state.payment_status === "FAILED"
                  ? "Thanh toán không thành công hoặc đã hết hạn, chỗ đã được giải phóng."
                  : "Hết thời gian giữ chỗ, chỗ đã được giải phóng."}
              </Banner>
            )}
          </>
        )}
      </div>
    </div>
  );
}
