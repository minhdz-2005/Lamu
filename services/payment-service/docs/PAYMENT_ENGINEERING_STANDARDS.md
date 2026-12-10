# Payment Service — Engineering Standards

## Phạm vi triển khai Stage 2 PAY-04 — 2026-12-02

**Checkpoint PAY-05 — 2026-12-10: IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** ReservationCreated hợp lệ tạo đúng một payment PENDING (hoặc FAILED `EVENT_CANCELLED` khi tombstone đã tồn tại) trong một transaction READ COMMITTED: event advisory lock → marker `processed_messages` → so sánh immutable payload → insert; consumer chỉ ACK sau commit. Worker opt-in chỉ subscribe `payment.checkout`. [Evidence PAY-05](PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Chưa đóng Stage 2: chưa PAY-06/10/15/17 đầy đủ, settlement, refund, Outbox relay hoặc handler `EventCancelled`; các cancellation race tests chỉ là SQL fixture. Banner PAY-04 ngay dưới là snapshot lịch sử.

PAY-04 **technical messaging foundation IMPLEMENTED / VERIFIED**; chưa runtime startup/domain handlers/transactional dedupe/Outbox relay và chưa triển khai PAY-05. Người dùng đã cho phép chia nhỏ commit và push riêng PAY-04. Base trước các commit này là cb01f2b, đã merge main@19d8530 (PR #12). [Checkpoint hiện hành](PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02) ghi re-verification và giới hạn; snapshot trước push: final pre-push hook/push outcome PENDING; actual hook và remote outcome được báo trong chat. Các câu no commit/push, HEAD b2add83 và evidence ngày 2026-12-01 bên dưới là snapshot lịch sử, không còn là permission blocker. IDs và các quyết định ACCEPTED giữ nguyên.

Snapshot giai đoạn phân tích/phê duyệt trước implementation (lịch sử): Ngày: 2026-11-30. Chỉ cập nhật tài liệu. [AGENTS](../../../AGENTS.md), [CONSTRAINTS](../../../CONSTRAINTS.md) và accepted ADRs là baseline. Người dùng đã phê duyệt DEC-12..DEC-21; chỉ cập nhật tài liệu/ADR, chưa code.

## Phê duyệt DEC-12 đến DEC-21 — 2026-11-30

Người dùng đã phê duyệt trực tiếp trong chat: “Tôi phê duyệt DEC-12 đến DEC-21 theo khuyến nghị, chọn A cho DEC-15 và các lựa chọn cụ thể đã nêu ở DEC-16/17.” Nguồn quyết định hiện hành: [ADR-0010 — Payment reliability và data decisions](../../../docs/adr/0010-payment-reliability-and-data-decisions.md). Owner quyết định: người dùng/phụ trách Payment; approval evidence là chỉ thị trên, không suy thành review của các service owner chưa thực hiện. DEC-12..DEC-21 là **ACCEPTED**. Các lần mô tả PROPOSED trước đó là lịch sử đề xuất.

Chấp thuận thiết kế trước đây không cấp quyền implementation; chỉ thị sau đó cho phép riêng PAY-02. Schema/migration, canonical API/event artifacts và nghiệp vụ vẫn chưa được yêu cầu triển khai. Business runtime Payment vẫn SPECIFICATION ONLY; tests/migration/concurrency/recovery/E2E chưa chạy vẫn NOT RUN. Test cases 33..48, file/harness chưa có và STRETCH vẫn giữ nhãn kế hoạch/PROPOSED khi phù hợp. Gates cần bằng chứng thực thi vẫn bắt buộc.

## TypeScript/NestJS và layers

Giữ Nest11/Prisma7/npm/Node16 CommonJS theo repo; không copy Nest12-only API. Strict types, decorator metadata; không import type cho injected classes. Build tsc/Nest rồi chạy JS; không tsx Nest entrypoint. Domain trả object mới, không mutate input hoặc singleton request context. File kebab-case, class PascalCase, tên mô tả intent; JSON snake_case/UUID/RFC3339UTC/decimal strings.

| Layer          | Responsibility                             | Allowed                           | Forbidden                        |
| -------------- | ------------------------------------------ | --------------------------------- | -------------------------------- |
| domain         | Money/state/refund policy                  | Pure TypeScript                   | Nest/Prisma/Express/AMQP/network |
| application    | Create/settle/refund/cancel use cases      | Domain, technical seams cần thiết | Request/Response, ACK            |
| api            | DTO/header/HMAC/status mapping             | Application/runtime helpers       | ORM mutation trong controller    |
| infrastructure | Prisma/parameterized SQL/Identity adapter  | Technical dependencies            | Cross-service DB/model           |
| messaging      | Schemas/topology/retry/ACK/relay/scheduler | Application/broker adapter        | Duplicate business policy        |

Giữ scaffold api/application/domain/infrastructure/messaging. Không interfaces tree song song, generic base repository/UnitOfWork, GodService, CQRS/event sourcing/Kubernetes/ledger mới. Split theo responsibility/testability, không theo line limit máy móc. Ports chỉ tại seam có giá trị thật.

## API/security/errors

Controller mỏng; explicit POST 200 theo OpenAPI, không mặc định 201. Strict DTO whitelist/forbidNonWhitelisted; optional không tự nhận null. Validate UUID/money range/scale/currency/time và duplicate raw headers. Success DTO trực tiếp, error `{error:{code,message,request_id}}`; không raw ORM/SQL/stack objects. Catch phải map/rethrow/log an toàn, không swallow. Business status giữ400/401/403/404/409/502. Rate limiting cần test 429 và documentation review có scope ở implementation; không tự đổi contract ở đợt này.

HMAC nằm API guard, không business domain: tối thiểu 32 bytes secret; canonical string/headers/window theo DEC-05; kiểm tra format/length trước timingSafeEqual; duplicate/tamper/window tests. Không log signature/token/key. Actor header chỉ đáng tin trong internal deployment boundary, không tự là cryptographic authentication. Identity là permission authority duy nhất; EVENT payment.refund dùng IDs từ payment, không suy role local hoặc gọi Event resolver.

## Money/DB/transactions

Chỉ payment_db; UUID references không cross-service FK. Local refunds.payment_id FK hợp lệ. NUMERIC(12,2) tối đa 9999999999.99; bigint minor units/Decimal cho arithmetic, không Number. Validate positivity/scale/range/VND; default không thay check. Payment chỉ PENDING/SUCCEEDED/FAILED; refund không đổi sang REFUNDED.

Domain+processed marker+outbox cùng transaction client. Atomic dedupe insert, ACK sau commit. Tất cả refund writers khóa parent payment trước SUM successful refunds; amount omitted=remaining; exhausted409. Identity HTTP trước TX, re-read state/remaining sau lock. Không HTTP/broker/SMTP khi giữ DB row locks. Parameterized/tagged SQL, UUID casts; không string interpolation input.

Lock protocol DEC-13 / DEC-21 ACCEPTED: event→payment; READ COMMITTED; acquire event lock statement riêng rồi đọc tombstone statement sau; clock thực sau lock, không transaction-start now(). Poller scan candidates trước nhưng không payment→event lock inversion. Retry chỉ known-aborted TX, không unknown commit/timeouts cho partial refund. Migration cần empty/upgrade/index/constraint evidence; không reset/drop data để pass.

## Messaging/recovery/operations

Envelope event_id khác payload event_id. Schema cùng semantic checks messageId/aggregateId/type/producer/routing/version. Stable event ID/payload/timestamps qua retry; không regenerate. Correlation/causation durable mapping DEC-17 ACCEPTED. Retry 1s / 5s / 25s rồi NACK với requeue=false đúng luma.dead; tổng số attempts DEC-18 ACCEPTED. Replay thủ công cùng ID, không xóa dedupe; không promise exactly-once.

Publish ngoài DB locks, mark sau confirms và routing result. mandatory return không thành success chỉ vì ACK. RefundCompleted mandatory:false ACCEPTED DEC-07; không tự thêm email queue. BIGSERIAL không global FIFO; single active relay/no-overlap DEC-14 ACCEPTED, replica = 1 không tự đủ khi rolling deploy.

Durable due/expiry/tombstone; timer RAM không nguồn sự thật. Không tự cleanup tombstone làm delayed create resurrect. Cancellation volume một TX phải đo; chunking cần durable progress và quyết định ACK. Reason dài 300 ký tự không thêm prefix gây overflow. healthz=liveness, readyz=DB+broker canonical, không copy Identity DB-only. Shutdown hữu hạn, không ACK trước commit. Logs safe IDs/status/duration, không secret/raw stack hoặc toàn bộ PII. Proposed metrics: outbox age/count, overdue PENDING, retries/DLQ, Identity failures; runtime UNVERIFIED.

## Testing/review/DoD

Sau implementation approval: RED→minimal GREEN→refactor; outcome assertions, injectable clock và barrier giữa hai DB session. Mock không thay PostgreSQL thật, RabbitMQ thật, process kill và E2E. Root discovery chỉ `tests/**/*.spec.ts` và `tests/**/*.spec.cjs`; wire Payment build/types/coverage/format và xác nhận report có Payment source. Coverage branches/functions/lines/statements >= 80%; npm test không tự bật coverage. Không skip/delete/ease assertions hoặc hạ threshold.

Correctness/security/consistency trước style. Cross-service contract cần owners review. Evidence command/version/exit/assertions/limitations; NOT RUN không đổi thành PASS bằng suy luận. AC cộng DoD: runtime đúng, tests/review/coverage, migrations/config/rollback verified, docs/evidence cập nhật. Deployment/merge không được suy từ documentation approval.

## Agent rules

1. Đọc constraints/canonical sources/task trước sửa; không đọc secret thừa.
2. Giữ ID gốc PAY-01..PAY-25; legacy PAY-26..PAY-29 không được đổi tên, xóa hoặc tính trùng.
3. DEC-01..DEC-11 ACCEPTED, DEC-12..DEC-21 ACCEPTED; không rewrite accepted ADR.
4. Scope bounded, preserve edits người khác; không drive-by refactor/packages/skills.
5. Không frontend mock REFUNDED/settle-on-read thành backend requirement.
6. Findings có severity/evidence/impact/action/verification/PAY; phân biệt design risk / runtime failure.
7. Chỉ commands thật hoặc nhãn PROPOSED; kiểm side effects trước full suite/DB/Compose.
8. Đợt hiện tại chỉ sửa 10 tài liệu; inputs/code/config/contracts/ADRs giữ nguyên.

## Skill Usage Matrix

Đã đọc và áp dụng trong analysis/plan; không tuyên bố implementation đã chạy.

| Skill                          | Status           | Mục đích và kết quả                            | Tài liệu liên quan  |
| ------------------------------ | ---------------- | ---------------------------------------------- | ------------------- |
| using-superpowers              | APPLIED          | Workflow/scope                                 | Repository analysis |
| brainstorming                  | APPLIED design   | Alternatives/tradeoffs                         | Architecture        |
| dispatching-parallel-agents    | APPLIED          | Ownership độc lập                              | 10 tài liệu         |
| verification-before-completion | APPLIED          | Evidence trước claims                          | Test plan           |
| context-engineering            | APPLIED          | Snapshot/source hierarchy                      | Repository analysis |
| spec-driven-development        | APPLIED plan     | Requirements/approval                          | Requirements        |
| planning-and-task-breakdown    | APPLIED          | Tasks/dependencies                             | Implementation plan |
| constraint-driven-development  | READ/FOLLOWED    | Giữ constraints hiện hữu, không hạ quality bar | Standards           |
| codebase-architecture          | APPLIED          | Reuse layers/surface nhỏ                       | Architecture        |
| architecture-patterns          | APPLIED          | Pure domain/seams                              | Architecture        |
| microservices-patterns         | APPLIED          | DB ownership/choreography                      | Technical           |
| architecture-decision-records  | APPLIED          | Accepted/proposed                              | Decisions           |
| monorepo-management            | APPLIED          | Workspace/gate inclusion                       | Repository          |
| api-and-interface-design       | APPLIED          | DTO/errors/idempotency                         | Technical           |
| saga-orchestration             | APPLIED          | Compensation/recovery                          | Technical           |
| security-and-hardening         | APPLIED          | HMAC/trust/failclosed                          | Tests               |
| source-driven-development      | APPLIED          | Official PostgreSQL/Rabbit/amqplib semantics   | Technical           |
| nestjs                         | APPLIED          | Version/DI/tsc                                 | Standards           |
| nestjs-feature                 | APPLIED          | DTO/controller/use case                        | Architecture        |
| nestjs-testing                 | APPLIED plan     | Test levels/isolation                          | Tests               |
| nestjs-production              | APPLIED plan     | Probes/config/shutdown                         | Tests               |
| prisma-cli                     | APPLIED analysis | Sideeffects, không migrate                     | Plan                |
| prisma-client-api              | APPLIED          | TX/SQL/rollback                                | Technical           |
| test-driven-development        | APPLIED plan     | RED/GREEN cho triển khai tương lai             | Plan                |
| incremental-implementation     | APPLIED plan     | Thin slices, reliability làm sớm               | Plan                |
| ci-cd-and-automation           | APPLIED          | Gates hiện hữu và khoảng trống harness         | Tests               |
| clean-code                     | APPLIED          | Responsibilities/naming                        | Standards           |
| code-simplification            | APPLIED          | Không wrapper hoặc refactor thừa               | Architecture        |
| code-review-and-quality        | APPLIED          | Evidence/severity/review                       | Findings            |
| documentation-and-adrs         | APPLIED          | Tái sử dụng 10 tài liệu/drift/authority        | 10 tài liệu         |
| spreadsheets                   | APPLIED readonly | 11 sheets, 17 công thức và hidden audit        | Requirements        |
| documents                      | APPLIED readonly | Toàn bộ Word body, tables và footer            | Requirements        |

Không tìm thấy improve-codebase-architecture, anti-slop, anti-slop-code, ai-slop-cleaner, api-design-and-evolution ở roots khảo sát. Thay bằng codebase-architecture/clean-code/code-simplification/code-review-and-quality/api-and-interface-design; không cài thêm. Không thấy .agent/skills hoặc Antigravity global directories tại paths đã kiểm; không khẳng định mọi vị trí trên máy. Generic camelCase/422/monolith-first/commit/newtasks-tree defaults không thắng Lamu/user scope.

## Chi tiết quyết định đã chốt

| Decision | Thiết kế ACCEPTED cần truy vết                                                                                                                                                                                                                                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DEC-12   | Due lấy từ processing time lúc tạo payment hợp lệ lần đầu + delay; persist một lần, không reset khi duplicate/restart.                                                                                                                                                                 |
| DEC-13   | Transaction advisory lock theo event, pinned transaction READ COMMITTED; statement lấy lock riêng rồi đọc tombstone; event → payment; payload immutable mâu thuẫn không overwrite, quarantine/manual review qua DLQ hiện hữu theo retry policy.                                        |
| DEC-14   | Một Outbox relay active, stop/start không overlap; multi-relay deferred; stable event ID và dedupe vẫn bắt buộc.                                                                                                                                                                       |
| DEC-15   | Chọn A: giữ HTTP refund contract, không operation key mới; không retry partial refund khi commit outcome chưa rõ, ops đối soát trước retry.                                                                                                                                            |
| DEC-16   | Giữ payments.idempotency_key UNIQUE bằng reservation_id; giữ refunds.provider_reference nullable; reason request optional, server default cho ops/system; correlation_id TEXT; cập nhật updated_at khi mutation.                                                                       |
| DEC-17   | payments.origin_message_id UUID NOT NULL, immutable từ ReservationCreated envelope event_id; Outbox payload lưu FULL immutable envelope cùng metadata hiện hữu; AMQP messageId/correlationId, numeric timestamp, custom headers.causation_id; không thêm field vào strict JSON schema. |
| DEC-18   | Initial attempt + 3 retries 1s/5s/25s, tổng 4 attempts; chỉ tự retry DB transaction chắc chắn aborted, không ambiguous commit.                                                                                                                                                         |
| DEC-19   | Failure reason ngắn EVENT_CANCELLED, full cancellation reason ở tombstone; một TX MVP với volume/lock-duration performance gate; chưa đặt numeric bound khi chưa đo, batching deferred.                                                                                                |
| DEC-20   | Delayed success delivery dùng ops compensation/test/runbook; automatic ReservationReleased refund PAY-22 vẫn STRETCH.                                                                                                                                                                  |
| DEC-21   | Đọc clock_timestamp() đúng một lần sau required locks; strict decision_time > expires_at, equality không late.                                                                                                                                                                         |

## Lịch sử phê duyệt

- 2026-11-30: Người dùng phê duyệt DEC-12..DEC-21 theo khuyến nghị, chọn A cho DEC-15 và chi tiết DEC-16/17; đồng bộ ADR-0010 và ACCEPTED. Không code/migration/contract change hoặc runtime verification.

## Áp dụng PAY-03 — 2026-12-01

TDD RED khi module/migration chưa có đã được theo sau bằng focused GREEN 62 tests và final full-root regression PASS. Chạy npm run test:payment:db trên Docker PostgreSQL disposable; không dùng production/demo DATABASE_URL hoặc reset Identity schema. Root test:m1 cần discover cả hai specs DB mới; fixture tạo sub-databases UUID riêng và kiểm host/test name trước thao tác. Không thêm skip, suppression hoặc hạ 80% coverage/diff gate.

Prisma 7.10.1 pin cùng repository, partialIndexes preview có nguồn [Prisma v7 docs](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/indexes#configuring-partial-indexes-with-where); PostgreSQL-normalized raw casts phải khớp actual diff. Validate CHECK/triggers bằng real SQL, không thay bằng Prisma-only metadata. Ordinary CHECK không kiểm cross-row SUM; raw NUMERIC typmod không thay wire validation. Migration hardening fail atomically với invalid financial fixtures; không âm thầm backfill/sửa dữ liệu. Audit hiện3 HIGH/ 0 CRITICAL effect/Prisma còn báo riêng sau cross-spawn security patch; không suppress hoặc force downgrade Prisma.

## Áp dụng PAY-04 — 2026-12-01

**Technical foundation VERIFIED** qua strict canonical validation, units và actual broker tests. Mỗi queue dùng dedicated channel prefetch=1/manual ACK; malformed metadata/schema cũng theo retry 1s/5s/25s rồi NACK requeue=false. ACK transport failure không được chạy lại successful handler trong delivery này. CorrelationId wire <=255 UTF-8 bytes, giữ nguyên giá trị hợp lệ, reject oversize; DB correlation TEXT không bị thu hẹp.

Disposable broker pin 4.4.0, unique owned container, loopback ports, synthetic memory credentials và cleanup; không .env hoặc broker demo. Full root và DB runner giữ coverage cho messaging source mới bằng discovery/unit inclusion, không exclusions/threshold changes. Actual TDD RED→GREEN và mutation proof được ghi tại [evidence table](PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01). Không dùng injected handler proof thay domain transaction/dedupe/relay/startup integration.
