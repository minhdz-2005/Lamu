# ADR 0010: Payment Reliability & Data Decisions (`DEC-12` – `DEC-21`)

- **Trạng thái:** Chấp nhận (ACCEPTED)
- **Ngày:** 2026-11-30 (Asia/Saigon)
- **Người phê duyệt:** Người dùng trong cuộc hội thoại Payment của repository Lamu. Không suy diễn đã có chữ ký của các service owners hoặc reviewer khác.
- **Bằng chứng phê duyệt:** “Tôi phê duyệt DEC-12 đến DEC-21 theo khuyến nghị, chọn A cho DEC-15 và các lựa chọn cụ thể đã nêu ở DEC-16/17. Hãy cập nhật tài liệu và ADR, chuyển sang ACCEPTED. Chưa triển khai code.”
- **Bối cảnh:** [ADR-0009](0009-payment-service-decisions.md) chấp nhận DEC-01..11 nhưng chưa chốt timing, transaction serialization, relay ownership, refund retry và column/metadata details. Phân tích Excel/Word với HEAD033ec12 phát hiện các khoảng trống này. ADR này bổ sung và cụ thể hóa baseline; không viết lại hoặc vô hiệu ADR-0009.
- **Phạm vi:** Accepted design cho implementation tương lai; chỉ cập nhật tài liệu/ADR. Không code, canonical HTTP/event artifact, Prisma schema, migration, package, Compose, database hoặc broker mutation. Runtime verification NOT RUN.

## Quyết định

### DEC-12 — Processing-time scheduling

Lần đầu tạo payment từ ReservationCreated hợp lệ, lấy processing time tại lần tạo đầu tiên làm mốc và lưu settlement_due_at = processing_time + PAYMENT_MOCK_DELAY_SECONDS trong cùng transaction. Duplicate/redelivery/restart không reset due. Mặc định delay5s, nhỏ hơn reservation TTL theo baseline. Event đã đợi trong broker không tự coi là đã đợi xong mock delay. Khi settle vẫn kiểm expiry bằng DEC-21.

Không chọn occurred_at + delay vì broker backlog làm thay đổi nhịp đã quy định. Không dùng timer RAM làm nguồn sự thật. Kiểm chứng delayed delivery trước create, duplicate và restart trước/sau due.

### DEC-13 — Event-scoped transaction serialization

Dùng PostgreSQL transaction advisory lock theo cùng namespace/key mapping từ business event UUID cho create/cancel/settle. Transaction READ COMMITTED, pinned connection; acquire lock bằng statement riêng, statement sau mới đọc tombstone. Lock order thống nhất event → payment; khi nhiều payment dùng thứ tự UUID ổn định. Poller đọc candidates trước rồi event lock, payment FOR UPDATE SKIP LOCKED và recheck, không đảo thứ tự. Manual refund chỉ payment lock sau Identity HTTP. Không HTTP/RabbitMQ/SMTP khi giữ row locks.

Không chọn chỉ check tombstone vì absent-row race; guard row là alternative không chọn cho MVP vì thêm storage/lifecycle. Key derivation, lock wait và timeout cần được review/kiểm chứng trước nghiệm thu, không tự coi protocol đã chạy đúng.

Cùng reservation nhưng khác message ID phải đối chiếu immutable event_id, organization_id, user_id, amount, currency, expires_at. Benign duplicate không tạo payment/reset due. Payload mâu thuẫn không overwrite hoặc tạo payment thay thế; quarantine/manual review qua DLQ hiện hữu theo retry/NACK policy. Không tự replay; giữ message ID. Có negative test khác amount/org và hai-session barrier cho create/cancel.

### DEC-14 — Single-active relay cho MVP

Chỉ một Outbox relay active; dừng worker cũ trước khi chạy worker mới, không rolling overlap. Chấp nhận khoảng dừng khi deploy. Multi-relay/lease/fencing deferred cần decision riêng. Replica1 không tự chứng minh không overlap.

Relay đọc immutable snapshot rồi kết thúc DB transaction trước publish/confirm; mark published bằng TX ngắn sau confirm và routing result phù hợp. Stable event ID và consumer dedupe vẫn bắt buộc. BIGSERIAL không đảm bảo global commit order; không hứa exactly-once. Kiểm crash sau confirm trước mark và startup/restart/rollout policy.

### DEC-15 — Phương án A: giữ contract, đối soát trước retry refund

