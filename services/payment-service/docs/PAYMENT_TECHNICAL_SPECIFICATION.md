# Đặc Tả Kỹ Thuật Chi Tiết — Payment Service

## 1. Thiết kế Cơ sở dữ liệu (`payment_db`, PostgreSQL 16 + Prisma 7)

### Bảng dữ liệu chính (`DEC-01`, `DEC-03`)

1. **`payments`**
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `reservation_id UUID NOT NULL UNIQUE`
   - `event_id UUID NOT NULL`
   - `organization_id UUID NOT NULL`
   - `user_id UUID NOT NULL`
   - `amount NUMERIC(12,2) NOT NULL CHECK (amount > 0)`
   - `currency CHAR(3) NOT NULL DEFAULT 'VND'`
   - `status VARCHAR(16) NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED'))`
   - `provider VARCHAR(32) NOT NULL DEFAULT 'mock'`
   - `provider_reference VARCHAR(128) NULL`
   - `failure_reason VARCHAR(300) NULL`
   - `expires_at TIMESTAMPTZ NOT NULL` *(từ `ReservationCreated.payload.expires_at`)*
   - `settlement_due_at TIMESTAMPTZ NULL` *(set = `occurred_at + PAYMENT_MOCK_DELAY_SECONDS` khi `mode=mock`)*
   - `correlation_id VARCHAR(128) NULL` *(lưu `correlation_id` để truy vết outbox)*
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Index: `(event_id, status)`, `(status, settlement_due_at) WHERE status = 'PENDING'`

2. **`refunds`**
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `payment_id UUID NOT NULL REFERENCES payments(id)`
   - `amount NUMERIC(12,2) NOT NULL CHECK (amount > 0)`
   - `currency CHAR(3) NOT NULL DEFAULT 'VND'`
   - `status VARCHAR(16) NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED'))`
   - `reason VARCHAR(300) NOT NULL`
   - `actor_user_id UUID NULL` *(`NULL` với system auto-refund; UUID với ops `/refund`)*
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Index: `(payment_id, status)`

3. **`cancelled_events`** *(chống out-of-order `EventCancelled` theo `DEC-03`)*
   - `event_id UUID PRIMARY KEY`
   - `organization_id UUID NOT NULL`
   - `cancelled_reason VARCHAR(300) NOT NULL`
   - `cancelled_at TIMESTAMPTZ NOT NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`

4. **`processed_messages`**
   - `message_id UUID PRIMARY KEY`
   - `consumer_name VARCHAR(64) NOT NULL`
   - `processed_at TIMESTAMPTZ NOT NULL DEFAULT now()`

5. **`outbox_events`** *(giữ `id BIGSERIAL PK` cho worker theo `docs/architecture.md` §3.6 & `DEC-01`)*
   - `id BIGSERIAL PRIMARY KEY`
   - `event_id UUID NOT NULL UNIQUE`
   - `event_type VARCHAR(64) NOT NULL`
   - `aggregate_type VARCHAR(32) NOT NULL`
   - `aggregate_id UUID NOT NULL`
   - `routing_key VARCHAR(64) NOT NULL`
   - `correlation_id VARCHAR(128) NULL`
   - `causation_id UUID NULL`
   - `payload JSONB NOT NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `published_at TIMESTAMPTZ NULL`
   - Partial Index: `(id ASC) WHERE published_at IS NULL`

## 2. Quy tắc Xác thực & Bảo mật Endpoint

- **`POST /internal/payments/{paymentId}/simulate` (`DEC-05`):**
  - Bắt buộc header `X-Lamu-Timestamp` (số nguyên epoch seconds, sai lệch không quá `±300` giây so với clock server) và `X-Lamu-Signature` (`sha256=<64 hex lowercase>`).
  - Chuỗi ký: `${timestamp}.${paymentId}.${outcome}` sử dụng khóa `PAYMENT_SIMULATE_HMAC_SECRET` (>= 32 bytes).
  - So sánh buffer digest bằng `crypto.timingSafeEqual`; lỗi -> `401 UNAUTHENTICATED`.
- **`POST /internal/payments/{paymentId}/refund` (`DEC-09`, `DEC-10`):**
  - Bắt buộc header `X-User-Id` là đúng 1 UUID hợp lệ (`401 UNAUTHENTICATED` nếu thiếu, rỗng hoặc trùng header).
  - Gọi Identity `POST /internal/authorization/check` với payload `{ user_id, permission: "payment.refund", resource_type: "EVENT", resource_id: payment.event_id, organization_id: payment.organization_id }`, timeout `UPSTREAM_TIMEOUT_MS` (mặc định `3000ms`), mang `X-Request-Id`.
  - Identity trả `allowed: false` -> `403 FORBIDDEN`. Lỗi mạng/5xx/timeout từ Identity -> `502 UPSTREAM_UNAVAILABLE`.
  - Giao dịch cập nhật phải khóa row `SELECT ... FROM payments WHERE id = $1 FOR UPDATE` **sau khi** đã gọi xong HTTP check Identity, tính `remaining = payment.amount - SUM(refunds.SUCCEEDED)`, `amount` rỗng mặc định bằng `remaining`; nếu `remaining <= 0` hoặc `requested > remaining` -> `409 CONFLICT`.

## 3. Topology RabbitMQ & Chính sách Publish (`DEC-07`, `DEC-08`)

- Exchanges (`topic`, `durable=true`): `luma.payment`, `luma.registration`, `luma.event`.
- Dead-Letter Exchange (`direct`, `durable=true`): `luma.dead`.
- Queues sở hữu bởi Payment (`durable=true`, `prefetch=1`, `x-dead-letter-exchange=luma.dead`, `x-dead-letter-routing-key=<queueName>`):
  - `payment.checkout` (`dlq`: `payment.checkout.dlq`) bind `luma.registration` -> `reservation.created.v1`
  - `payment.event-cancelled` (`dlq`: `payment.event-cancelled.dlq`) bind `luma.event` -> `event.cancelled.v1`
- Publisher Confirms: `PaymentSucceeded` & `PaymentFailed` dùng `mandatory: true`; `RefundCompleted` dùng `mandatory: false` (`DEC-07`).
- `EventCancelled` hủy payment `PENDING` -> chuyển trạng thái `FAILED` với `failure_reason = "Event cancelled: ..."`, **không** phát `PaymentFailed` (`DEC-08`).
