# Sổ Đăng Ký Quyết Định Kỹ Thuật (`DEC-01` – `DEC-11`)

Toàn bộ 11 quyết định dưới đây đã được phê duyệt trước Stage 1 và ghi chính thức tại [ADR-0009](../../../docs/adr/0009-payment-service-decisions.md).

| Mã | Chủ đề | Quyết định đã chốt | Tài liệu cập nhật |
|---|---|---|---|
| `DEC-01` | Schema DB `payment_db` | `payments` thêm `expires_at`, `settlement_due_at`, `correlation_id`; `outbox_events` giữ `id BIGSERIAL PK` + thêm `event_id UUID UNIQUE`, `aggregate_type`, `correlation_id`, `causation_id` | [PAYMENT_TECHNICAL_SPECIFICATION.md](PAYMENT_TECHNICAL_SPECIFICATION.md) |
| `DEC-02` | Late refund race | Giữ `POST /internal/payments/{id}/refund` thủ công cho MUST; queue `payment.refund` (`PAY-22`) để ở STRETCH | [ADR-0008](../../../docs/adr/0008-messaging-dlq-and-late-refund.md) |
| `DEC-03` | Out-of-order `EventCancelled` | Tạo bảng `cancelled_events(event_id PK, organization_id, cancelled_reason, cancelled_at)` để chặn giao dịch đến muộn | [PAYMENT_TECHNICAL_SPECIFICATION.md](PAYMENT_TECHNICAL_SPECIFICATION.md) |
| `DEC-04` | Empty `amount` khi refund | `amount` bỏ trống = `remaining = payment.amount - SUM(SUCCEEDED refunds)`; `remaining <= 0` trả `409 CONFLICT` | [catalog.md](../../../docs/api/catalog.md) §4, `payment.openapi.json` |
| `DEC-05` | HMAC cho `/simulate` | Dùng `PAYMENT_SIMULATE_HMAC_SECRET` (>=32B), header `X-Lamu-Timestamp` (±300s) & `X-Lamu-Signature` (`sha256=<hex>`), chuỗi `${timestamp}.${paymentId}.${outcome}`, `timingSafeEqual` | [catalog.md](../../../docs/api/catalog.md) §4, `payment.openapi.json` |
| `DEC-06` | Event Context Resolver | Không gọi `event-context.draft.openapi.json`; dùng `organization_id` từ `ReservationCreated`/`EventCancelled` | [catalog.md](../../../docs/api/catalog.md) §4 |
| `DEC-07` | Topology & `RefundCompleted` | Giữ topology `messaging.md`; publish `RefundCompleted` lên `luma.payment` với `mandatory: false` | [messaging.md](../../../docs/api/messaging.md) §10 |
| `DEC-08` | `EventCancelled` khi `PENDING` | Chuyển `PENDING -> FAILED` nội bộ, không phát `PaymentFailed` | [messaging.md](../../../docs/api/messaging.md) §13 |
| `DEC-09` | RBAC scope `payment.refund` | Gọi Identity `POST /internal/authorization/check` với `resource_type: "EVENT"`, `resource_id: payment.event_id`, `organization_id: payment.organization_id`, `permission: "payment.refund"` | [catalog.md](../../../docs/api/catalog.md) §4 |
| `DEC-10` | Actor header `/refund` | Bắt buộc `X-User-Id` là UUID hợp lệ; thiếu/sai trả `401 UNAUTHENTICATED` | `payment.openapi.json` |
| `DEC-11` | Sync nhánh & ADR | Đồng bộ `feature/payment` với `origin/main` (`d538e33`), đánh số ADR từ `0007+`, giữ tương thích `@lamu/runtime` + `frontend/` | [ADR-0007](../../../docs/adr/0007-backend-tech-stack-nestjs-prisma.md)..[0009](../../../docs/adr/0009-payment-service-decisions.md) |