Giữ HTTP refund contract hiện hành, không thêm Idempotency-Key/operation-key header, unique refund-intent key hoặc API mới. Partial refund commit nhưng mất response có thể bị refund lần nữa nếu caller retry; row lock chỉ bảo vệ tổng refund không vượt amount.

Không tự retry request hoặc transaction khi commit outcome không rõ. Ops phải xác minh kết quả bằng dữ liệu/audit có thẩm quyền trước retry; nếu chưa xác minh được thì dừng thao tác và xử lý đối soát, không đoán từ tổng tiền. Runbook và test phải thể hiện limitation này. Phương án B operation key + payload binding không được chọn; muốn mở rộng phải approval riêng. Identity authorization fail closed và money invariant giữ nguyên.

### DEC-16 — Các lựa chọn schema cụ thể

| Hạng mục                   | Lựa chọn đã chấp nhận                                                                     | Lý do / invariant                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| payments.idempotency_key   | Giữ cột explicit UUID NOT NULL UNIQUE, bằng reservation_id; vẫn giữ reservation_id UNIQUE | Khớp baseline; dù redundant phải enforce equality bằng schema assertion/constraint và application validation       |
| refunds.provider_reference | Giữ nullable; không lưu credentials                                                       | Không bỏ field input ngầm; mock không buộc có reference                                                            |
| refunds.reason             | HTTP optional; server gán default khi thiếu, phân biệt ops/automatic và bảo đảm length    | Không đổi caller contract thành required. Cancellation full reason giữ tombstone; short failure reason theo DEC-19 |
| correlation_id             | TEXT nullable theo accepted DEC-01                                                        | Không tự thu hẹp thành VARCHAR128                                                                                  |
| updated_at                 | Set lúc create và cập nhật mỗi mutation                                                   | DEFAULT không tự cập nhật các lần UPDATE                                                                           |

Chỉ những lựa chọn trên đã được duyệt trong DEC-16. Các local DDL details khác (metadata thừa, index/default/length chưa được xác nhận) phải được ghi rõ implementation detail cần review, không suy toàn bộ column ledger đã ACCEPTED. Không cross-service FK hoặc thêm bảng tài chính không cần thiết. Migration verification trên isolated empty/upgrade DB vẫn chưa chạy; không tạo migration trong đợt này.

### DEC-17 — Durable origin và immutable envelope

- Bổ sung vào accepted schema design `payments.origin_message_id UUID NOT NULL`: envelope.event_id của ReservationCreated tạo payment lần đầu, immutable; không FK sang service khác. Không thay bằng payload.event_id và không overwrite khi benign duplicate có message ID khác.
- Outbox payload JSONB chứa **toàn bộ immutable envelope** (event_id,event_type,version,occurred_at,aggregate_type,aggregate_id,producer,payload). Các cột metadata hiện hữu phục vụ tra cứu/transport, phải nhất quán envelope. Retry không regenerate ID/time/payload.
- Với scheduled settlement, origin_message_id cho phép causation trỏ ReservationCreated sau restart. Action phát sinh từ EventCancelled dùng input cancellation message ID; không gán causation giả cho HTTP command không có incoming event.
- AMQP messageId = envelope.event_id; correlationId từ correlation context đã lưu nếu có; causation_id đặt trong custom headers khi có trigger event ID. AMQP timestamp là số theo transport; JSON occurred_at RFC3339 UTC, đóng băng lúc tạo outbox event. Không đưa RFC3339 string vào numeric property.
- Không thêm origin/correlation/causation field vào strict JSON event schema; origin là persistence metadata, causation/correlation là transport mapping. Giữ năm canonical event schemas và HTTP artifact nguyên trạng.

Không chọn scheduled-trigger semantics bỏ origin vì khó truy vết qua restart. Bổ sung origin column chỉ là thiết kế được chấp nhận, chưa có Prisma/SQL. PAY-24 REST create vẫn STRETCH; nếu sau này mở cần quyết định origin semantics riêng, không làm nullable tùy tiện trong MUST.

### DEC-18 — Attempts và ambiguous transaction outcome

Một initial attempt + ba retries sau1s,5s,25s: tổng4attempts. Mỗi attempt thất bại phải kết thúc/rollback transaction trước khi chờ; exhaustion NACK requeue=false tới đúng luma.dead DLQ. Không requeue=true hoặc auto replay.

