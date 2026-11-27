# Thiết Kế Kiến Trúc — Payment Service (`@lamu/payment`)

## 1. Cấu trúc module chuẩn NestJS (Clean Boundary)

```text
services/payment-service/
├── Dockerfile
├── package.json
├── prisma.config.ts
├── prisma/
│   ├── schema.prisma
│   └── migrations/
└── src/
    ├── main.ts                  # HTTP server entrypoint (:8080 internal)
    ├── worker.main.ts           # Background worker entrypoint (consumers + outbox + mock-settler)
    ├── app.module.ts
    ├── config/                  # Validated environment config (HMAC secret, DB, AMQP, Identity URL)
    ├── domain/                  # Pure TS entities, money math (BigInt minor units), state transitions, HMAC signer
    ├── application/             # Use cases (createPending, settlePayment, refundPayment, cancelEventPayments)
    ├── infrastructure/
    │   ├── prisma/              # PrismaService, PaymentRepository, RefundRepository, OutboxRepository, ProcessedMessageRepository
    │   ├── messaging/           # AmqpConnection, TopologySetup, RetryConsumerRunner, OutboxPublisherWorker
    │   └── identity/            # IdentityAuthorizationClient (POST /internal/authorization/check)
    └── interfaces/
        ├── http/                # HealthController, InternalPaymentsController, DTOs, HmacGuard, ActorHeaderGuard
        └── consumers/           # ReservationCreatedConsumer, EventCancelledConsumer, MockSettlementPoller
```

> **Nguyên tắc lớp (`AGENTS.md` §4):** `src/domain/` không import `@prisma/client`, `amqplib`, `express` hay `@nestjs/*` để 100% luật chuyển trạng thái và tính toán hoàn tiền chạy unit test tức thì không cần I/O.

## 2. Kiến trúc 2 Process tách biệt (nhưng dùng chung codebase/image)

Tương tự `identity-service` (`identity-service` + `identity-worker`), container build 1 image multi-stage nhưng chạy 2 tiến trình:
1. **`payment-service` (HTTP API):** Mở các route nội bộ `/healthz`, `/readyz`, `/internal/payments/*` (`GET`, `/simulate`, `/refund`).
2. **`payment-worker` (Async Runtime):** Chạy 3 vòng lặp/consumer trên tiến trình độc lập:
   - Consumer `payment.checkout` (`prefetch = 1`)
   - Consumer `payment.event-cancelled` (`prefetch = 1`)
   - `MockSettlementPoller` (khi `PAYMENT_PROVIDER_MODE=mock`) + `OutboxPublisherWorker` (poll `outbox_events WHERE published_at IS NULL ORDER BY id ASC`).

*Lợi ích:* Lỗi hoặc tải cao ở consumer không làm block event loop của API HTTP và dễ nâng hạ worker độc lập.

## 3. Lược đồ tương tác Saga & Concurrency

```mermaid
sequenceDiagram
    participant Reg as Registration Service
    participant MQ as RabbitMQ
    participant PayW as payment-worker
    participant DB as payment_db
    participant PayAPI as payment-service HTTP

    Reg->>MQ: reservation.created.v1 (total_amount > 0)
    MQ->>PayW: payment.checkout (prefetch=1)
    PayW->>DB: TX: check processed_messages + cancelled_events -> insert payments (PENDING / FAILED)
    Note over PayW,DB: Sau TTL PAYMENT_MOCK_DELAY_SECONDS (mode=mock)
    PayW->>DB: TX: SELECT ... FOR UPDATE SKIP LOCKED -> set SUCCEEDED
    alt now <= expires_at
        PayW->>DB: insert outbox_events(PaymentSucceeded)
    else now > expires_at (Hết hạn giữ chỗ)
        PayW->>DB: insert refunds(100% SUCCEEDED) + outbox_events(RefundCompleted)
    end
    PayW->>MQ: OutboxPublisher -> luma.payment (payment.succeeded.v1 / refund.completed.v1)
    PayAPI->>DB: POST /refund -> lock payment row + sum SUCCEEDED refunds + insert refund + outbox(RefundCompleted)
```
