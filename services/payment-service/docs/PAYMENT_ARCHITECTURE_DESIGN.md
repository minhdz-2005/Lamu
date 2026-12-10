# Thiết kế kiến trúc Payment Service

## Phạm vi triển khai Stage 2 PAY-04 — 2026-12-02

**Checkpoint PAY-05 — 2026-12-10: IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** ReservationCreated hợp lệ tạo đúng một payment PENDING (hoặc FAILED `EVENT_CANCELLED` khi tombstone đã tồn tại) trong một transaction READ COMMITTED: event advisory lock → marker `processed_messages` → so sánh immutable payload → insert; consumer chỉ ACK sau commit. Worker opt-in chỉ subscribe `payment.checkout`. [Evidence PAY-05](PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Chưa đóng Stage 2: chưa PAY-06/10/15/17 đầy đủ, settlement, refund, Outbox relay hoặc handler `EventCancelled`; các cancellation race tests chỉ là SQL fixture. Banner PAY-04 ngay dưới là snapshot lịch sử.

PAY-04 **technical messaging foundation IMPLEMENTED / VERIFIED**; chưa runtime startup/domain handlers/transactional dedupe/Outbox relay và chưa triển khai PAY-05. Người dùng đã cho phép chia nhỏ commit và push riêng PAY-04. Base trước các commit này là cb01f2b, đã merge main@19d8530 (PR #12). [Checkpoint hiện hành](PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02) ghi re-verification và giới hạn; snapshot trước push: final pre-push hook/push outcome PENDING; actual hook và remote outcome được báo trong chat. Các câu no commit/push, HEAD b2add83 và evidence ngày 2026-12-01 bên dưới là snapshot lịch sử, không còn là permission blocker. IDs và các quyết định ACCEPTED giữ nguyên.

Snapshot giai đoạn phân tích/phê duyệt trước implementation (lịch sử): Cập nhật: 2026-11-30. Phạm vi: tài liệu, chưa triển khai code. PAY-02 HTTP foundation đã IMPLEMENTED; business runtime chưa triển khai; mọi sơ đồ là target design, không phải bằng chứng runtime. DEC-01..DEC-11 giữ ACCEPTED theo ADR-0009. DEC-12..DEC-21 đã được người dùng phê duyệt ngày 2026-11-30, ACCEPTED tại [ADR-0010](../../../docs/adr/0010-payment-reliability-and-data-decisions.md). Phê duyệt thiết kế không phải cho phép triển khai code; runtime vẫn chưa có.

## 1. Nguồn và lựa chọn kiến trúc

Nguồn: [ADR-0001](../../../docs/adr/0001-database-per-service.md), [ADR-0007](../../../docs/adr/0007-backend-tech-stack-nestjs-prisma.md), [ADR-0008](../../../docs/adr/0008-messaging-dlq-and-late-refund.md), [ADR-0009](../../../docs/adr/0009-payment-service-decisions.md), [business rules](../../../docs/business-rules.md), [canonical HTTP](../../../shared/contracts/http/payment.openapi.json), [event catalog](../../../shared/contracts/events/payment.catalog.v1.json). PAY IDs giữ nghĩa Excel/Word; xem [backlog](PAYMENT_PRODUCT_BACKLOG_REFINED.md).

| Phương án                                           | Ưu điểm                                      | Chi phí                                      | Kết luận                                             |
| --------------------------------------------------- | -------------------------------------------- | -------------------------------------------- | ---------------------------------------------------- |
| Controller/service NestJS đơn giản                  | Ít cấu trúc                                  | Dễ dồn money, DB và messaging vào GodService | Chỉ dùng cùng explicit domain/transaction boundaries |
| Full Clean/Hexagonal cho mọi class                  | Test seams rõ                                | Interface/wrapper nhiều so với mock MUST     | Không áp dụng máy móc                                |
| Feature modules payment/refund độc lập              | Dễ mở rộng                                   | Dễ chia sai consistency root và transaction  | Chưa cần tách bounded context                        |
| NestJS module-based + layers hiện hữu + pure domain | Nhất quán scaffold, testable, ít abstraction | Cần ownership transaction rõ                 | Phương án đề xuất                                    |

Không CQRS, Event Sourcing, Kubernetes, generic ledger hoặc orchestration engine trong MUST. Refund và payment cùng consistency root. Một transaction-aware repository có thể ghi payment/refund/outbox/processed marker thay vì bốn repository làm mất atomicity.

## 2. Boundaries và quy tắc dependency

Payment chỉ sở hữu payment_db, payment và refund. Registration giữ reservation/inventory/ticket; Event giữ lifecycle; Identity quyết định permission; Notification gửi email từ contracts đã quy định. Không cross-service FK, Prisma models hoặc query database; UUID ngoài service chỉ là reference. Consumer chỉ dùng event payload/local projection, không gọi ngược producer. Frontend không gọi Payment; Gateway không route public internal Payment. Ops dùng boundary nội bộ được kiểm soát, HMAC cho simulate, actor + Identity EVENT authorization cho refund.

| Thư mục hiện hữu   | Trách nhiệm                                      | Được phép                           | Bị cấm                                |
| ------------------ | ------------------------------------------------ | ----------------------------------- | ------------------------------------- |
| src/domain         | Money, transition, remaining policies            | TypeScript thuần, immutable results | Nest/Prisma/Express/AMQP/network      |
| src/application    | Create/settle/refund/cancel use cases            | Domain và technical seams cần test  | HTTP Request/Response, ACK/NACK       |
| src/api            | DTO, header/HMAC, response/status mapping        | Application, runtime helpers        | ORM mutation trực tiếp                |
| src/infrastructure | Prisma/parameterized SQL, Identity client        | Technical libraries                 | Business logic service khác           |
| src/messaging      | Contracts, topology, consumers, scheduler, relay | Application, broker adapter         | Duplicate refund/state business rules |
| prisma             | Owned schema/migrations                          | payment_db                          | Cross-service schema/FK               |

API/messaging gọi application; application dùng pure domain và persistence/Identity seams; infrastructure implement technical seams; composition root wire concrete providers. Không tạo interfaces/ song song với api/messaging, không di chuyển README khung. HMAC là API adapter, không domain logic. File kebab-case, class PascalCase, wire snake_case; module chỉ tạo khi có responsibility/provider thực.

## 3. Process và file inventory dự kiến

Một image, HTTP process và worker process riêng; đây là deployment design, chưa có containers. HTTP expose nội bộ :8080; canonical /readyz kiểm DB+broker, không sao chép Identity DB-only readiness. Worker consume hai queue, scan due PENDING và relay Outbox. ACCEPTED DEC-14: một relay active, stop/start không overlap; không hứa scale worker/rolling overlap trước ownership design.

Đường dẫn trong bảng là tương đối với services/payment-service; tất cả là file tương lai, chưa được tạo. Không tạo file rỗng.

| File                                                   | Responsibility / dependency / lý do                                                 | PAY gốc           | Stage |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------- | ----- |
| package.json, tsconfig.json                            | Workspace/build; baseline Nest11/Prisma7/Node16                                     | 02                | 1     |
| src/main.ts, src/app.ts                                | HTTP entry/composition; runtime HTTP helpers                                        | 02                | 1     |
| src/config.ts                                          | Validate Payment env; không reuse validateConfig identity/gateway bằng cách ép kind | 02,18             | 1     |
| src/domain/money.ts                                    | Exact parse/format/remaining, không Number money                                    | 06,13             | 1     |
| src/domain/payment.ts                                  | Transition và expiry decisions                                                      | 06,08,09,14       | 1     |
| src/application/create-payment.ts                      | Dedupe/tombstone/durable creation                                                   | 05                | 2     |
| src/application/settle-payment.ts                      | Một use case cho mock và simulate                                                   | 07,08,09,11,14    | 2–4   |
| src/application/refund-payment.ts                      | Auto/manual shared invariant                                                        | 13,14,15,16       | 3–4   |
| src/application/cancel-event-payments.ts               | Tombstone và compensation                                                           | 15                | 2–4   |
| src/infrastructure/database.ts                         | Owned Prisma lifecycle                                                              | 03                | 1     |
| src/infrastructure/payment.repository.ts               | Transaction root, locks, atomic writes                                              | 03,05,10,13,15,17 | 1–4   |
| src/infrastructure/identity.client.ts                  | Authorization timeout/response validation                                           | 16                | 4     |
| src/api/payments.controller.ts, src/api/payment.dto.ts | Thin HTTP/strict DTO                                                                | 11,12,16          | 3–4   |
| src/api/simulate-hmac.guard.ts                         | DEC-05 verification boundary                                                        | 11                | 3     |
| src/api/health.controller.ts                           | Canonical health/readiness                                                          | 02,18             | 1     |
| src/messaging/worker.main.ts                           | Built worker entry/composition                                                      | 04,18             | 2     |
| src/messaging/contracts.ts, src/messaging/topology.ts  | Ajv+semantic validation, frozen queue bindings                                      | 04                | 2     |
| src/messaging/consumer.ts                              | Retry/manual ACK/NACK boundary                                                      | 04,17             | 2     |
| src/messaging/mock-settlement.worker.ts                | Durable due scan                                                                    | 07                | 3     |
| src/messaging/outbox.worker.ts                         | Immutable event relay outside transaction                                           | 10                | 2     |
| prisma.config.ts, prisma/schema.prisma                 | Approved owned schema/client config                                                 | 03                | 1     |
| prisma/migrations/<generated-name>/migration.sql       | Tên chỉ xác định khi tạo sau approval; schema evolution                             | 03                | 1     |
| Dockerfile                                             | One image, separate HTTP/worker commands                                            | 18                | 1–5   |

Tests đặt root tests/payment-\*.spec.ts theo discovery hiện tại; future scope root package/lockfile, jest.config.cjs, tsconfig.tests.json, formatting globs, Compose và isolated harness phải được chỉnh có chủ đích. Không tự thêm frontend Payment route. Xem [implementation plan](PAYMENT_IMPLEMENTATION_PLAN.md) cho tasks, risks và rollback.

## 4. Transaction và recovery design

Chi tiết ở [technical specification](PAYMENT_TECHNICAL_SPECIFICATION.md). DEC-13 ACCEPTED: cùng transaction READ COMMITTED, acquire event-scoped transaction advisory lock bằng statement riêng; statement sau mới đọc tombstone. Dùng cùng pinned connection. Mọi create/cancel/settle đi event lock rồi payment locks, không đảo thứ tự. Poller đọc candidates trước, sau đó event lock rồi payment FOR UPDATE SKIP LOCKED và recheck due/status. Manual refund chỉ payment lock sau Identity HTTP; không network dưới DB row lock.

DEC-21 ACCEPTED: đọc DB clock_timestamp() một lần sau các required locks; PostgreSQL now() là transaction-start nên không dùng để che lock-wait qua expiry. DEC-12 ACCEPTED: due dựa processing time, persist một lần, không occurred_at+delay. Tombstone phải bền vững; không tự expire làm resurrect replay. DEC-19 ACCEPTED: bounded all-in-one cancellation TX cho dataset đo được; batching cần durable progress/ACK design riêng.

## 5. Architecture diagrams (12)

Tất cả sơ đồ thể hiện target, không runtime VERIFIED. Lock protocol và relay ownership đã ACCEPTED theo ADR-0010; implementation và verification vẫn chưa thực hiện; arrows HTTP Payment→Identity chỉ cho command authorization, không consumer callback về producer.

### 5.1 System Context

```mermaid
flowchart LR
 Buyer[Người mua] --> UI[Frontend]
 UI --> G[Gateway]
 G --> I[Identity]
 G --> E[Event]
 G --> R[Registration]
 E --> Q[RabbitMQ]
 R <--> Q
 P[Payment] <--> Q
 Q --> N[Notification]
 O[Trusted Ops] --> P
 P --> I
```

### 5.2 Container

```mermaid
flowchart LR
 API[Payment HTTP] --> DB[(payment_db)]
 W[Payment worker] --> DB
 W <--> Q[RabbitMQ]
 API --> I[Identity]
 API -. readyz DB và broker .-> Q
```

### 5.3 Component

```mermaid
flowchart TD
 H[Controllers và Guards] --> A[Application use cases]
 C[Consumers và Scheduler] --> A
 A --> D[Pure domain]
 A --> R[Transaction repository]
 A --> I[Identity client]
 R --> DB[(payment_db)]
 O[Outbox relay] --> DB
 O --> Q[RabbitMQ]
```

### 5.4 Module Dependency

```mermaid
flowchart LR
 API[api] --> A[application]
 M[messaging] --> A
 A --> D[domain]
 A --> S[Technical seams]
 INF[infrastructure] -. implement .-> S
 ROOT[Composition roots] --> API
 ROOT --> M
 ROOT --> INF
```

### 5.5 Entity Relationship

```mermaid
erDiagram
 payments ||--o{ refunds : owns
 payments {
  uuid id PK
  uuid reservation_id UK
  uuid idempotency_key UK
  uuid origin_message_id
  uuid event_id
  decimal amount
  string status
  timestamp expires_at
  timestamp settlement_due_at
 }
 refunds {
  uuid id PK
  uuid payment_id FK
  decimal amount
  string status
 }
 processed_messages {
  uuid message_id PK
  timestamp processed_at
 }
 outbox_events {
  bigint id PK
  uuid event_id UK
  uuid aggregate_id
  json payload
  timestamp published_at
 }
 cancelled_events {
  uuid event_id PK
  timestamp cancelled_at
 }
```

Chỉ refunds.payment_id là local FK. Aggregate references trong outbox và external IDs không thêm FK; idempotency_key UNIQUE được giữ và luôn bằng reservation_id theo DEC-16; origin_message_id UUID NOT NULL lưu envelope event ID gốc theo DEC-17. Sơ đồ rút gọn không thay thế column ledger.

### 5.6 Payment State Machine

```mermaid
stateDiagram-v2
 [*] --> PENDING: Paid reservation
 [*] --> FAILED: Event đã bị hủy
 PENDING --> SUCCEEDED: Success
 PENDING --> FAILED: Failure hoặc cancellation
 note right of SUCCEEDED
  Terminal; refund ghi bảng riêng
  Không thêm REFUNDED
 end note
 note right of FAILED
  Terminal; simulate lặp 409
 end note
```

### 5.7 Payment Success

```mermaid
sequenceDiagram
 participant R as Registration
 participant Q as RabbitMQ
 participant P as Payment
 participant D as payment_db
 R->>Q: ReservationCreated
 Q->>P: Deliver
 P->>D: TX guard + dedupe + create + due
 D-->>P: COMMIT
 P->>Q: ACK
 P->>D: TX locks; clock; SUCCEEDED + outbox
 D-->>P: COMMIT
 P->>Q: Relay PaymentSucceeded
 Q->>R: Deliver
 R->>R: Recheck HELD và expiry rồi confirm
```

### 5.8 Payment Failure

```mermaid
sequenceDiagram
 participant O as Ops
 participant P as Payment
 participant D as payment_db
 participant Q as RabbitMQ
 participant R as Registration
 O->>P: simulate FAILURE + HMAC
 P->>D: TX PENDING -> FAILED + outbox
 D-->>P: COMMIT
 P-->>O: 200
 P->>Q: Relay PaymentFailed
 Q->>R: Deliver
 R->>R: Release theo saga
```

### 5.9 Late Payment Refund

```mermaid
sequenceDiagram
 participant S as Shared settlement
 participant D as payment_db
 participant Q as RabbitMQ
 S->>D: TX event lock rồi payment lock
 S->>D: Actual decision clock sau lock
 Note over S,D: decision_time > expires_at
 S->>D: SUCCEEDED + full refund + RefundCompleted outbox
 D-->>S: COMMIT
 S->>Q: Relay RefundCompleted
 Note over S,Q: Không PaymentSucceeded
```

### 5.10 Event Cancellation

```mermaid
sequenceDiagram
 participant Q as RabbitMQ
 participant C as Cancel consumer
 participant D as payment_db
 Q->>C: EventCancelled
 C->>D: TX event lock; dedupe; tombstone
 C->>D: Lock payments theo thứ tự
 alt PENDING
 C->>D: FAILED; không PaymentFailed
 else SUCCEEDED còn dư
 C->>D: Refund remaining + outbox
 end
 D-->>C: COMMIT
 C->>Q: ACK
```

### 5.11 Transactional Outbox

```mermaid
flowchart LR
 U[Use case] --> T[TX domain + outbox]
 T --> C[Commit]
 C --> R[Read immutable event]
 R --> P[Publish ngoài DB lock]
 P --> F{Confirm và routing phù hợp}
 F -- Có --> M[TX ngắn mark published]
 F -- Không --> K[Giữ unpublished cùng event_id]
 K --> R
```

### 5.12 Retry và DLQ

```mermaid
flowchart LR
 D[Delivery] --> H[Handler TX]
 H -- Commit --> A[ACK]
 H -- Lỗi --> R[Retry 1s rồi 5s rồi 25s]
 R -- Thành công --> A
 R -- Hết retry --> N[NACK requeue=false]
 N --> X[luma.dead direct]
 X --> Q[queue.dlq]
 Q --> O[Ops replay thủ công cùng message_id]
```

## 6. Giới hạn và verification

Không exactly-once transport; confirm-before-mark có thể publish lặp. BIGSERIAL không chứng minh global commit/publish order; prefetch=1 không serialize hai queue hoặc nhiều instance. Success settle trước hạn nhưng giao sau expiry vẫn cần Registration recheck và ops compensation (DEC-20 ACCEPTED); automatic ReservationReleased refund vẫn PAY-22 STRETCH. Partial refund network retry chưa idempotent theo intent (DEC-15 ACCEPTED, phương án A). Không giữ lock chờ Identity/broker/SMTP.

Verification dự kiến: real PostgreSQL barrier tests cho absent-row race, two winning orders cancel/settle, refund concurrency, actual clock sau lock; broker confirms/return/restart/replay; process kill trước ACK/sau confirm. Tất cả Payment runtime tests NOT RUN. Không coi 12 sơ đồ hoặc contract artifacts là implementation evidence.

## Lịch sử cập nhật

- 2026-11-30: Khôi phục PAY IDs theo Excel/Word; mở rộng architecture thành 12 target diagrams, giữ layers hiện hữu; phân biệt accepted baseline với proposed locking/scheduling/relay details. Chỉ cập nhật tài liệu.

- 2026-11-30: Ghi nhận phê duyệt trực tiếp của người dùng cho DEC-12..DEC-21 theo ADR-0010; DEC-15 chọn A, DEC-16/17 giữ các lựa chọn cụ thể đã xác nhận. Chỉ sửa tài liệu, không code/migration.

## PAY-03 working-copy persistence — 2026-12-01

Đã có owned prisma/schema.prisma, prisma.config.ts, hai migration directories, generated Prisma client và src/infrastructure/database.ts factory. Năm models map đúng payments, refunds, processed_messages, outbox_events, cancelled_events. Chỉ refunds.payment_id có FK nội bộ tới payments.id (DELETE RESTRICT); event/org/user/reservation UUIDs là references, không FK/query/service database chéo. Chưa wire business repository hoặc use cases vào HTTP/worker.

Core migration tạo đủ final columns, indexes và local FK. Hardening migration thêm CHECK/trigger trong transaction; invalid existing rows làm migration fail atomically, không sửa dữ liệu tài chính âm thầm. Raw SQL trigger đặt updated_at bằng clock_timestamp(); ORM cũng có @updatedAt. Trigger giữ origin_message_id và toàn snapshot Outbox bất biến; chỉ published_at được cập nhật. Đây là persistence enforcement, không phải triển khai terminal-state policy, refund SUM locking, event topology hoặc transaction protocol consumers.

DDL local choices đã review trong PAY-03, không tạo ADR decision mới: UUID DB defaults; VND default; giữ refund currency/actor_user_id và tombstone organization_id/created_at; không thêm optional provider, consumer_name hoặc routing_key. Chi tiết lengths và partial indexes nằm ở technical ledger. Final required gates PASS; [Test Plan](PAYMENT_TEST_PLAN.md#evidence-pay-03--2026-12-01).

## PAY-04 technical messaging foundation — 2026-12-01

**VERIFIED trong phạm vi adapters/transport.** Catalog/schema loader dùng module-relative path, strict validators kiểm năm canonical events và aggregate/payload identity, route và AMQP metadata. Topology helper assert ba topic exchanges luma.registration/luma.event/luma.payment, direct luma.dead, hai Payment queues và DLQs durable theo exact catalog. Dedicated channel cho mỗi queue giữ prefetch=1/manual ACK.

Consumer nhận injected handler, retry decode/handler failures sau 1s/5s/25s (bốn attempts tổng), rồi NACK requeue=false. ACK chỉ sau handler resolve; ACK transport error không rerun successful handler trong cùng delivery. stop cancel/drain active work, caller vẫn sở hữu channel. Broker redelivery cần future DB dedupe; không exactly-once hoặc DB commit-before-ACK claim từ seam này.

Chưa runtime worker startup/domain handlers, processed_messages/dedupe hoặc Outbox relay. Publication helper chỉ tạo route/properties, không publish/confirm/mark Outbox. Stage 2 chưa hoàn tất, PAY-05 chưa bắt đầu. [Single evidence table và limits](PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01).
