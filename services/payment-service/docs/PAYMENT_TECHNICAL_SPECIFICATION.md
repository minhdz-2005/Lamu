# Đặc tả kỹ thuật Payment Service

## Phạm vi triển khai Stage 2 PAY-04 — 2026-12-02

**Checkpoint PAY-05 — 2026-12-10: IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** Protocol tạo payment (event advisory lock → marker → immutable comparison → insert, ACK sau commit) như mục transaction protocol; chi tiết và giới hạn tại [Evidence PAY-05](PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Banner PAY-04 dưới đây là snapshot lịch sử.

PAY-04 **technical messaging foundation IMPLEMENTED / VERIFIED**; scoped contract/topology/consumer, actual broker, DB/root regression và required gates PASS. Chưa runtime worker startup/domain handlers/DB dedupe/Outbox relay; Stage 2 chưa hoàn tất, không PAY-05/commit/push. Audit 22 findings (3 HIGH inherited, 18 MODERATE, 1 LOW, 0 CRITICAL) báo riêng. HEAD b2add83 giữ nguyên. [Canonical evidence và limits](PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01); lịch sử PAY-02/PAY-03 phía dưới giữ nguyên.

Snapshot trước PAY-03 (lịch sử): Cập nhật 2026-11-30. Trạng thái: SPECIFICATION ONLY, đã có PAY-02 HTTP foundation; chưa có business runtime/Prisma migration. Tài liệu này không sửa canonical contracts. DEC-01..DEC-11 là ACCEPTED; DEC-12..DEC-21 đã ACCEPTED theo phê duyệt trực tiếp của người dùng ngày 2026-11-30 tại [ADR-0010](../../../docs/adr/0010-payment-reliability-and-data-decisions.md), xem [decision register](PAYMENT_DECISION_REGISTER.md). Implementation chỉ được cho phép cho PAY-02 foundation.

## 1. Authority và invariants

Nguồn: [Business Rules](../../../docs/business-rules.md), [ADR-0009](../../../docs/adr/0009-payment-service-decisions.md), [OpenAPI](../../../shared/contracts/http/payment.openapi.json), [event catalog](../../../shared/contracts/events/payment.catalog.v1.json), [messaging](../../../docs/api/messaging.md). API/messaging có banner DRAFT chung nhưng Payment scope freeze bởi ADR-0009. Input Word §6 là field summary cũ, không đủ DDL cuối cùng.

| Rule          | Invariant                                                                                                 | PAY gốc        |
| ------------- | --------------------------------------------------------------------------------------------------------- | -------------- |
| BR-INV-07     | Free ticket không tạo Payment                                                                             | 05,20          |
| BR-PAY-01     | Một reservation đúng một payment; duplicate message/logical reservation không tạo lần hai                 | 03,05,17       |
| BR-PAY-02     | Mock tự success theo configurable delay                                                                   | 07             |
| BR-PAY-03     | PENDING -> SUCCEEDED hoặc FAILED; terminal bất biến                                                       | 06,11          |
| BR-PAY-04     | Success khi decision_time > expires_at: SUCCEEDED + full refund + RefundCompleted, không PaymentSucceeded | 14             |
| BR-PAY-05/06  | Cancellation chặn PENDING, hoàn remaining của SUCCEEDED, không chạm event khác                            | 15             |
| BR-PAY-07     | SUM successful refunds <= original amount; omitted amount = remaining                                     | 13,16          |
| BR-PAY-08     | Frontend không gọi Payment; UI nhận payment_status qua Registration                                       | 12,18,20       |
| BR-ASY-01/02  | Domain+outbox cùng TX; domain+dedupe cùng TX; ACK sau commit                                              | 05,10,13,15,17 |
| BR-ASY-03/04  | In-process retry 1s/5s/25s; nack false; replay thủ công cùng ID                                           | 17             |
| BR-ASY-05/06  | Cancel queues độc lập; consumer không gọi ngược producer                                                  | 04,05,15       |
| BR-RBAC-01/02 | Identity quyết quyền bằng seeded permission                                                               | 16             |
| BR-FMT-11/18  | Decimal string/VND và UUID references                                                                     | 03,04,06,13    |

Không thêm Payment EXPIRED/REFUNDED/CANCELLED. Refund không đổi payment SUCCEEDED. Không query DB chéo service hoặc trực tiếp confirm/release/inventory/ticket. Không network/SMTP/broker trong DB row locks.

## 2. Database ownership và column ledger

PostgreSQL 16, Prisma7, payment_db riêng. Năm bảng logical: bốn bảng input + cancelled_events theo accepted DEC-03. Ledger giữ nguồn thiết kế ban đầu; PAY-03 working-copy schema/migrations hiện đã có, verification scoped schema PASS theo implementation ledger và final evidence bên dưới. Ký hiệu B=baseline architecture/Word, A=accepted ADR extension, P=local implementation detail chưa được chốt nếu không được DEC-16/17 nêu rõ. A16/A17=chi tiết đã ACCEPTED tại ADR-0010. Không suy mọi cột P đã approved vì DEC-16/17 được chấp nhận.

### 2.1 payments

| Column                             | Type / null / default             | Constraint / nguồn                                                                                                |
| ---------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| id                                 | UUID NOT NULL, UUID generator     | PK; B; DB gen_random_uuid default là P                                                                            |
| reservation_id                     | UUID NOT NULL, không default      | UNIQUE; BR-PAY-01                                                                                                 |
| event_id, organization_id, user_id | UUID NOT NULL, không default      | B; external refs, tuyệt đối không FK ngoài service                                                                |
| amount                             | NUMERIC(12,2) NOT NULL            | B; CHECK >0; upper bound9999999999.99                                                                             |
| currency                           | CHAR(3) NOT NULL                  | B; default VND/check VND là P; MUST validation VND                                                                |
| status                             | VARCHAR(16) NOT NULL              | B; CHECK PENDING/SUCCEEDED/FAILED; creation status explicit                                                       |
| provider_reference                 | VARCHAR(128) NULL                 | B; length128 P; no external credential                                                                            |
| idempotency_key                    | UUID NOT NULL, không default      | UNIQUE; A16 ACCEPTED: giữ explicit, CHECK idempotency_key = reservation_id; không phải HTTP refund intent key     |
| origin_message_id                  | UUID NOT NULL, không default      | A17: envelope.event_id của ReservationCreated gốc; immutable, không FK sang service khác                          |
| expires_at                         | TIMESTAMPTZ NOT NULL              | A DEC-01; immutable snapshot từ ReservationCreated                                                                |
| settlement_due_at                  | TIMESTAMPTZ NULL                  | A DEC-01; NULL khi không schedule; calculation DEC-12 ACCEPTED                                                    |
| correlation_id                     | TEXT NULL                         | A DEC-01; không tự thu hẹp VARCHAR128 như bản cũ                                                                  |
| created_at, updated_at             | TIMESTAMPTZ NOT NULL              | B/A16: timestamp default là local DDL detail; updated_at được cập nhật mỗi mutation, không chỉ DEFAULT lúc insert |
| provider                           | VARCHAR(32) NOT NULL DEFAULT mock | P; local metadata cần rationale, không dùng để mở provider thật                                                   |
| failure_reason                     | VARCHAR(300) NULL                 | P; cancellation reason phải giữ trong giới hạn                                                                    |

Indexes P: (event_id,status), partial (settlement_due_at,id) WHERE status='PENDING'. CHECK status không tự enforce terminal transitions: cần guarded update dưới lock. Không tự làm nullable expiry để lách recovery.

### 2.2 refunds

| Column             | Type / null / default              | Constraint / nguồn                                                                                                |
| ------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| id                 | UUID NOT NULL; UUID default P      | PK B                                                                                                              |
| payment_id         | UUID NOT NULL                      | B; FK nội bộ payments(id); không cascade xóa lịch sử tiền                                                         |
| amount             | NUMERIC(12,2) NOT NULL             | B; CHECK >0                                                                                                       |
| status             | VARCHAR(16) NOT NULL               | B; canonical enum SUCCEEDED/FAILED; set explicit                                                                  |
| provider_reference | VARCHAR(128) NULL                  | A16: giữ nullable provider reference của refund; không lưu credentials                                            |
| created_at         | TIMESTAMPTZ NOT NULL DEFAULT now() | B; default P                                                                                                      |
| currency           | CHAR(3) NOT NULL DEFAULT VND       | P; phải nhất quán payment.currency                                                                                |
| reason             | VARCHAR(300) NOT NULL              | A16: HTTP vẫn optional; server gán reason mặc định ops hoặc reason hệ thống theo nguyên nhân, không ép caller gửi |
| actor_user_id      | UUID NULL                          | P; system NULL, ops actor validated; external ref không FK                                                        |

Index P (payment_id,status). Sum invariant cross-row không được giả vờ bảo vệ bằng ordinary CHECK: mọi writers phải khóa cùng parent payment trước SUM successful refunds và insert. Failed refunds không tính vào số đã hoàn.

### 2.3 processed_messages

| Column        | Type / null / default              | Constraint / nguồn                           |
| ------------- | ---------------------------------- | -------------------------------------------- |
| message_id    | UUID NOT NULL                      | PK B; bằng envelope.event_id                 |
| processed_at  | TIMESTAMPTZ NOT NULL DEFAULT now() | B; default P                                 |
| consumer_name | VARCHAR(64) NOT NULL nếu giữ       | P; metadata, không tự đổi PK thành composite |

PK đủ lookup/dedup. Atomic unique insert trong cùng TX domain, không check-then-act không bảo vệ concurrency. Lỗi phải rollback marker lẫn domain; duplicate đã commit được ACK mà không reset due/status.

### 2.4 outbox_events

| Column         | Type / null / default              | Constraint / nguồn                                                                                       |
| -------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| id             | BIGSERIAL NOT NULL                 | PK B; không dùng làm AMQP message ID                                                                     |
| event_id       | UUID NOT NULL                      | UNIQUE A DEC-01; stable across retry                                                                     |
| event_type     | VARCHAR(64) NOT NULL               | B; length P                                                                                              |
| aggregate_id   | UUID NOT NULL                      | B; polymorphic local reference, không external FK                                                        |
| aggregate_type | VARCHAR(32) NOT NULL               | A DEC-01; length P                                                                                       |
| payload        | JSONB NOT NULL                     | A17: toàn bộ immutable event envelope gồm payload và metadata JSON canonical; không chỉ business payload |
| correlation_id | TEXT NULL                          | A DEC-01; map original request context                                                                   |
| causation_id   | UUID NULL                          | A DEC-01; không bịa ID sau restart                                                                       |
| created_at     | TIMESTAMPTZ NOT NULL DEFAULT now() | B; original occurred_at semantics phải freeze                                                            |
| published_at   | TIMESTAMPTZ NULL, default NULL     | B; chỉ mark sau appropriate confirm/routing                                                              |
| routing_key    | VARCHAR(64) NOT NULL nếu giữ       | P; có thể derive immutable contract mapping; quyết định explicit                                         |

Index P: partial (id ASC) WHERE published_at IS NULL. Unique event_id là retry identity; BIGSERIAL không tự đảm bảo commit order/publish FIFO toàn cục. Payload/occurred_at/IDs không regenerate khi retry. Publisher chỉ đánh published sau confirm; broker outage giữ row unpublished.

### 2.5 cancelled_events

| Column           | Type / null / default                      | Constraint / nguồn                               |
| ---------------- | ------------------------------------------ | ------------------------------------------------ |
| event_id         | UUID NOT NULL                              | PK A DEC-03; business event ID                   |
| cancelled_reason | VARCHAR(300) NOT NULL                      | A logical reason; length P, đúng schema bound    |
| cancelled_at     | TIMESTAMPTZ NOT NULL                       | A; event occurred_at mapping phải rõ             |
| organization_id  | UUID NOT NULL nếu giữ                      | P; snapshot cho consistency validation, không FK |
| created_at       | TIMESTAMPTZ NOT NULL DEFAULT now() nếu giữ | P; local audit                                   |

Tombstone bền vững; không cleanup tùy tiện vì delayed/replayed create có thể resurrect. Bảng tự nó chưa serialize hai consumers chạy đồng thời; cần DEC-13 protocol.

### 2.6 Money, durability, migrations

Money domain dùng bigint minor units hoặc Decimal chính xác; serialize string hai decimals. Validate zero/negative/scale/exponent/overflow/currency; không cộng trừ Number. Persist expiry, due, correlation và cancellation marker để restart không cần timer RAM/request context. DEC-17 ACCEPTED: lưu payments.origin_message_id UUID NOT NULL từ ReservationCreated.envelope.event_id, không đổi khi redelivery/restart. Scheduler dùng ID này làm causation; Outbox giữ full immutable envelope JSONB và các cột metadata hiện hữu. Đây là thay đổi thiết kế được duyệt, chưa có schema/migration runtime.

Migration future: chỉ payment_db, apply vào isolated empty DB và upgrade fixture; kiểm unique/check/FK/index/default/null và counts. Không reset/drop demo DB để pass. Rollback code không tự xóa financial history; forward repair/backup được review khi có migration thật. Hiện migration verification NOT RUN.

## 3. HTTP contracts

Server canonical http://payment-service:8080, internal only. Không thêm public Gateway route. Success trả DTO trực tiếp; error envelope {error:{code,message,request_id}}. X-Request-Id optional UUID; preserve hợp lệ hoặc runtime policy generate; không leak stack/raw internal errors. UUID path/body strict; unknown properties reject; money syntactic validation chưa đủ domain positivity/range. Xem schemas tại shared/contracts/http/payment.openapi.json; không rút response thành summary input cũ.

| Method/path                                           | Request DTO / validation                                                                  | Response DTO / HTTP                        | Auth / idempotency / rule / PAY                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| GET /healthz                                          | Không body                                                                                | ProbeResponse {status:OK};200              | Liveness, không dependency; PAY-02/18                                   |
| GET /readyz                                           | Không body                                                                                | ProbeResponse200; ErrorResponse503         | Canonical DB+broker readiness; không copy Identity DB-only; PAY-02/18   |
| GET /internal/payments/{paymentId}                    | UUID; optional request ID                                                                 | PaymentDetail200;400/404                   | Internal, read-safe; BR-PAY-08; PAY-12                                  |
| GET /internal/payments/by-reservation/{reservationId} | UUID; optional request ID                                                                 | PaymentSummary200;400/404                  | Internal unique mapping, read-safe; PAY-12                              |
| POST /internal/payments/{paymentId}/simulate          | SimulatePaymentRequest required {outcome:SUCCESS or FAILURE}; timestamp/signature headers | SimulatePaymentResponse200;400/401/404/409 | DEC-05 HMAC; terminal409, không replay old result; BR-PAY-03/04; PAY-11 |
| POST /internal/payments/{paymentId}/refund            | Optional body RefundPaymentRequest {amount?,reason?}; one valid actor UUID                | RefundResponse200;400/401/403/404/409/502  | DEC-04/09/10; Identity EVENT check; BR-PAY-07; PAY-16                   |

PaymentDetail fields required: payment_id,reservation_id,event_id,organization_id,status,amount,currency,provider_reference(nullable),expires_at,settlement_due_at(nullable),refunded_amount,created_at,updated_at. PaymentSummary omits event/org/expiry/due but keeps payment/reservation/status/money/provider/refunded/timestamps. Simulate response requires payment_id,status,provider_reference(string); mock adapter must map failure too without inventing real provider integration. RefundResponse requires refund_id,payment_id,status,amount,currency. DTO additionalProperties:false. Reason1..300 if present; amount omission khác null hoặc zero.

HMAC DEC-05 ACCEPTED: PAYMENT_SIMULATE_HMAC_SECRET >=32 bytes; X-Lamu-Timestamp epoch digits within +/-300 seconds; X-Lamu-Signature sha256=<64 lowercase hex>; signed string `${timestamp}.${paymentId}.${outcome}`. Validate digest format/length before timingSafeEqual; missing/duplicate/tampered/expired headers401. Window limits replay, terminal invariant rejects re-settlement; không tự thêm nonce contract.

Refund: actor X-User-Id một UUID; thiếu/sai/duplicate401. Đọc payment context, gọi Identity POST /internal/authorization/check với user_id,permission=payment.refund,resource_type=EVENT,resource_id=payment.event_id,organization_id=payment.organization_id; timeout UPSTREAM_TIMEOUT_MS default3000 và request ID. allowed:false403; network/5xx/timeout502, không mutation. Không cần Event resolver (DEC-06). Header là internal trust assumption, không cryptographic authentication cho internet. Sau allow mới mở transaction/lock/reread trạng thái và remaining. Non-SUCCEEDED, exhausted hoặc excess409; malformed/zero/negative amount400. No Idempotency-Key contract: partial-refund retry sau response timeout có thể hoàn thêm nếu còn dư; DEC-15 ACCEPTED, phương án A, không tuyên bố idempotent intent chỉ vì có row lock.

## 4. Event contracts và topology

Tất cả 5 schemas Draft-07; envelope/payload additionalProperties:false. Envelope required event_id,event_type,version=1,occurred_at RFC3339 UTC Z,aggregate_type,aggregate_id,producer,payload. UUID formats. Envelope event_id là message identity, khác payload.event_id là business event. Validate schema và semantic messageId/envelopeID, aggregateID/payloadID, event/routing/type/version/producer; schema không enforce cross-field equality.

| Event              | Producer -> consumer                     | Exchange / routing / queue                                                                   | Required payload                                                                        |
| ------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| ReservationCreated | registration -> payment                  | luma.registration / reservation.created.v1 / payment.checkout                                | reservation_id,event_id,organization_id,user_id,total_amount,currency,expires_at        |
| EventCancelled     | event -> payment và registration độc lập | luma.event / event.cancelled.v1 / payment.event-cancelled; registration.event-snapshot riêng | event_id,organization_id,slug,title,status=CANCELLED,starts_at,ends_at,cancelled_reason |
| PaymentSucceeded   | payment -> registration                  | luma.payment / payment.succeeded.v1 / registration.saga                                      | payment_id,reservation_id,event_id,amount,currency                                      |
| PaymentFailed      | payment -> registration                  | luma.payment / payment.failed.v1 / registration.saga                                         | payment_id,reservation_id,event_id,failure_reason1..300                                 |
| RefundCompleted    | payment -> chưa có MUST consumer         | luma.payment / refund.completed.v1 / không queue MUST                                        | refund_id,payment_id,reservation_id,event_id,organization_id,amount,currency            |

Business exchanges topic durable; DLX luma.dead direct durable. Hai Payment queues durable/prefetch=1, x-dead-letter-exchange=luma.dead, x-dead-letter-routing-key=<queue>; <queue>.dlq bind direct đúng queue key. Không copy Identity M3 lamu.events/identity.m3.delivery.v1. Actual deployed bindings UNVERIFIED.

AMQP persistent delivery; messageId=envelope.event_id; correlationId original request; causation theo DEC-17 ACCEPTED: handlers dùng incoming envelope.event_id; scheduled settlement dùng payments.origin_message_id; ops command không bịa event ID. Không thêm correlation JSON field trái strict schema. AMQP timestamp numeric, JSON occurred_at UTC string; causation_id nằm trong AMQP headers.causation_id; messageId từ envelope.event_id, correlationId từ metadata bền vững, timestamp là Unix epoch seconds numeric suy từ occurred_at. Không thêm field ngoài strict JSON Schema. [amqplib publish](https://amqp-node.github.io/amqplib/channel_api.html#channel_publish).

Outbox trong cùng TX domain, publish sau commit, không giữ row lock khi chờ broker. PaymentSucceeded/Failed mandatory:true theo Payment design; RefundCompleted mandatory:false accepted DEC-07 vì không MUST consumer. Handle basic.return trước confirm; confirm không chứng minh consumer đã xử lý. Publish buffer boolean/backpressure không phải broker confirmation. [RabbitMQ confirms](https://www.rabbitmq.com/docs/confirms).

Consumer marker+domain cùng TX, ACK sau commit. Retry in-process1s->5s->25s, rồi nack(requeue=false) sang DLQ, không requeue=true/hotloop. DEC-18 ACCEPTED: một initial attempt + 3 retries sau 1s/5s/25s = 4 attempts; mỗi failed transaction kết thúc trước thời gian chờ. Replay thủ công cùng message_id; không xóa marker để force effect lặp. Outbox retries khác consumer retry/DLQ; không nack outbox DB row.

## 5. Transaction protocols (DEC-12..DEC-21 ACCEPTED)

> Triển khai 2026-12-10: Create (PAY-05), Poller và Settle cho mock success/failure (PAY-07/08/09, `src/infrastructure/settlement.repository.ts`). Relay (PAY-10). Refund nghiệp vụ (PAY-13, `src/infrastructure/refund.repository.ts`, 2026-12-11; HTTP/RBAC ở PAY-16). Late success (PAY-14, 2026-12-11): SUCCEEDED + refund toàn phần `LATE_SUCCESS` + RefundCompleted cùng TX, poller lấy cả payment quá hạn. Cancel (PAY-15, 2026-12-11, `src/infrastructure/cancellation.repository.ts`): consumer `payment.event-cancelled` trong checkout worker; một TX gồm dedupe, tombstone, FAILED `EVENT_CANCELLED` cho PENDING và refund phần còn lại cho SUCCEEDED.

DEC-13: READ COMMITTED, cùng pinned transaction; acquire event-scoped transaction advisory lock bằng statement riêng rồi read tombstone ở statement sau. Không session lock lưu qua pool. Key namespace/hash/mapping phải được review; hash collisions chỉ serialize thêm, mọi path phải dùng cùng mapping. Dùng event->dedupe->payment lock order thống nhất; cancel lock nhiều payments theo UUID order.

- Create (PAY-05): validate trước TX; event lock, atomic marker, đọc tombstone; reservation unique insert PENDING hoặc FAILED; lưu due/expiry context một lần. Commit rồi ACK. Duplicate logical reservation không reset due/status; payload mismatch policy ACCEPTED theo DEC-13: so sánh immutable event/org/user/amount/currency/expiry; không overwrite; quarantine/manual review qua DLQ hiện hữu theo retry/DLQ policy đã chốt là ACCEPTED, benign duplicate vẫn bỏ qua theo canonical, không silently overwrite immutable context.
- Poller (PAY-07): candidate read không claim ngoài TX; event lock trước payment FOR UPDATE SKIP LOCKED; reread PENDING/due/cancellation. Không payment->event inversion.
- Settle (PAY-06/08/09/11/14): shared use case; event lock rồi row lock, reread status; actual clock sau lock. Terminal API409, worker no-op. Failure writes FAILED+PaymentFailed; cancellation-generated failure không PaymentFailed. Normal success SUCCEEDED+PaymentSucceeded; late success SUCCEEDED+full refund+RefundCompleted. Cùng TX.
- Refund (PAY-13/16): Identity HTTP hoàn tất trước TX; payment lock rồi SUM successful refunds, validate requested hoặc remaining; refund+outbox nguyên tử. Auto refund cùng helper invariant không self-HTTP/giả ops actor.
- Cancel (PAY-15): event lock, marker+tombstone, payment locks; PENDING->FAILED; SUCCEEDED refund remaining; FAILED/no remaining không effect mới. Commit rồi ACK. DEC-19 ACCEPTED: MVP all-in-one TX; failure_reason EVENT_CANCELLED, full reason tối đa300 ký tự ở tombstone. Release cần volume/lock-duration evidence và ngưỡng vận hành được chốt sau đo; không tự đặt số hoặc hứa unbounded scale. Chunking deferred, cần durable progress/ACK design và approval riêng.
- Relay (PAY-10): DEC-14 single-active/no-overlap ACCEPTED. Read immutable snapshot, release DB transaction, publish/confirm, mark published qua TX ngắn. Confirm-before-mark crash republish cùng ID. BIGSERIAL không proof FIFO/global order; không claim exactly-once.

DEC-12 scheduling ACCEPTED: processing-time+delay thay occurred_at+delay để khớp architecture:221; persist due một lần, duplicate/restart không tính lại. DEC-21: DB clock_timestamp() một lần sau các required locks; unit test dùng clock seam nhưng production decision dùng DB actual clock; now()/CURRENT_TIMESTAMP giữ transaction-start. Equality không late vì rule dùng >. [PostgreSQL datetime](https://www.postgresql.org/docs/16/functions-datetime.html), [locking](https://www.postgresql.org/docs/16/explicit-locking.html), [READ COMMITTED](https://www.postgresql.org/docs/16/transaction-iso.html).

Chỉ retry transaction khi chắc chắn aborted (serialization/deadlock theo policy review); timeout/disconnect có unknown commit không được tự retry partial refund mù. API query/audit kết quả trước ops retry; DEC-15 chọn A: không thêm HTTP operation key; mở rộng retry-safe refund intent cần proposal/approval mới.

## 6. Reliability acceptance scenarios

| Scenario                                          | Invariant / recovery                                           | Verification đề xuất                                                       |
| ------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Same message ID duplicate                         | Marker chặn repeated domain effect                             | Deliver/replay/concurrent sessions                                         |
| Different IDs same reservation                    | Unique logical payment, không reset due/status                 | DB unique + duplicate events                                               |
| Worker/simulate race                              | Một terminal winner/outbox effect                              | Barrier hai actors                                                         |
| Late settlement                                   | Full refund, không PaymentSucceeded                            | Clock trước/đúng/sau expiry                                                |
| Cancel trước create                               | Durable marker => create FAILED                                | Sequential replay                                                          |
| Cancel/create đồng thời absent rows               | Không lọt PENDING sau cancel                                   | Hai sessions lock-wait/barrier                                             |
| Cancel/settle race                                | Cancel thắng FAILED; settle thắng refund remaining             | Cả hai winning orders                                                      |
| User release sau emitted success                  | Registration non-HELD ACK/ignore; ops refund MUST              | E2E và runbook; PAY-22 auto STRETCH                                        |
| Concurrent refund                                 | SUM successful<=amount                                         | Manual/manual và manual/auto                                               |
| Full sau partial                                  | Chỉ remaining                                                  | 30 rồi full remaining70 trên100                                            |
| Restart PENDING                                   | Scan persisted due/expiry                                      | Kill trước/sau due                                                         |
| Broker down sau DB commit                         | Unpublished outbox còn                                         | Stop/recover broker                                                        |
| Confirm lost hoặc mark chưa commit                | Same-ID republish, dedup downstream                            | Kill confirm-before-mark                                                   |
| Consumer commit-before-ACK crash                  | Redelivery không mutate lần hai                                | Kill child process                                                         |
| Invalid message                                   | No mutation, đúng policy/DLQ                                   | Negative schema/semantic cases                                             |
| DLQ replay                                        | Giữ ID; không auto replay                                      | Manual replay processed/unprocessed                                        |
| Identity down                                     | Fail closed502, no mutation/no held lock qua HTTP              | Timeout/5xx injection                                                      |
| Success settle trước hạn nhưng deliver sau expiry | Registration recheck không ticket sai; tiền có thể chưa refund | DEC-20 ops compensation ACCEPTED; không tự mở PAY-22                       |
| Valid reason300 ký tự                             | Không prefix overflow VARCHAR300                               | DEC-19 ACCEPTED: failure_reason EVENT_CANCELLED; full reason tại tombstone |
| Cancellation khối lượng lớn                       | Bounded lock/TX, hoặc durable batch design riêng               | Measure dataset/timeouts, không ACK sớm                                    |

## 7. Verification và giới hạn

Xem [test plan](PAYMENT_TEST_PLAN.md) cho source32cases/aliases và proposed33..48, [traceability](PAYMENT_TRACEABILITY_MATRIX.md) cho BR/PAY/module/evidence. Phần này là design để kiểm, không phải test PASS. Contract validator và4 helper/static tests từ phiên phân tích trước không kiểm Payment business runtime. DB/broker/migration/concurrency/HMAC HTTP/recovery/E2E: NOT RUN.

Không release success hoàn chỉnh trước PAY-14; không coi expiry guard tại settle loại bỏ delayed delivery. Không tự thêm automatic refund queue, real provider, REST create hoặc reconciliation vào MUST. Không package install/migration/source change trong đợt cập nhật này.

## Lịch sử cập nhật

- 2026-11-30: Đồng bộ ID gốc và accepted ADR; bổ sung column ledger, canonical6API/5events, transaction/recovery scenarios; đánh dấu toàn bộ quyết định mới PROPOSED, chưa thay contracts/schema/runtime.

- 2026-11-30: Người dùng phê duyệt DEC-12..DEC-21 (ADR-0010), chọn A cho DEC-15; giữ explicit idempotency_key/refund provider reference, optional HTTP reason với server default, correlation TEXT, updated_at mỗi mutation; thêm durable origin_message_id và full immutable Outbox envelope theo DEC-17. Chưa tạo source/schema/migration hoặc đổi HTTP/event contracts.

## PAY-03 implementation ledger — 2026-12-01

Working copy đã hiện thực Prisma 7.10.1 và SQL; focused schema và full mandatory gates PASS; xem nghiệm thu cuối trong TestPlan. Column ledger phía trên giữ ký hiệu nguồn B/A/P để truy vết; các local details liệt kê dưới đây đã được review cho implementation này, không đổi DEC IDs hoặc biến thành ADR mới.

| Phần                     | DDL hiện có / phạm vi                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owned models             | Payment, Refund, ProcessedMessage, OutboxEvent, CancelledEvent; không share Prisma schema/model với service khác                                                                                     |
| Money                    | payments/refunds NUMERIC(12,2), CHECK amount >0 và <=9999999999.99; PostgreSQL NaN bị reject qua upper-bound CHECK; currency VND                                                                     |
| Identity/status          | reservation_id UNIQUE, idempotency_key UNIQUE và CHECK bằng reservation_id; Payment PENDING/SUCCEEDED/FAILED, Refund SUCCEEDED/FAILED; external UUID references không local FK                       |
| Local relation           | refunds.payment_id → payments.id, ON DELETE RESTRICT / ON UPDATE NO ACTION; không cross-service FK                                                                                                   |
| Durable identity         | origin_message_id UUID NOT NULL, UPDATE bất biến bằng trigger; outbox BIGSERIAL id, unique event_id, JSONB object payload; snapshot fields bất biến, published_at được đổi                           |
| Audit/defaults           | payments/refunds UUID default gen_random_uuid(); VND default; payments.updated_at ORM @updatedAt và raw SQL trigger clock_timestamp(); refund currency/actor UUID, tombstone org/created_at được giữ |
| Reviewed lengths         | provider_reference128 nullable ở payment/refund; failure_reason 300; refund reason300; cancelled_reason300; event_type 64; aggregate_type 32; correlation_id TEXT                                    |
| Omitted optional details | Không thêm provider, processed consumer_name hoặc outbox routing_key; topology/consumer metadata chưa triển khai                                                                                     |
| Lookup/index             | payment event/status, refund payment/status; payments_pending_due_idx(settlement_due_at,id) chỉ PENDING; outbox_unpublished_idx(id) chỉ published_at IS NULL                                         |

Prisma pin 7.10.1 bật partialIndexes preview để schema biểu diễn đúng hai SQL partial indexes. Due predicate dùng raw PostgreSQL-normalized form ((status)::text = 'PENDING'::text), unpublished predicate dùng nullable object form. Đây là sửa schema representation để actual migrate diff so sánh đúng, không bỏ gate. [Prisma ORM v7 indexes](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/indexes#configuring-partial-indexes-with-where) mô tả preview flag, raw predicates và normalized casts khi introspect.

Migrations: 202612010001_payment_core tạo đủ final columns ngay từ đầu, gồm origin_message_id; 202612010002_payment_constraints cài CHECK/trigger. Populated fixture áp SQL core, resolve migration core đã applied, rồi chạy CLI deploy hardening và diff; không tuyên bố migrate từ một legacy schema thiếu origin, không backfill dữ liệu giả. Nếu fixture có amount 0, hardening fail và rollback, giữ dữ liệu để sửa minh bạch.

Persistence DECIMAL không chứng minh wire validation scale/exponent: raw PostgreSQL NUMERIC có thể round scale. Cross-row SUM(refunds), payment/refund currency matching, terminal transitions và consumer transaction protocol vẫn cần application locking/validation ở các PBI sau. Không coi ordinary CHECK là cross-row consistency proof.

### Hardening failure: schema rollback và migration history

Test đã siết failed hardening phải có Prisma history finished_at NULL, giữ financial snapshots và không để lại CHECK cài trước failed statement. PostgreSQL transactional rollback không tự xóa Prisma failed-migration history. Hardening từ chối dữ liệu sai; vận hành cần reviewed data repair/resolve workflow trước retry, không tự reset/backfill hoặc mutate history. Baseline resolve trong upgrade fixture chỉ ghi nhận initial core schema test đã áp, không phải automatic recovery policy.

## PAY-04 wire và transport implementation — 2026-12-01

**Technical foundation VERIFIED.** Strict Ajv dùng năm canonical schemas, không coerce; reject malformed UTF-8/JSON, unknown/invalid envelope/payload và aggregate_id không khớp payload identity. Queue/exchange/routing phải khớp catalog. Wire-valid zero money/old timestamps không bị chuyển thành domain policy trong adapter.

Delivery yêu cầu messageId=event_id, type=event_type, deliveryMode=2 và numeric timestamp=floor(occurred_at epoch milliseconds/1000). correlationId optional string tối đa 255 UTF-8 bytes (AMQP shortstr); DB correlation_id vẫn TEXT, giữ nguyên >128 khi vừa wire limit, reject oversize/no truncate. Inbound causation_id nếu present phải UUID, null reject; absent optional. Metadata không thêm vào JSON envelope.

Pure publication helper chỉ nhận Payment-produced events, tạo catalog route, persistent JSON properties, stable ID/type/timestamp/context và mandatory=true cho PaymentSucceeded/PaymentFailed, false cho RefundCompleted. Chưa publish/confirm/Outbox marking. Topology là ba topic exchanges + direct dead, hai durable queues/DLQs. Dedicated channel prefetch=1/manual ACK; retry decode/handler 1s/5s/25s, bốn attempts rồi NACK false; ACK send failure không rerun resolved handler.

Reports chỉ queue/kind/attempt count. Runtime worker startup, domain handlers, transaction dedupe/commit-before-ACK và Outbox relay vẫn chưa hiện thực; Stage 2 chưa hoàn tất. [Single evidence table](PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01) gồm TDD wire-limit/mutation proof và actual broker boundaries.