DB retry chỉ khi biết chắc transaction aborted (ví dụ serialization/deadlock theo policy); timeout/disconnect không chứng minh rollback. Unknown refund commit outcome xử lý DEC-15. Consumer retry khác publisher retry; Outbox giữ stable ID và chưa published khi chưa handoff đúng. Test timeline/attemptcount/rollback/commit-boundary loss chưa chạy.

### DEC-19 — Cancellation reason và bounded all-in-one transaction

Payment failure_reason dùng short stable `EVENT_CANCELLED`, giữ full cancelled_reason tối đa300ký tự tại tombstone. Không prefix vào300ký tự gây overflow.

MVP xử lý cancellation của event trong một transaction cho dataset đã đo; domain/outbox/dedupe cùng commit rồi ACK. Trước release phải đo volume/lock duration và chốt ngưỡng vận hành có evidence; không tự bịa max payments/time budget khi chưa đo. Nếu không đạt performance gate thì chưa nghiệm thu, phải thiết kế durable batching/progress/recovery bằng decision riêng. Không ACK sớm hoặc chỉ giữ cursor RAM. Không tuyên bố hỗ trợ event có số payment không giới hạn.

### DEC-20 — Ops compensation cho delayed success delivery

Settle trước expiry không đảm bảo broker giao trước expiry. Registration phải recheck HELD/expiry và không xuất vé sai; Payment vẫn có thể SUCCEEDED nhưng chưa refund. Giữ ops compensation MUST: phát hiện/đối soát reservation/ticket/payment, refund qua internal authorized endpoint, lưu evidence và xử lý unknown outcome theo DEC-15.

Không tự thêm consumer/queue ReservationReleased. Automatic compensation PAY-22 vẫn STRETCH. Fault test: settle trước hạn → broker outage → reservation expiry/release → broker recovery → Registration không xuất vé → ops refund với evidence. Runbook không xem no-ticket là proof đã refund.

### DEC-21 — DB actual decision clock sau lock

Sau khi lấy đủ locks cần thiết, đọc DB clock_timestamp() **một lần** làm decision_time; dùng giá trị này cho quyết định expiry. Không dùng transaction-start now()/CURRENT_TIMESTAMP khi lock wait có thể đi qua hạn. Unit test có clock seam nhưng production design dùng DB actual clock.

Giữ strict decision_time > expires_at; equality không là late branch. Registration vẫn kiểm confirm riêng. Không thêm EXPIRED/REFUNDED payment status. Test transaction bắt đầu trước hạn nhưng giành lock sau hạn và ba boundary trước/đúng/sau expiry.

## Hệ quả, trách nhiệm và verification

Payment owner chịu trách nhiệm triển khai protocol/schema design sau khi có lệnh implementation riêng; DB/API/messaging/DevOps reviewers kiểm các seams tương ứng, Registration phối hợp saga evidence. Chưa có evidence các bên đã review, chưa phân công cá nhân cụ thể. Approval owner ở ADR này là người dùng; không ghi thay chữ ký người khác.

Tradeoffs được chấp nhận: relay có khoảng dừng rollout; partial refund không intent-idempotent; compensation một số race còn thủ công; cancellation volume cần đo trước nghiệm thu. Đây không phải lỗi được phép bỏ qua khi release. Giữ quality>=80%, real DB/broker/process tests và source traceability.

Related PBIs: PAY-03..21 tùy decision; không đổi originalPAY01..25,105MUST/34STRETCH. [Decision register](../../services/payment-service/docs/PAYMENT_DECISION_REGISTER.md), [technical spec](../../services/payment-service/docs/PAYMENT_TECHNICAL_SPECIFICATION.md), [test plan](../../services/payment-service/docs/PAYMENT_TEST_PLAN.md), [implementation plan](../../services/payment-service/docs/PAYMENT_IMPLEMENTATION_PLAN.md).

Chấp thuận thiết kế không phải implementation/verification/deployment completion. Mọi runtime assertions của DEC12..21 hiện NOT RUN. Chưa code/migrate/install/start services/commit/push. Các test additions/harness/alternative không được chọn vẫn giữ trạng thái riêng, không blanket chuyển mọi PROPOSED thành ACCEPTED.

## Execution notes PAY-03 — 2026-12-01

Phần append này ghi implementation theo lệnh riêng của người dùng; không đổi Status ACCEPTED, DEC IDs hoặc lựa chọn đã được phê duyệt ở trên. Các câu NOT RUN/chưa code ở snapshot gốc mô tả thời điểm ADR được chấp thuận; không phải trạng thái working copy ngày 2026-12-01. PAY-03 hiện IMPLEMENTING, final verification PENDING; chưa PAY-04 hoặc nghiệp vụ.

