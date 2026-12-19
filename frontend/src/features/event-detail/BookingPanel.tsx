"use client";

import Link from "next/link";

import { Countdown } from "@/components/Countdown";
import {
  Badge,
  Banner,
  Button,
  PaymentBadge,
  SalesBadge,
  Skeleton,
  cx,
} from "@/components/ui";
import { authMode } from "@/lib/authMode";
import { formatDateTime, formatMoney, msLeft } from "@/lib/format";
import { paymentProvider } from "@/lib/sepayCheckout";
import type { CancellationNotice } from "@/lib/sepayCancellation";
import type { CheckoutPreparationProgress } from "@/lib/checkoutReadiness";
import type {
  AvailabilityItem,
  IssuedTicket,
  PaymentStatus,
} from "@/lib/types";

export type BookingPhase =
  | { kind: "cart" }
  | {
      kind: "held";
      reservation_id: string;
      expires_at: string;
      total_amount: string;
      currency: string;
      payment_status: PaymentStatus;
      slow: boolean;
    }
  | { kind: "success"; tickets: IssuedTicket[] }
  | { kind: "failed"; message: string; cancelled?: boolean };

export interface BookingDisabled {
  kind: "no_tickets" | "sold_out" | "sales_closed";
  title: string;
  hint?: string;
  /** sales_start tương lai gần nhất để đếm ngược (03 §8). */
  countdownTo?: string;
}

export interface BookingView {
  availability: AvailabilityItem[] | null;
  availabilityLoading: boolean;
  degradedAvailability: boolean;
  cancelled: boolean;
  authed: boolean;
  cart: Record<string, number>;
  phase: BookingPhase;
  submitting: boolean;
  error: { message: string } | null;
  disabled: BookingDisabled | null;
  draftTotal: string;
  onQtyChange: (ticketTypeId: string, next: number) => void;
  onReserve: () => void;
  onCancelHold: () => void;
  onReloadAvailability: () => void;
  onCheckAgain: () => void;
  /** PAY-23: opens the SePay sandbox page (transfer QR) for the held reservation. */
  onPaySepay?: () => void;
  paying?: boolean;
  checkoutProgress?: CheckoutPreparationProgress | null;
  checkoutNotice?: string | null;
  checkoutRetry?: boolean;
  checkoutRedirecting?: boolean;
  checkoutRecovery?: boolean;
  onRecoverCheckout?: () => void;
  confirmingCancellation?: boolean;
  cancellationNotice?: CancellationNotice | null;
  onDismissCancellation?: () => void;
  restoringHold?: boolean;
  restoreFailed?: boolean;
  paymentBlocked?: boolean;
  /** Tickets this user already holds for the event (shown outside the success phase). */
  ownedTickets?: IssuedTicket[];
}

function waitLabel(status: PaymentStatus): string {
  if (status === "PENDING") return "Đang chờ kết quả thanh toán…";
  return "Đang chuẩn bị giao dịch…";
}

