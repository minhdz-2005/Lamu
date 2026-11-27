# Chiến Lược & Kế Hoạch Kiểm Thử — Payment Service

## 1. Tháp kiểm thử & Công cụ

1. **Contract Tests (`npm run contracts:check`):** Kiểm tra OpenAPI `payment.openapi.json`, kiểm tra local `$ref`, compile Ajv Draft-07 với 5 event JSON Schema (`ReservationCreated`, `EventCancelled`, `PaymentSucceeded`, `PaymentFailed`, `RefundCompleted`) và fixture tương ứng.
2. **Domain Unit Tests (`Jest`):** Không phụ thuộc Postgres/RabbitMQ. Kiểm tra:
   - Phép toán tiền tệ `BigInt` (`formatMoney`, `parseMoney`, `remaining = amount - refunded`, không sai số float, từ chối số âm hoặc `0.00` khi refund/create).
   - State machine Payment (`PENDING -> SUCCEEDED | FAILED`, từ chối chuyển từ trạng thái cuối `409`).
   - HMAC signer/verifier (`±300s` boundary, sai chữ ký, lệch timestamp, `timingSafeEqual`).
3. **Database & Worker Integration Tests (PostgreSQL `payment_db`):**
   - Unique `reservation_id` và `processed_messages.message_id` chống trùng `ReservationCreated` & `EventCancelled`.
   - `MockSettlementPoller` với `FOR UPDATE SKIP LOCKED` không đụng độ giữa 2 worker.
   - Nhánh quá `expires_at` -> không phát `PaymentSucceeded`, tạo refund 100% và `RefundCompleted` trong outbox.
   - `POST /refund` kiểm tra concurrent refund không vượt quá `payment.amount`.
4. **Messaging & HTTP E2E Tests (RabbitMQ + Postgres + Identity mock/container):**
   - Thử lại `1s -> 5s -> 25s` khi lỗi tạm thời; quá 3 lần message rơi đúng `<queue>.dlq` qua `luma.dead`.
   - `OutboxPublisherWorker` phát `PaymentSucceeded` (`mandatory: true`) và `RefundCompleted` (`mandatory: false` không gây retry loop khi không có consumer queue).
   - `POST /internal/payments/{id}/refund`: `401` thiếu `X-User-Id`, `403` từ Identity, `502` khi Identity timeout, `409` khi `remaining <= 0`, `200` khi hoàn thành.
   - Out-of-order: nhận `EventCancelled` rồi mới nhận `ReservationCreated` -> Payment khởi tạo trạng thái `FAILED`, không bao giờ `SUCCEEDED`.
