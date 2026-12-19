"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Banner, PaymentBadge, Skeleton } from "@/components/ui";
import { Countdown } from "@/components/Countdown";
import { request } from "@/lib/apiClient";
import { describeError } from "@/lib/errors";
import { formatMoney, msLeft } from "@/lib/format";
import { paymentProvider } from "@/lib/sepayCheckout";
import {
  acceptsCancellationUpdate,
  canCancelSepay,
  cancellationNotice,
  cancellationRequest,
  type CancellationNotice,
  type SepayCancellation,
} from "@/lib/sepayCancellation";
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
  // Changing reservation resets the whole view, including confirmation and notices.
  return (
    <ReservationReturn
      key={reservationId ?? "invalid"}
      reservationId={reservationId}
    />
  );
}

function ReservationReturn({
  reservationId,
}: {
  reservationId: string | null;
}) {
  const [state, setState] = useState<ReservationState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [notice, setNotice] = useState<CancellationNotice | null>(null);
  const activeReservation = useRef<string | null>(null);
  const status = useRef<ReservationState["status"] | undefined>(undefined);
  const flight = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!reservationId) return;
    activeReservation.current = reservationId;
    let stopped = false;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await request<ReservationState>(
          `/reservations/${reservationId}`,
        );
        if (stopped) return;
        status.current = next.status;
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
      activeReservation.current = null;
      flight.current?.abort();
      flight.current = null;
      window.clearTimeout(timer);
    };
  }, [reservationId]);

  const cancelCheckout = async () => {
    if (
      !reservationId ||
      !confirming ||
      flight.current ||
      activeReservation.current !== reservationId ||
      !canCancelSepay(paymentProvider, status.current) ||
      notice?.retry === false
    )
      return;
    const controller = new AbortController();
    // Synchronous guard also blocks a second click before React renders disabled.
    flight.current = controller;
    setCancelling(true);
    setNotice(null);
    const current = () =>
      flight.current === controller &&
      acceptsCancellationUpdate(
        activeReservation.current !== null,
        activeReservation.current,
        reservationId,
        status.current,
      );
    try {
      const spec = cancellationRequest(reservationId);
      const result = await request<SepayCancellation>(spec.path, {
        ...spec.options,
        signal: controller.signal,
      });
      if (current()) setNotice(cancellationNotice(result.outcome));
    } catch (err) {
      if (current()) setNotice(cancellationNotice(err));
    } finally {
      if (
        flight.current === controller &&
        activeReservation.current === reservationId
      ) {
        flight.current = null;
        setCancelling(false);
        setConfirming(false);
      }
    }
  };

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
                {canCancelSepay(paymentProvider, state.status) && (
                  <div className="stack" style={{ gap: 10 }}>
                    {notice && (
                      <Banner kind={notice.kind}>{notice.message}</Banner>
                    )}
                    {confirming ? (
                      <div
                        role="group"
                        aria-label="Xác nhận hủy thanh toán"
                        className="stack"
                      >
                        <p style={{ margin: 0 }}>
                          Bạn muốn hủy thanh toán SePay đã mở? Chỗ chỉ được giải
                          phóng sau khi hệ thống xác nhận. Nếu bạn đã chuyển
                          khoản, hãy tiếp tục chờ.
                        </p>
                        <div className="spread">
                          <button
                            type="button"
                            className="btn"
                            disabled={cancelling}
                            onClick={() => void cancelCheckout()}
                          >
                            {cancelling ? "Đang yêu cầu hủy…" : "Xác nhận hủy"}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={cancelling}
                            onClick={() => setConfirming(false)}
                          >
                            Tiếp tục chờ
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        disabled={cancelling || notice?.retry === false}
                        onClick={() => setConfirming(true)}
                      >
                        {notice?.retry
                          ? "Thử hủy thanh toán lại"
                          : "Hủy thanh toán SePay"}
                      </button>
                    )}
                  </div>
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