export function BookingPanel(view: BookingView) {
  const {
    availability,
    cart,
    phase,
    disabled,
    cancelled,
    degradedAvailability,
  } = view;
  const busy = view.submitting || !!view.paying || !!view.checkoutRedirecting;
  const locked =
    cancelled ||
    disabled !== null ||
    degradedAvailability ||
    phase.kind === "held" ||
    !!view.restoringHold ||
    busy;
  const selected = Object.values(cart).reduce((sum, qty) => sum + qty, 0);

  const panel = (
    <div className="card sticky-panel">
      <h2 style={{ marginTop: 0 }}>Loại vé</h2>

      {view.availabilityLoading && <Skeleton height={120} />}

      {view.degradedAvailability && (
        <>
          <Banner kind="warn">
            Kho vé chưa tải được, không phải vì sự kiện hết vé.
          </Banner>
          <Button block onClick={view.onReloadAvailability}>
            Tải lại kho vé
          </Button>
        </>
      )}

      {!view.availabilityLoading &&
        !view.degradedAvailability &&
        (availability === null || availability.length === 0) && (
          <p className="muted">Chưa có loại vé nào cho sự kiện này.</p>
        )}

      {!view.degradedAvailability &&
        availability &&
        availability.length > 0 && (
          <div className="stack" style={{ gap: 10 }} aria-disabled={locked}>
            {availability.map((item) => {
              const qty = cart[item.ticket_type_id] ?? 0;
              const cap = Math.min(10, item.available);
              return (
                <div
                  key={item.ticket_type_id}
                  className="stack"
                  style={{
                    gap: 8,
                    padding: "12px 14px",
                    borderRadius: "var(--r-md)",
                    background:
                      qty > 0 ? "var(--secondary-soft)" : "var(--surface-2)",
                    border: `1px solid ${qty > 0 ? "var(--secondary)" : "var(--border)"}`,
                    transition:
                      "border-color var(--t-1), background var(--t-1)",
                  }}
                >
                  <div className="spread">
                    <label
                      htmlFor={`pick-${item.ticket_type_id}`}
                      style={{ margin: 0 }}
                    >
                      <input
                        id={`pick-${item.ticket_type_id}`}
                        type="checkbox"
                        checked={qty > 0}
                        disabled={
                          locked || !item.sales_open || item.available === 0
                        }
                        onChange={(event) =>
                          view.onQtyChange(
                            item.ticket_type_id,
                            event.target.checked ? 1 : 0,
                          )
                        }
                        style={{ width: 16, marginRight: 8 }}
                      />
                      {item.name}
                    </label>
                    <strong className="nowrap">
                      {formatMoney(item.price, item.currency)}
                    </strong>
                  </div>
                  <div className="spread">
                    <span
                      className={cx(
                        "muted small",
                        item.available <= 10 && "nowrap",
                      )}
                      style={{
                        color:
                          item.available <= 10 ? "var(--danger)" : undefined,
                      }}
                    >
                      còn {item.available}
                      {item.available <= 10 && item.available > 0 && (
                        <Badge tone="warn" title="Số vé còn lại dưới 10">
                          {" "}
                          Sắp hết
                        </Badge>
                      )}
                    </span>
                    <span className="qty">
                      <Button
                        size="sm"
                        aria-label={`Giảm số lượng ${item.name}`}
                        disabled={locked || qty === 0}
                        onClick={() =>
                          view.onQtyChange(item.ticket_type_id, qty - 1)
                        }
                      >
                        −
                      </Button>
                      <input
                        aria-label={`Số lượng ${item.name}`}
                        inputMode="numeric"
                        value={qty}
                        disabled={locked}
                        onChange={(event) =>
                          view.onQtyChange(
                            item.ticket_type_id,
                            Number(event.target.value.replace(/\D/g, "")),
                          )
                        }
                        onBlur={(event) =>
                          view.onQtyChange(
                            item.ticket_type_id,
                            Number(event.target.value) || 0,
                          )
                        }
                      />
                      <Button
                        size="sm"
                        aria-label={`Tăng số lượng ${item.name}`}
                        disabled={locked || qty >= cap}
                        onClick={() =>
                          view.onQtyChange(item.ticket_type_id, qty + 1)
                        }
                      >
                        +
                      </Button>
                    </span>
                    <SalesBadge
                      sales_open={item.sales_open}
                      status={item.status}
                    />
                  </div>
                </div>
              );
            })}

            <hr className="hr" />
            <div className="spread">
              <span>Tổng tạm tính</span>
              <strong>{selected === 0 ? "—" : view.draftTotal}</strong>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              Số tiền chốt do server tính lại khi giữ chỗ.
            </p>
          </div>
        )}
    </div>
  );

  // Khu trạng thái + nút chính đặt dưới panel theo 03 §1.
  const action = (
    <div className="card no-print" style={{ marginTop: 14 }}>
      {view.error && <Banner kind="error">{view.error.message}</Banner>}

      {view.restoringHold && (
        <Banner kind="warn">
          Đang kiểm tra giữ chỗ trước đó. Vui lòng chờ trước khi giữ chỗ mới.
          {view.restoreFailed && (
            <Button onClick={view.onCheckAgain}>Kiểm tra lại giữ chỗ</Button>
          )}
        </Banner>
      )}

      {cancelled && (
        <Banner kind="error">
          Sự kiện đã bị hủy. Nếu bạn đã thanh toán, yêu cầu hoàn tiền sẽ được xử
          lý theo phương thức thanh toán.
        </Banner>
      )}

      {disabled && (
        <>
          <Banner kind="warn">{disabled.title}</Banner>
          {disabled.hint && <p className="muted small">{disabled.hint}</p>}
          {disabled.countdownTo && msLeft(disabled.countdownTo) > 0 && (
            <p className="small">
              Mở bán lúc {formatDateTime(disabled.countdownTo)} —{" "}
              <Countdown target={disabled.countdownTo} />
            </p>
          )}
          {disabled.kind === "sold_out" && (
            <Link href="/events" className="btn btn-sm">
              Xem sự kiện khác
            </Link>
          )}
        </>
      )}

      {phase.kind === "cart" && !disabled && !cancelled && (
        <>
          <Button
            variant="accent"
            size="lg"
            block
            loading={view.submitting}
            disabled={busy || view.restoringHold || selected === 0}
            onClick={view.onReserve}
          >
            {view.submitting
              ? "Đang giữ chỗ..."
              : view.authed
                ? "Giữ chỗ"
                : "Giữ chỗ (cần đăng nhập)"}
          </Button>
          {!view.authed && (
            <p className="muted small" style={{ margin: "8px 0 0" }}>
              Bạn sẽ đăng nhập rồi quay lại đúng trang này, giỏ vé vẫn còn.
            </p>
          )}
        </>
      )}

      {phase.kind === "held" && (
        <div className="stack" style={{ gap: 10 }}>
          <div className="spread">
            <span>{waitLabel(phase.payment_status)}</span>
            <Countdown target={phase.expires_at} />
          </div>
          <div className="skeleton" style={{ height: 8 }} aria-hidden="true" />
          <div className="spread">
            <span className="mono small">
              {formatMoney(phase.total_amount, phase.currency)}
            </span>
            <PaymentBadge status={phase.payment_status} />
          </div>
          {authMode === "real" &&
          paymentProvider === "sepay" &&
          (phase.payment_status === null ||
            phase.payment_status === "PENDING") &&
          view.onPaySepay ? (
            <>
              <Button
                variant="accent"
                size="lg"
                block
                loading={view.paying}
                disabled={busy || view.paymentBlocked}
                onClick={view.onPaySepay}
              >
                {view.checkoutRedirecting
                  ? "Đang mở SePay…"
                  : view.paying
                    ? "Đang chuẩn bị thanh toán…"
                    : view.checkoutRetry
                      ? "Thử lại thanh toán cho giữ chỗ này"
                      : "Thanh toán"}
              </Button>
              <div role="status" aria-live="polite" aria-atomic="true">
                {view.paying && (
                  <p className="muted small" style={{ margin: 0 }}>
                    {view.checkoutRedirecting
                      ? "Đang chuyển đến SePay…"
                      : "Đang chuẩn bị thanh toán…"}
                    {view.checkoutProgress && (
                      <>
                        {" "}
                        Lần thử {view.checkoutProgress.attempt}.
                        {view.checkoutProgress.retryInMs !== null && (
                          <>
                            {" "}
                            Thử lại sau{" "}
                            {Math.ceil(view.checkoutProgress.retryInMs / 100) /
                              10}{" "}
                            giây.
                          </>
                        )}
                      </>
                    )}
                  </p>
                )}
                {view.checkoutNotice && (
                  <Banner kind="warn">{view.checkoutNotice}</Banner>
                )}
              </div>
              {view.checkoutRecovery && (
                <Button
                  disabled={view.submitting || view.paying}
                  onClick={view.onRecoverCheckout}
                >
                  Kiểm tra giữ chỗ để thử lại
                </Button>
              )}
              <p className="muted small" style={{ margin: 0 }}>
                Bạn sẽ sang trang SePay để quét mã QR chuyển khoản. Hệ thống tự
                đối soát với SePay và phát vé khi tiền về; bạn không cần gửi
                biên lai.
              </p>
            </>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>
              {authMode === "mock" ? (
                <>
                  Chúng tôi đang xử lý giao dịch mock, không cần bấm thêm nút
                  thanh toán.
                </>
              ) : (
                <>
                  Môi trường này chưa có cổng thanh toán, nên chỗ chỉ được giữ
                  tới khi hết hạn rồi tự giải phóng.
                </>
              )}
            </p>
          )}
          {phase.slow && <Banner kind="warn">Chờ lâu bất thường.</Banner>}
          {view.cancellationNotice && (
            <Banner kind={view.cancellationNotice.kind}>
              {view.cancellationNotice.message}
            </Banner>
          )}
          {view.confirmingCancellation && (
            <div
              role="group"
              aria-label="Xác nhận hủy giữ chỗ SePay"
              className="stack"
            >
              <p>
                Bạn muốn hủy giữ chỗ và thanh toán SePay? Chỗ chỉ được giải
                phóng sau khi hệ thống xác nhận. Nếu đã chuyển khoản, hãy tiếp
                tục chờ.
              </p>
              <div className="row">
                <Button
                  variant="danger"
                  disabled={busy}
                  loading={view.submitting}
                  onClick={view.onCancelHold}
                >
                  Xác nhận hủy
                </Button>
                <Button disabled={busy} onClick={view.onDismissCancellation}>
                  Tiếp tục chờ
                </Button>
              </div>
            </div>
          )}
          <div className="row">
            {phase.slow && (
              <Button disabled={busy} onClick={view.onCheckAgain}>
                Kiểm tra lại
              </Button>
            )}
            {!view.confirmingCancellation && (
              <Button
                variant="danger"
                disabled={busy || view.cancellationNotice?.retry === false}
                onClick={view.onCancelHold}
              >
                {view.submitting ? "Đang yêu cầu hủy…" : "Hủy giữ chỗ"}
              </Button>
            )}
          </div>
        </div>
      )}

      {phase.kind === "success" && (
        <div className="print-area">
          <Banner kind="ok">Bạn đã có vé.</Banner>
          <ul className="list-plain" style={{ marginBottom: 12 }}>
            {phase.tickets.map((ticket) => (
              <li key={ticket.ticket_id} style={{ marginBottom: 6 }}>
                <div className="mono">{ticket.code}</div>
                <span className="muted small">{ticket.ticket_type_name}</span>
              </li>
            ))}
          </ul>
          <div className="row no-print">
            <Link href="/me/tickets" className="btn btn-primary btn-sm">
              Xem vé của tôi
            </Link>
            <Button size="sm" onClick={() => window.print()}>
              Tải vé
            </Button>
          </div>
        </div>
      )}

      {phase.kind !== "success" && !!view.ownedTickets?.length && (
        <div style={{ marginTop: 12 }}>
          <Banner kind="ok">Bạn đã có vé cho sự kiện này.</Banner>
          <ul className="list-plain" style={{ marginBottom: 12 }}>
            {view.ownedTickets.map((ticket) => (
              <li key={ticket.ticket_id} style={{ marginBottom: 6 }}>
                <div className="mono">{ticket.code}</div>
                <span className="muted small">{ticket.ticket_type_name}</span>
              </li>
            ))}
          </ul>
          <Link href="/me/tickets" className="btn btn-sm">
            Xem vé của tôi
          </Link>
        </div>
      )}

      {phase.kind === "failed" && (
        <>
          <Banner kind={phase.cancelled ? "ok" : "error"}>
            {phase.message}
          </Banner>
          <Button
            disabled={busy || view.restoringHold}
            onClick={view.onReserve}
          >
            Thử lại
          </Button>
        </>
      )}
    </div>
  );

  return (
    <>
      {panel}
      {action}
    </>
  );
}
