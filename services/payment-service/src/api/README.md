# API layer

Nhận và validate yêu cầu thanh toán/hoàn tiền nội bộ.

**PAY-16 (2026-12-11):** `refund.controller.ts` (`POST /internal/payments/{paymentId}/refund`) đọc actor bằng `extractVerifiedIdentity` (401), kiểm path/body (400), rồi gọi `requestOpsRefund` (`application/ops-refund.ts`): tra payment → `IdentityRefundAuthorizer` (`infrastructure/identity.client.ts`, fail-closed, timeout `PAYMENT_IDENTITY_TIMEOUT_MS`) → `PostgresRefundRepository` của PAY-13. Map 403/404/409/502; không lộ chi tiết lỗi Identity.
