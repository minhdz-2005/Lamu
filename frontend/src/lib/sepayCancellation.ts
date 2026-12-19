import type { RequestOptions } from "./apiClient";
import { isIdentityUuid } from "./authMode";
import { ApiException } from "./errors";

export interface SepayCancellation {
  reservation_id: string;
  outcome: "CANCELLED" | "PROCESSING";
}

export const canCancelSepay = (provider: string, status: string | undefined) =>
  provider === "sepay" && status === "HELD";

export function isSepayCancellation(
  value: unknown,
  reservationId: string,
): value is SepayCancellation {
  if (!value || typeof value !== "object") return false;
  const reply = value as Partial<SepayCancellation>;
  return (
    isIdentityUuid(reservationId) &&
    reply.reservation_id === reservationId &&
    (reply.outcome === "CANCELLED" || reply.outcome === "PROCESSING")
  );
}

/** The existing request owns transport/auth; this policy validates its reply. */
export function cancellationRequest(reservationId: string): {
  path: string;
  options: RequestOptions;
} {
  return {
    path: "/payments/cancel",
    options: {
      method: "POST",
      body: { reservation_id: reservationId },
      validate: (value) => isSepayCancellation(value, reservationId),
    },
  };
}

export const acceptsCancellationUpdate = (
  active: boolean,
  currentId: string | null,
  requestedId: string,
  status: string | undefined,
) => active && currentId === requestedId && status === "HELD";

export interface CancellationNotice {
  kind: "ok" | "warn" | "error";
  message: string;
  retry: boolean;
}

/** Command outcomes are notices only, never ReservationState transitions. */
export function cancellationNotice(result: unknown): CancellationNotice {
  if (result === "CANCELLED")
    return {
      kind: "ok",
      retry: false,
      message:
        "Yêu cầu hủy thanh toán đã được xác nhận. Đang chờ cập nhật giải phóng chỗ.",
    };
  if (result === "PROCESSING")
    return {
      kind: "warn",
      retry: true,
      message:
        "Chưa thể xác nhận hủy với SePay. Chỗ vẫn đang được giữ; vui lòng chờ rồi thử hủy lại.",
    };
  if (
    result instanceof ApiException &&
    result.status === 409 &&
    result.code === "PAYMENT_NOT_PENDING"
  )
    return {
      kind: "error",
      retry: false,
      message:
        "Thanh toán không còn chờ xử lý và có thể đã được xác nhận. Trang đang kiểm tra trạng thái giữ chỗ; vui lòng chờ cập nhật.",
    };
  return {
    kind: "error",
    retry: true,
    message:
      "Chưa thể xác nhận hủy thanh toán. Trang vẫn kiểm tra giữ chỗ; vui lòng chờ rồi thử lại.",
  };
}
