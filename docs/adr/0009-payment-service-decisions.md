# ADR 0009: Payment Service Architectural & Contract Decisions (`DEC-01` – `DEC-11`)

- **Trạng thái:** Chấp nhận
- **Ngày:** 2026-11-27
- **Bối cảnh:** Trong quá trình đối chiếu Product Backlog Payment Service với mã nguồn `origin/main` (`d538e33`), tài liệu kiến trúc và các đặc tả API/messaging, cần khóa 11 quyết định kỹ thuật để loại bỏ sai lệch hợp đồng trước khi triển khai.
- **Quyết định:**
  - **`DEC-01` Schema mở rộng `payment_db`:** `payments` bổ sung `expires_at TIMESTAMPTZ NOT NULL`, `settlement_due_at TIMESTAMPTZ NULL`, `correlation_id TEXT NULL`; `outbox_events` giữ `id BIGSERIAL PK` cho thứ tự worker đồng thời bổ sung `event_id UUID UNIQUE`, `aggregate_type`, `correlation_id`, `causation_id`.
  - **`DEC-02` Phạm vi MUST vs STRETCH cho hoàn tiền đua:** Giữ `POST /internal/payments/{id}/refund` thủ công cho tình huống hủy giữ chỗ sớm ngay lúc `PaymentSucceeded`; queue tự động `payment.refund` (`PAY-22`) giữ ở STRETCH.
  - **`DEC-03` Out-of-order `EventCancelled`:** Bổ sung bảng `cancelled_events(event_id UUID PK, cancelled_reason, cancelled_at)` để xử lý an toàn trường hợp `EventCancelled` đến trước `ReservationCreated`.
  - **`DEC-04` Giá trị `amount` rỗng khi refund:** `amount` bỏ trống tương ứng hoàn toàn số dư còn lại `remaining = payment.amount - SUM(refunds.SUCCEEDED)`; `remaining <= 0` trả `409 CONFLICT`.
  - **`DEC-05` HMAC cho `/simulate`:** Dùng `PAYMENT_SIMULATE_HMAC_SECRET` (>= 32 bytes), header `X-Lamu-Timestamp` (±300s) và `X-Lamu-Signature` (`sha256=<hex>`), chuỗi ký `${timestamp}.${paymentId}.${outcome}`, kiểm tra constant-time bằng `crypto.timingSafeEqual`.
  - **`DEC-06` Không gọi ngược Event Resolver:** Payment dùng `organization_id` từ `ReservationCreated`/`EventCancelled`, không phụ thuộc `event-context.draft.openapi.json`.
  - **`DEC-07` Topology & `RefundCompleted`:** Dùng topology `docs/api/messaging.md`; publish `RefundCompleted` lên `luma.payment` (`refund.completed.v1`) với `mandatory: false` vì chưa có MUST consumer queue.
  - **`DEC-08` `EventCancelled` khi payment còn `PENDING`:** Chuyển `PENDING -> FAILED` nội bộ, không phát `PaymentFailed` vì Registration tiêu `EventCancelled` trực tiếp.
  - **`DEC-09` Scope RBAC khi refund:** `POST /internal/payments/{id}/refund` gọi Identity `POST /internal/authorization/check` với `resource_type: "EVENT"`, `resource_id: payment.event_id`, `organization_id: payment.organization_id`, `permission: "payment.refund"` (khớp `AuthorizationService` trên `main` `d538e33`).
  - **`DEC-10` Actor header cho `/refund`:** Bắt buộc `X-User-Id` là UUID hợp lệ (`401 UNAUTHENTICATED` nếu thiếu hoặc sai định dạng).
  - **`DEC-11` Đồng bộ nhánh `feature/payment`:** Hợp nhất với `origin/main` (`d538e33`), đánh số ADR mới từ `0007+` và giữ tương thích `@lamu/runtime` + `frontend/`.
- **Hệ quả:** Hợp đồng HTTP (`payment.openapi.json`), Event Schema JSON (`Draft-07`), `docs/api/catalog.md` §4 và `docs/api/messaging.md` được khóa trước Stage 1.