Owned Prisma 7.10.1 schema có Payment, Refund, ProcessedMessage, OutboxEvent, CancelledEvent; migrations 202612010001_payment_core và 202612010002_payment_constraints tạo/harden năm tables. DEC-16/17 được map vào origin_message_id UUID NOT NULL và immutable UPDATE trigger, full Outbox snapshot immutable trừ published_at, correlation TEXT và nullable provider references. Check amount positive/upper NUMERIC(12,2), VND/status/idempotency equality, chỉ local refunds.payment_id FK RESTRICT; updated_at có raw SQL clock_timestamp() trigger và ORM @updatedAt. Không coi schema enforcement là hoàn thành messaging/restart/consumer hoặc cross-row refund SUM.

DDL local details đã review cho PAY-03, không phải decision mới: UUID defaults tại DB, currency default VND, giữ refund currency/actor UUID và cancelled_events organization_id/created_at; provider references 128, failure_reason 300, event_type 64, aggregate_type 32; bỏ optional provider/consumer_name/routing_key. Prisma pin 7.10.1 dùng partialIndexes preview để đại diện partial due/unpublished indexes; due raw predicate dùng PostgreSQL-normalized casts để actual migrate diff khớp. [Prisma ORM v7 indexes](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/indexes#configuring-partial-indexes-with-where) xác nhận preview flag/raw predicate và normalized expression; không bỏ drift gate.

Verification đang chạy trên PostgreSQL disposable; RED thiếu module/migration đã quan sát. Upgrade fixture là core migration đầu tiên có đủ final columns, baseline SQL + migrate resolve --applied rồi CLI hardening; không tuyên bố backfill legacy origin. Persistence money bounds/rollback/index checks không thay wire validation, terminal transitions hoặc consumer transaction protocol. [Evidence hiện hành](../../services/payment-service/docs/PAYMENT_TEST_PLAN.md#evidence-pay-03--2026-12-01) ghi final result sau khi có; không nâng NOT RUN nghiệp vụ thành PASS. Không commit/push.

### PAY-03 verification progress — 2026-12-01

Focused run 62 tests PASS đã kiểm custom CHECKs, real CLI hardening failure rollback và preserved populated state. First full root run fail ở owned-test-database cleanup 57P01 sau functional assertions, không đổi accepted DDL choices. Helper đang rerun sau sửa chờ actual backend disconnect rồi normal DROP, chỉ database đã tạo thành công; final verification vẫn PENDING. Readiness integration sau build PASS nhưng intentional empty DB không chứng minh schema deployment. Payment hiện sở hữu Prisma 7.10.1 cùng effect 3.20.0 baseline chain; audit 4 HIGH chưa resolved, review không tìm thấy advisory path mới reachable, không tuyên bố Prisma-free hoặc vulnerability-free. Decision Status/IDs giữ nguyên.

### PAY-03 focused schema result và full regression pending — 2026-12-01

Focused schema/migration suite sau cleanup fix PASS 6 suites/62 tests; compiled CommonJS factory thực thi payment.count và SELECT1 trên owned migrated PostgreSQL cũng PASS. Source DDL/accepted choices không đổi. Latest full root Payment DB/upgrade/cleanup assertions PASS, nhưng một browser recovery-flow case ngoài Payment FAIL và đang diagnosis; chưa ghi toàn bộ quality gates PASS hoặc hoàn tất Stage 1. Không bỏ test, không PAY-04/commit/push. Kết quả và ranh giới được ghi trong TestPlan hiện hành.

### PAY-03 failed hardening operational boundary — 2026-12-01

DB-only rerun với tightened assertions PASS 2 suites/16 tests: failure history finished_at NULL, data snapshots unchanged, CHECK installation rollback. PostgreSQL schema rollback không tự resolve Prisma failed-migration history; deploy retry cần reviewed repair/resolve workflow, không automatic financial repair/reset/backfill hoặc history mutation. Đây là execution/operational note, không thay accepted decisions. Browser recovery failure chưa reproduce trong targeted/full-browser reruns; full-root overall verification tiếp tục PENDING, không ghi product root cause hoặc fix chưa được chứng minh.

### PAY-03 final execution result — 2026-12-01

Các execution progress notes phía trên là snapshots trước final run; mọi FAIL/PENDING được giữ làm lịch sử, không thay DEC IDs/Status ACCEPTED. PAY-03 owned schema/migrations hiện IMPLEMENTED / VERIFIED; Stage 1 technical foundation PAY-02 + PAY-03 đạt required exit gates, không release business flows. Final full root PASS 38 suites / 242 tests, 0 fail (1 existing provider suite / 3 optional provider tests skipped),314.632s; Payment focused 62 và strict DB-only 16 tests PASS, Prisma validate/schema diff, compiled CommonJS factory smoke, real readiness, contracts/typecheck/format và frontend gates PASS.

Failed migration history/financial repair operational boundary vẫn giữ: không automatic reset/backfill/repair hoặc mutate history; PostgreSQL rollback không tự resolve Prisma failed history. Browser recovery timeout không tái hiện trong final full run; không root-cause/fix claim, temporary diagnostics đã restore. Audit4 HIGH effect/Prisma inherited vẫn FAIL, versions không đổi; không vulnerability-free claim. PAY-04 Stage 2 NOT STARTED, không business consumer/refund/settlement/repository protocol từ schema-only verification. No commit/push, HEAD 41e6d26. [Final evidence](../../services/payment-service/docs/PAYMENT_TEST_PLAN.md#nghiệm-thu-cuối-pay-03-và-stage-1-technical-foundation--2026-12-01).

### Pre-commit dependency security checkpoint — 2026-12-01

User sau đó đã cho phép commit/push PAY-03; các câu “no commit/push” trước đây là snapshots khi chưa có lệnh này, không còn là permission blocker. Accepted DEC IDs/status không đổi. Fresh registry audit trước commit báo 9 findings (3 HIGH/6 CRITICAL) gồm inherited cross-spawn 7.0.6 Windows command injection; parent security review rồi cập nhật semver-compatible resolution riêng 7.1.2, không thay Prisma/argon2 hoặc suppress/override. Benign Windows forwarder probe actual RED 7.0.6 → GREEN 7.1.2, argument preserved và no injection observed sau patch, temporary fixtures cleanup.

Current root audit sau patch còn 3 HIGH/ 0 CRITICAL effect 3.20.0/Prisma 7.10.1 inherited chain; không vulnerability-free claim hoặc force downgrade. Earlier audit 4 HIGH và PAY-03 PASS gates là history trước dependency patch; full pre-push tests/build re-verification PENDING, chưa ghi push success. [Official advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [upstream 7.1.2 release](https://github.com/moxystudio/node-cross-spawn/releases/tag/v7.1.2), [current security evidence](../../services/payment-service/docs/PAYMENT_TEST_PLAN.md#pre-commit-security-review-và-lockfile-patch--2026-12-01).

Pre-push checkpoint ở trên là snapshot trước commit/push, không mở lại trạng thái scoped PAY-03 VERIFIED hoặc đổi accepted decisions. Actual repository hook chạy sau final commit và chặn remote update nếu full tests/build chưa PASS; final hook/push outcome được báo trong chat. Không xem snapshot chưa chạy hook là proof đã push, cũng không cần doc-only follow-up push để cập nhật operational outcome.

## Execution notes PAY-04 technical messaging foundation — 2026-12-01

**Scoped technical foundation VERIFIED**, không đổi ACCEPTED DEC IDs/status. Có canonical five-schema/aggregate/route validation, transport correlation/causation/message identity/numeric timestamp mapping, durable catalog topology và dedicated-channel prefetch=1/manual-ACK consumer. Correlation AMQP shortstr <=255 UTF-8 bytes, DB TEXT giữ nguyên; valid values preserved/no truncate, oversize và present inbound null causation reject. Pure publication properties giữ mandatory policy, chưa relay/confirm publisher.

DEC-18 có bốn technical attempts với 1s/5s/25s rồi NACK requeue=false; ACK transport error không rerun successful handler trong cùng delivery. TDD wire-limit RED→GREEN và isolated requeue-flag mutation bị existing assertion bắt; không production mutation. Focused messaging 67 tests (8 real broker), DB 121 và full root 309 PASS; coverage>=80%, required gates/review/compiled-CJS smoke và cleanup confirmed. [Single evidence table và limits](../../services/payment-service/docs/PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01).

Chưa runtime startup/domain handlers/transactional dedupe hoặc Outbox relay; DEC-14 relay ownership, durable origin restart protocol và business commit-before-ACK chưa được nghiệm thu từ adapters. Stage 2 chưa hoàn tất, không PAY-05/commit/push; HEAD b2add83. Audit 22 findings (3 HIGH inherited effect/Prisma, 18 MODERATE, 1 LOW, 0 CRITICAL) báo riêng, không vulnerability-free claim.

### PAY-04 commit/push checkpoint — 2026-12-02

Người dùng đã cho phép commit/push riêng PAY-04; no commit/push và HEAD b2add83 trong execution notes ngày 2026-12-01 là lịch sử. Base hiện hành trước commit PAY-04 là cb01f2b, đã merge main@19d8530 (PR #12). EventCancelled canonical schema/fixture dùng producer `event-service`; Payment catalog/type đã đồng bộ trong phạm vi compatibility merge, aggregate_type vẫn `event`, strict validation giữ nguyên. Đây là implementation alignment, không đổi ACCEPTED DEC IDs/status.

Re-verification bản merge: root 48 suites/343 tests PASS, 3 provider tests skip sẵn có; coverage 88.66/84.45/85.07/89.74 >=80%; typecheck 5 workspaces, frontend 49 tests và real build 11/11 pages, contracts/format PASS. Audit 25 findings (4 HIGH inherited effect/Prisma gồm client propagation, 19 MODERATE, 2 LOW, 0 CRITICAL) báo riêng. Fresh focused gate PASS 4 suites/67 tests (62.956s), messaging coverage 95.36/93.10/96.29/97.14. Pre-commit review phát hiện Event publisher gửi empty causation_id thay vì omit khi absent; compatibility fix đã bỏ header khi không có causal event. Actual publisher/Payment decoder regression RED với INVALID_METADATA trước fix, sau fix GREEN 4 suites/61 tests; test types/Prettier/diff checks PASS. docs/api/messaging.md cũng đồng bộ AMQP timestamp numeric Unix seconds theo DEC-17. Giữ strict UUID boundary theo DEC-17; không nới consumer hoặc triển khai PAY-05. Snapshot trước push: final pre-push hook/push outcome PENDING, không ghi success hoặc commit IDs khi chưa có evidence. Actual hook/remote outcome được báo trong chat; không cần doc-only follow-up push chỉ để cập nhật operational outcome. [Current checkpoint](../../services/payment-service/docs/PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02). Chưa PAY-05, runtime startup/domain handlers/dedupe hoặc relay.

## Execution notes PAY-05 — 2026-12-10

**PAY-05 scoped implementation VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10**; không đổi ID/trạng thái ACCEPTED của DEC-12..21. DEC-13: event-scoped `pg_advisory_xact_lock` (SHA-256 `lamu.payment.event.v1:` + UUID lowercase, 8 byte đầu signed BE) là statement riêng trước mọi read/write; payload immutable mâu thuẫn không overwrite và đi DLQ theo DEC-18 (4 attempts, `requeue=false`). DEC-16/17: decision clock là `clock_timestamp()` sau lock, expiry so sánh ở `timestamptz(6)`. Marker `processed_messages` và payment trong cùng transaction READ COMMITTED; handler resolve sau commit mới ACK. Tombstone có sẵn → FAILED `EVENT_CANCELLED`, không Outbox event; tests cancellation chỉ là SQL fixture, chưa phải PAY-15.

Evidence 2026-12-10: `test:payment:checkout` 14 suites/183 tests PASS (Payment coverage 92.62/92.92/93.02/92.80), `test:m1` 54 suites/406 tests PASS (3 provider tests skip sẵn có, coverage 88.51/84.85/85.20/89.43), typecheck/contracts/format PASS. Audit 22 findings (3 HIGH kế thừa chuỗi Prisma/effect). Chi tiết: [PAYMENT_TEST_PLAN.md](../../services/payment-service/docs/PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Review lượt 2: sửa rò advisory lock do chỉ có client `query_timeout` (thêm server `statement_timeout` 2.5s < 3s, RED→GREEN trên PG thật) và thông điệp kết thúc worker; số liệu hiện hành `test:payment:checkout` 15 suites/189 tests (95.42/94.00/93.25/95.81), `test:m1` 55 suites/412 tests (88.94/84.93/85.30/89.94). Rủi ro còn lại: event lock bị giữ >2.5s ở cả bốn attempts đưa message hợp lệ vào DLQ (PAY-15/18).
