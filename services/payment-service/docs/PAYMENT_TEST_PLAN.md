# Kế hoạch kiểm thử Payment Service

## Phạm vi triển khai Stage 2 PAY-04 — 2026-12-02

**Checkpoint PAY-05 — 2026-12-10: IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** ReservationCreated hợp lệ tạo đúng một payment PENDING (hoặc FAILED `EVENT_CANCELLED` khi tombstone đã tồn tại) trong một transaction READ COMMITTED: event advisory lock → marker `processed_messages` → so sánh immutable payload → insert; consumer chỉ ACK sau commit. Worker opt-in chỉ subscribe `payment.checkout`. [Evidence PAY-05](PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Chưa đóng Stage 2: chưa PAY-06/10/15/17 đầy đủ, settlement, refund, Outbox relay hoặc handler `EventCancelled`; các cancellation race tests chỉ là SQL fixture. Banner PAY-04 ngay dưới là snapshot lịch sử.

PAY-04 **technical messaging foundation IMPLEMENTED / VERIFIED**; chưa runtime startup/domain handlers/transactional dedupe/Outbox relay và chưa triển khai PAY-05. Người dùng đã cho phép chia nhỏ commit và push riêng PAY-04. Base trước các commit này là cb01f2b, đã merge main@19d8530 (PR #12). [Checkpoint hiện hành](PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02) ghi re-verification và giới hạn; snapshot trước push: final pre-push hook/push outcome PENDING; actual hook và remote outcome được báo trong chat. Các câu no commit/push, HEAD b2add83 và evidence ngày 2026-12-01 bên dưới là snapshot lịch sử, không còn là permission blocker. IDs và các quyết định ACCEPTED giữ nguyên.

Snapshot giai đoạn phân tích/phê duyệt trước implementation (lịch sử): Cập nhật: 2026-11-30. Chỉ cập nhật tài liệu, chưa triển khai code. Giữ ID theo Excel/Word. ADR-0009 DEC-01..11 ACCEPTED; DEC-12..21 đã ACCEPTED theo ADR-0010. Approval quyết định đã được ghi nhận; PAY-02 đã được cho phép riêng; chưa mở phạm vi nghiệp vụ.

## Phê duyệt DEC-12 đến DEC-21 — 2026-11-30

Người dùng đã phê duyệt trực tiếp trong chat: “Tôi phê duyệt DEC-12 đến DEC-21 theo khuyến nghị, chọn A cho DEC-15 và các lựa chọn cụ thể đã nêu ở DEC-16/17.” Nguồn quyết định hiện hành: [ADR-0010 — Payment reliability và data decisions](../../../docs/adr/0010-payment-reliability-and-data-decisions.md). Owner quyết định: người dùng/phụ trách Payment; approval evidence là chỉ thị trên, không suy thành review của các service owner chưa thực hiện. DEC-12..DEC-21 là **ACCEPTED**. Các lần mô tả PROPOSED trước đó là lịch sử đề xuất.

Chấp thuận thiết kế trước đây không cấp quyền implementation; chỉ thị sau đó cho phép riêng PAY-02. Schema/migration, canonical API/event artifacts và nghiệp vụ vẫn chưa được yêu cầu triển khai. Business runtime Payment vẫn SPECIFICATION ONLY; tests/migration/concurrency/recovery/E2E chưa chạy vẫn NOT RUN. Test cases 33..48, file/harness chưa có và STRETCH vẫn giữ nhãn kế hoạch/PROPOSED khi phù hợp. Gates cần bằng chứng thực thi vẫn bắt buộc.

## 1. Evidence và data

Excel Tests A2:F33 dùng TC-PAY-01..32; Word §7 dùng TC-01..32. Giữ aliases; tests 33..48 PROPOSED, không sửa input. Tất cả 48 runtime cases: NOT RUN, chưa có acceptance evidence.

Baseline phiên phân tích 2026-11-30: contracts:check PASS và focused payment-runtime-contracts.spec.ts PASS1suite/4tests; helpers/static artifacts only; không coverage/runtime. Focused Jest là kết quả lịch sử, không rerun đợt docs. Parent chạy lại npm run contracts:check trong đợt cập nhật docs: PASS.

Data D: UUID hợp lệ độc lập cho orgA/orgB,eventE/eventF,reservationR,paymentP,OWNER/ADMIN/ATTENDEE; payment 100.00 VND, partial 30.00, remaining 70.00; clock T0, expiry T0+120s, delay 5s. PostgreSQL/RabbitMQ test biệt lập, không production/demo. Hai-session barriers; deterministic clock thay sleep mơ hồ.

Levels: U unit/fakes; C contract; D real PostgreSQL; M real RabbitMQ; H Payment HTTP; E real services E2E. Mock adapter không thay DB/broker/Identity thật. Process-kill phải dùng process thật. Evidence cần command,exit code,commit/schema/package/broker versions,sanitized logs,message IDs,row counts và assertions; không secret/signature/token.

## 2. Catalog nguồn

Mỗi row kế thừa data D, status NOT RUN,evidence chưa có. BR/AC ở Traceability. Assert state/rows/event identity và absence of forbidden effects.

| Excel / Word ID   | Level | Preconditions                                                             | Steps                                                                                                                           | Expected                                                                                   | PAY   |
| ----------------- | ----- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----- |
| TC-PAY-01 / TC-01 | D/M   | Empty DB; paid payload                                                    | Deliver ReservationCreated                                                                                                      | Một payment PENDING                                                                        | 05    |
| TC-PAY-02 / TC-02 | D/M   | Message đã commit                                                         | Redeliver same ID                                                                                                               | Không tạo payment mới                                                                      | 05,17 |
| TC-PAY-03 / TC-03 | D/M   | Hai message IDs cùng reservation; thêm variant amount/org/event khác nhau | Deliver concurrently; payload lệch phải giữ dữ liệu gốc, không overwrite; quarantine/manual review qua DLQ theo DEC-13 ACCEPTED | Chỉ một payment                                                                            | 05    |
| TC-PAY-04 / TC-04 | D     | PENDING due còn hạn                                                       | Advance clock/run worker                                                                                                        | SUCCEEDED; PaymentSucceeded                                                                | 07,08 |
| TC-PAY-05 / TC-05 | H/D   | PENDING; valid HMAC                                                       | POST simulate FAILURE                                                                                                           | FAILED; PaymentFailed                                                                      | 09,11 |
| TC-PAY-06 / TC-06 | H/D   | Terminal payment                                                          | POST simulate again                                                                                                             | Lần sau 409                                                                                | 11    |
| TC-PAY-07 / TC-07 | H/D   | PENDING; bad signature                                                    | POST tampered HMAC                                                                                                              | 401, không mutation                                                                        | 11    |
| TC-PAY-08 / TC-08 | D     | Hai contenders; barrier                                                   | Run worker and API                                                                                                              | Một kết quả cuối                                                                           | 06,11 |
| TC-PAY-09 / TC-09 | D     | Decision clock > expiry                                                   | Settle SUCCESS                                                                                                                  | Refund 100%, không PaymentSucceeded                                                        | 14    |
| TC-PAY-10 / TC-10 | D/M   | SUCCEEDED100 eventE                                                       | Consume EventCancelled                                                                                                          | Tổng refund 100%                                                                           | 15    |
| TC-PAY-11 / TC-11 | D/M   | PENDING eventE                                                            | Consume EventCancelled                                                                                                          | FAILED; không PaymentFailed                                                                | 15    |
| TC-PAY-12 / TC-12 | D/M   | Cancel đã commit                                                          | Replay cancel                                                                                                                   | Không refund trùng                                                                         | 15,17 |
| TC-PAY-13 / TC-13 | D     | SUCCEEDED100                                                              | Refund30.00                                                                                                                     | Số tiền chính xác                                                                          | 13    |
| TC-PAY-14 / TC-14 | H/D   | Remaining70/request71                                                     | Refund71.00                                                                                                                     | 409                                                                                        | 13,16 |
| TC-PAY-15 / TC-15 | H/D   | PENDING/FAILED                                                            | POST refund                                                                                                                     | 409                                                                                        | 16    |
| TC-PAY-16 / TC-16 | D     | Requests70+70/payment100                                                  | Run two DB sessions                                                                                                             | Không vượt tiền thu                                                                        | 13    |
| TC-PAY-17 / TC-17 | H/D   | ADMINorgB/eventA                                                          | Refund actorB                                                                                                                   | 403 FORBIDDEN, không mutation                                                              | 16    |
| TC-PAY-18 / TC-18 | H/D   | Identity down/timeout                                                     | Refund during fault                                                                                                             | 502 UPSTREAM_UNAVAILABLE, không mutation                                                   | 16    |
| TC-PAY-19 / TC-19 | D/M   | Broker down/domain commit                                                 | Settle with broker down                                                                                                         | Outbox còn dữ liệu                                                                         | 10    |
| TC-PAY-20 / TC-20 | D/M   | Unpublished outbox                                                        | Restore broker/run relay                                                                                                        | Publish lại cùng event_id                                                                  | 10    |
| TC-PAY-21 / TC-21 | D/M   | Persistent handler failure                                                | Deliver until retry exhaustion                                                                                                  | DLQ                                                                                        | 17    |
| TC-PAY-22 / TC-22 | D/M   | Processed message ID                                                      | Manual DLQ replay same ID                                                                                                       | Không nhân đôi                                                                             | 17    |
| TC-PAY-23 / TC-23 | D/M   | Durable PENDING/due                                                       | Kill/restart before and after due                                                                                               | Phục hồi an toàn                                                                           | 07    |
| TC-PAY-24 / TC-24 | E     | Real paid reservation                                                     | Checkout Gateway                                                                                                                | Registration confirm và xuất vé                                                            | 20    |
| TC-PAY-25 / TC-25 | E     | Real paid reservation                                                     | Force approved failure                                                                                                          | Registration giải phóng chỗ                                                                | 20    |
| TC-PAY-26 / TC-26 | E     | Free amount 0.00                                                          | Create free booking                                                                                                             | Không tạo payment                                                                          | 20    |
| TC-PAY-27 / TC-27 | E     | Cancel/settle barrier                                                     | Exercise both winning orders                                                                                                    | Không over-refund; Registration chặn confirm sai                                           | 15,20 |
| TC-PAY-28 / TC-28 | E     | Public Gateway                                                            | Request internal Payment path                                                                                                   | Không truy cập được                                                                        | 18,20 |
| TC-PAY-29 / TC-29 | H/D   | UUID hợp lệ chưa có record                                                | GET both lookups                                                                                                                | 404                                                                                        | 12    |
| TC-PAY-30 / TC-30 | E     | Early release/emitted success                                             | Release early after success                                                                                                     | Không xuất vé sai; ops refund                                                              | 16,20 |
| TC-PAY-31 / TC-31 | D/M   | Cancel before create                                                      | Deliver cancel then reservation                                                                                                 | Theo quyết định được duyệt; không thu tiền sai                                             | 01,15 |
| TC-PAY-32 / TC-32 | D     | Decision clock == expiry                                                  | Settle at boundary                                                                                                              | Theo quy tắc biên đã thống nhất; strict >; equality không late; Registration recheck riêng | 01,14 |

## 3. Bổ sung PROPOSED

Mỗi record kế thừa data D, status NOT RUN,evidence chưa có. Case phụ thuộc DEC-12..21 phải theo ADR-0010 ACCEPTED; vẫn cần runtime verification.

| ID        | Level       | Preconditions/data                                                                                           | Steps → Expected                                                                          | PAY         |
| --------- | ----------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------- |
| TC-PAY-33 | U/D         | 0.01,max9999999999.99,overflow,negative,exponent,scale                                                       | Parse/format/persist → exact hoặc reject trước DB; không dùng floating-point              | 03,06,13    |
| TC-PAY-34 | U/H         | HMAC known vectors,±300s,duplicate/malformed headers                                                         | Tamper secret/id/outcome/time →401/no mutation; exact boundary đúng DEC05                 | 11          |
| TC-PAY-35 | D           | Hai sessions; chưa payment/tombstone                                                                         | Create/cancel barrier → không lọt PENDING; lock statement/snapshot sau wait               | 05,15       |
| TC-PAY-36 | D           | TX bắt đầu trước expiry, chờ lock qua hạn                                                                    | Clock sau lock → late branch; không transaction now                                       | 14          |
| TC-PAY-37 | D/M/E       | Settle trước expiry, broker down                                                                             | Expire reservation,restore broker → no wrong ticket; ops compensation; no auto queue      | 10,16,20    |
| TC-PAY-38 | D/M/process | Consumer commit                                                                                              | Kill trước ACK,restart → dedupe/no duplicate effect                                       | 17,19       |
| TC-PAY-39 | D/M/process | Broker confirm                                                                                               | Kill trước published mark → same ID republish/consumer dedupe                             | 10,19       |
| TC-PAY-40 | H/D         | Partial refund commit,response lost                                                                          | Ambiguous response → không claim intent idempotency; reconcile trước retry                | 13,16       |
| TC-PAY-41 | C/D/M       | Unknown field/version,bad UUID/time,mismatched IDs/routing; duplicate reservation với immutable payload khác | Deliver → no mutation; schema+semantic reject; correct retry/DLQ                          | 04,17       |
| TC-PAY-42 | M/D         | Mandatory return,nack,timeout,channel close,backpressure                                                     | Relay → không mark published sai; stable ID; RefundCompleted mandatory false              | 10          |
| TC-PAY-43 | D/M         | Valid cancelled_reason300 ký tự                                                                              | Cancel → no VARCHAR overflow; full reason ở tombstone                                     | 15          |
| TC-PAY-44 | D/H         | Partial30/payment100                                                                                         | Omit amount →70; race auto/manual sum<=100; exhausted409                                  | 13,15,16    |
| TC-PAY-45 | D/toolchain | Empty DB/upgrade fixture; Payment test/source                                                                | Migrate/check constraints/indexes/listTests/coverage → actual inclusion; không reset demo | 02,03,19    |
| TC-PAY-46 | M/D/process | Inflight work/pending publish                                                                                | SIGTERM/restart/rollout → bounded shutdown/recovery/no relay overlap ngoài policy         | 10,18       |
| TC-PAY-47 | D/M         | Old occurred_at,delayed delivery                                                                             | Consume → due persist once theo approved clock; duplicate không reset                     | 05,07       |
| TC-PAY-48 | D           | Fail giữa domain/marker/outbox writes                                                                        | Inject failure → rollback all; redelivery safely succeeds                                 | 05,10,13,17 |

## 4. Snapshot suites, commands và gates trước PAY-02 (lịch sử)

Root Jest chỉ discovery root `tests/**/*.spec.ts` và `tests/**/*.spec.cjs`. Service-local tests không tự chạy. collectCoverageFrom, tsconfig.tests include, workspace/build và formatting chưa cover Payment. Foundation phải wire, listTests/report có Payment source. Không hạ 80% branches/functions/lines/statements hoặc xóa/skip tests.

Proposed root files: tests/payment-domain.spec.ts, payment-http.spec.ts, payment-database.spec.ts, payment-messaging.spec.ts, payment-recovery.spec.ts, payment-saga.spec.ts. Chưa tạo.

| Existing command                                                                                                                             | Side effects/use                          | Status                                |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------- |
| npm run contracts:check                                                                                                                      | Read-only artifacts                       | Fresh docs-update PASS; không runtime |
| node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-cache --runTestsByPath tests/payment-runtime-contracts.spec.ts | 4 helper/static tests                     | Historical PASS; no coverage          |
| npm run typecheck                                                                                                                            | Build ghi dist                            | NOT RUN đợt docs                      |
| npm test                                                                                                                                     | Full tests tạo/ghi DB                     | NOT RUN; isolated env required        |
| npm run test:coverage                                                                                                                        | Tests và coverage artifacts               | NOT RUN; Payment chưa source set      |
| npm run format:check                                                                                                                         | Prettier check; chưa cover Payment source | NOT RUN đợt docs                      |
| npm run test:m1 / test:m3 / test:compose / test:security                                                                                     | Docker/DB/migration/seed/reports          | Không phải read-only                  |
| npm --prefix frontend run typecheck; npm --prefix frontend test; npm --prefix frontend run build                                             | Frontend conventions; build ghi.next      | NOT RUN; không thay Payment E2E       |

Chưa có test:payment/test:payment:integration/test:payment:e2e; wrapper mới đều PROPOSED. Không install Testcontainers chỉ vì backlog nêu ví dụ.

Mỗi slice RED→GREEN→refactor. Contract gate: positive/negative/semantic. DB gate: uniqueness/check/localFK/rollback/upgrade/two-connection locks. Broker gate: durable bindings,confirm/return,retry/DLQ/replay/crash. Security gate: actor/HMAC/Identity EVENT/fail closed/sanitized errors. E2E: actual producer/consumer và inventory/ticket/payment invariants. Release: coverage/review/runbook/evidence tái lập.

Known limitations: expiry guard không chặn mọi delayed success delivery; không exactly-once/FIFO từ BIGSERIAL/prefetch=1; partial refund không HTTP intent-idempotent; chỉ retry known-aborted TX, không ambiguous commit. PAY-14 trước success acceptance; PAY-22 vẫn STRETCH.

## Variants nghiệm thu authorization và lookup

- TC-PAY-17 / TC-17 giữ case nguồn ADMIN khác org trả 403, không mutation; bổ sung real Identity variants OWNER/ADMIN đúng org allow200, ATTENDEE cùng org/locked actor deny403 theo policy. Không dùng role matrix local để thay Identity.
- TC-PAY-18 / TC-18 bổ sung actor-header boundary: thiếu, malformed hoặc duplicate X-User-Id trả401, không mutation; Identity timeout/down trả502. Không coi header giả là identity đã xác thực ngoài trusted internal boundary.
- TC-PAY-29 / TC-29 dùng UUID hợp lệ nhưng không có record để assert404. UUID sai cú pháp là case riêng400, không gọi chung missing UUID.
- Discovery hiện hành phải khớp chính xác `tests/**/*.spec.ts` và `tests/**/*.spec.cjs`; test dưới service chưa tự được discover. Tất cả variants trên NOT RUN.

## Assertions bổ sung theo approval DEC-16/17/21

- TC-PAY-45: schema có idempotency_key UNIQUE bằng reservation_id; provider_reference của refunds nullable; correlation_id TEXT; origin_message_id UUID NOT NULL; invalid equality/duplicate key bị reject theo implementation được kiểm chứng. Request reason omitted vẫn hợp lệ, server default theo ops/system; updated_at đổi theo mutation.
- TC-PAY-23/38/39/47: restart và republish giữ origin_message_id, FULL envelope JSONB, event identity/payload/occurred_at; kiểm numeric AMQP timestamp và custom causation header. Không thêm JSON fields trái schema.
- TC-PAY-36: DB clock_timestamp() sau lock là quyết định duy nhất cho expiry, không dùng application clock làm alternative đã chọn.
- TC-PAY-21: đúng 4 attempts tổng cộng rồi NACK requeue=false; retry delay nằm ngoài transaction. TC-PAY-40 giữ current contract không operation key, đối soát trước retry partial refund ambiguous outcome.
- TC-PAY-43: failure_reason EVENT_CANCELLED, giữ full reason300 ở tombstone; volume test là gate chưa đo/chưa đặt threshold số và batching chưa được triển khai.
  Tất cả assertions trên: NOT RUN.

## Lịch sử phê duyệt

- 2026-11-30: Người dùng phê duyệt DEC-12..DEC-21 theo khuyến nghị, chọn A cho DEC-15 và chi tiết DEC-16/17; đồng bộ ADR-0010 và ACCEPTED. Không code/migration/contract change hoặc runtime verification.

## Evidence PAY-02 — 2026-11-30

Snapshot trước yêu cầu chuẩn bị hạ tầng test biệt lập. Kết quả mới được ghi ở phần tái kiểm tra bên dưới; các lỗi/NOT RUN trong bảng này không mô tả trạng thái hiện hành.

Chỉ foundation; 32 business source cases và proposed reliability cases không tự chuyển PASS từ kết quả này.

| Check                             | Evidence                                                                          | Giới hạn                                                                                                                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TDD RED                           | config/bootstrap/readiness imports chưa tồn tại; focused suites FAIL trước source | Sau đó thêm regression RED cho lỗi cleanup broker/DB, sửa GREEN                                                                                                                    |
| npm run test:payment              | PASS 4 suites / 46 tests                                                          | Config, real Nest HTTP, fake dependency success/error, real stalled TCP transports, compiled production child startup/invalid config/stop                                          |
| Payment coverage                  | Statements98.31%, branches 96.22%, functions 96.29%, lines 98.09%; tất cả >=80%   | Entry main.ts excluded theo convention root; entrypoint được child-process smoke test riêng                                                                                        |
| npm run typecheck                 | PASS sau workspace wiring                                                         | Root build/runtime/Identity/Gateway/Payment và test types                                                                                                                          |
| npm run contracts:check           | PASS                                                                              | Artifacts không đổi                                                                                                                                                                |
| npm run format:check              | PASS                                                                              | Payment source đã trong glob                                                                                                                                                       |
| Full npm test                     | FAIL:22 suites failed, 13 passed,2 skipped;125 failed,79 passed,25 skipped        | Chạy với explicit synthetic test URL127.0.0.1:1 vì không có test DB; các integration failures báo DB unreachable/ECONNREFUSED. Không production DB, không hạ gates/skip thêm tests |
| Real PostgreSQL+RabbitMQ ready200 | NOT RUN / BLOCKED                                                                 | Docker daemon không truy cập được; không thay mock thành evidence thật                                                                                                             |

Command test:payment build runtime và Payment bằng tsc rồi chạy bốn file tests/payment-config.spec.ts, payment-bootstrap.spec.ts, payment-readiness.spec.ts, payment-startup.spec.cjs kèm coverage Payment; command đã hiện hữu, không còn PROPOSED. Root Jest thêm source-specific threshold80 cho Payment và giữ global80. Không đổi discovery để bỏ baseline tests.

Regression bổ sung: 4 suites / 12 tests PASS qua root npm test scoped (p1-infra, p4-env, p0-contract, payment-runtime-contracts), kiểm shared HTTP/config/contracts của Identity/Gateway; không thay bằng full DB regression.

## Tái kiểm tra PAY-02 trên hạ tầng biệt lập — 2026-11-30

Phạm vi nghiệm thu là HTTP foundation PAY-02. Không suy kết quả này thành PASS cho PAY-03, các business cases TC-PAY-01..44, schema/upgrade/lock assertions của TC-PAY-45, worker shutdown của TC-PAY-46 hoặc toàn Stage 1.

| Gate                                         | Kết quả hiện hành                                                        | Evidence và giới hạn                                                                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm run contracts:check                      | PASS                                                                     | OpenAPI, Gateway projection và 5 Payment event schemas/fixtures; artifacts không đổi                                                                                               |
| npm run typecheck                            | PASS                                                                     | Build runtime, Identity, Gateway, Payment và test types                                                                                                                            |
| npm run format:check                         | PASS                                                                     | Gồm Payment source và scripts/test-payment-infra.cjs                                                                                                                               |
| npm run test:payment                         | PASS: 4 suites / 46 tests                                                | Config, Nest HTTP, readiness failure/timeout/cleanup, compiled startup                                                                                                             |
| Payment coverage                             | PASS: statements 98.31%, branches 96.22%, functions 96.29%, lines 98.09% | Bốn metric đều >=80%; main.ts có process smoke riêng theo convention hiện hữu                                                                                                      |
| npm run test:payment:integration             | PASS trên harness đã sửa fixtures                                        | PostgreSQL 16.16 và RabbitMQ 4.4 thật; chi tiết bên dưới                                                                                                                           |
| npm run test:m1                              | PASS: 36 suites / 226 tests, 0 fail                                      | 1 suite và 3 optional provider tests skip theo baseline; 37 suites / 229 tests tổng; 206.727s; cleanup DB/Mailpit PASS                                                             |
| Frontend typecheck / test / production build | PASS / 45 tests PASS / PASS                                              | Build 11/11 trang tĩnh; không thay business UI                                                                                                                                     |
| Independent code/security review             | PASS, không có blocking finding ở harness                                | Review isolation, cleanup, secrets và assertions; không thay execution evidence                                                                                                    |
| npm audit --audit-level=high --omit=dev      | FAIL: 4 HIGH                                                             | effect 3.20.0 ReDoS Schema.TemplateLiteral (GHSA-7589-6fvf-x4pw), chuỗi @prisma/config → prisma → @prisma/client 7.10.1; inherited baseline, audit chưa tìm fix cho chuỗi hiện tại |

Harness có command chạy lại từ root: npm run test:payment:integration. Command build runtime/Payment bằng tsc trước khi gọi scripts/test-payment-infra.cjs. Docker Desktop/Linux engine cần sẵn sàng.

- Mỗi lần chạy tạo network/container tên riêng tiền tố lamu-pay02-test; PostgreSQL tmpfs, RabbitMQ dùng image pin 4.4.0 theo repository; credentials ngẫu nhiên chỉ trong bộ nhớ, không đọc .env. Cổng chỉ bind 127.0.0.1; port được chọn trước rồi bind cố định để kiểm restart trên cùng Payment app.
- Healthy: GET /readyz 200 và /healthz 200 với driver PostgreSQL SELECT 1 và AMQP thật.
- Dừng PostgreSQL: /readyz 503, /healthz 200; khởi động lại cùng dependency: /readyz phục hồi 200. Lặp tương tự với RabbitMQ.
- Sai password DB hoặc broker: /readyz 503 có canonical SERVICE_UNAVAILABLE, message tổng quát và UUID request ID; /healthz vẫn 200; response không chứa credentials.
- DB Payment có 0 bảng public trước/sau probes; không tạo schema/migration hoặc topology nghiệp vụ. Finally đã đóng apps và xóa toàn bộ owned containers/volumes/network.

Lịch sử chạy hạ tầng: lần test:m1 đầu báo Test database startup failed và đã cleanup; probe chẩn đoán disposable tiếp theo xác nhận pg_isready và SELECT 1 thật. Harness readiness ban đầu lộ hai lỗi fixture: request ID không phải UUID nên shared HTTP tạo ID mới, và Docker đổi dynamic host port qua stop/start. Đã sửa fixture thành UUID hợp lệ và bind port cố định; lần chạy cuối PASS toàn bộ assertions trên. Không thay source Payment hoặc hạ assertion để vượt gate.

Snapshot security PAY-02 trước Prisma ownership (2026-11-30, không phải risk assessment hiện hành PAY-03): lock entries ở HEAD và working copy cùng effect 3.20.0, @prisma/config, prisma và @prisma/client 7.10.1; PAY-02 không đưa advisory vào mới. Payment/shared runtime không import Prisma/effect, không thấy TemplateLiteral usage trong app hoặc @prisma/config đã cài; chưa chứng minh exploitability qua Payment. [Advisory upstream](https://github.com/Effect-TS/effect/security/advisories/GHSA-7589-6fvf-x4pw) đã có patch effect 3.22.1; npm audit vẫn báo không có fix tự động cho dependency chain đang pin. Đây là inherited risk, không phải kết luận vulnerability-free. Không upgrade hoặc suppress advisory trong PAY-02. Audit không có trong bảng gates bắt buộc của CONSTRAINTS, nhưng được báo riêng để không che kết quả FAIL.

Snapshot frontend coverage trước timeout fix: npm --prefix frontend run test:coverage PASS 45 tests; statements/lines 89.26%, branches 86.46%, functions 87.70%, tất cả >=80%. Metrics hiện hành sau fix ở phần nghiệm thu cuối bên dưới.

### Prerequisite cho full root browser regression

Chạy từ repository root với Docker Desktop/Linux engine đang hoạt động:

```powershell
$env:NEXT_PUBLIC_AUTH_MODE = "real"
npm --prefix frontend run build
npm run test:m1
```

NEXT_PUBLIC_AUTH_MODE phải có ở bước build vì Next thay public environment vào client bundle. Chỉ đặt giá trị real trong environment của Next server lúc start không đổi bundle client đã build ở chế độ mock. Runner test:m1 tự tạo Identity PostgreSQL/Mailpit disposable, deploy 10 migrations Identity hiện hữu, kiểm schema diff, seed hai lần, rồi chạy full root Jest và coverage; finally cleanup tài nguyên riêng. Không dùng runner này để migrate Payment.

Lịch sử regression bổ sung: lần chạy trước có frontend-auth-browser suite FAIL sau 592.858s; parent dừng owned Jest khi toàn bộ run còn tiếp tục, nên không có overall test summary cho lần đó. Runner đã cleanup DB/Mailpit. Một browser case chẩn đoán FAIL sau 30s ở login navigation. Nguyên nhân đã xác nhận trong compiled client: authMode đọc process.env qua browser polyfill env={} nên rơi về mock khi build thiếu NEXT_PUBLIC_AUTH_MODE, dù Next server runtime đặt real. Đã rebuild với NEXT_PUBLIC_AUTH_MODE=real, PASS 11/11 trang; compiled fallback client không còn unresolved environment. Không đổi source/test để khắc phục environment. Lần full test:m1 mới đang chạy, chưa kết luận PASS hoặc Done.

Real dependency harness đã chạy lại lần nữa sau các thay đổi tài liệu/command: toàn bộ healthy, outage/recovery, credential-negative, empty DB và cleanup tiếp tục PASS.

### Lịch sử: regression sau build frontend real — kết quả chưa đạt

Lần full npm run test:m1 sau explicit NEXT_PUBLIC_AUTH_MODE=real hoàn tất trong 237.478s: 35 suites PASS, 1 failed, 1 skipped (36/37 suites được chạy); 225 tests PASS, 1 failed, 3 skipped trên 229 tests. Global coverage statements 90.64%, branches 86.79%, functions 90.36%, lines 91.62%, tất cả >=80%; Payment metrics không đổi. Runner đã cleanup toàn bộ test containers trong finally.

Sole failure là frontend-auth-browser F02 tại line920: expected copy cho bounded session-lock timeout không render. Diagnostic ME password case trước đó nay PASS 11.128s, xác nhận build-mode environment đã được khắc phục. Root cause mới: frontend withSessionLock throw plain Error khi timeout, formatIdentityError sanitize plain Error thành generic message nên mất expected timeout copy. Đang thực hiện sửa tối thiểu theo TDD cho trusted typed timeout và phải chạy lại full regression; chưa chuyển PAY-02 sang VERIFIED/Done. Không triển khai nghiệp vụ Payment/PAY-03.

### Lịch sử: TDD fix browser session-lock timeout — chờ full regression

Đã sửa tối thiểu bốn file frontend/src/lib/auth.ts, frontend/src/lib/errors.ts, frontend/tests/auth.test.ts và frontend/tests/client.test.ts. Trusted SessionLockTimeoutError mang loại lỗi riêng; formatter chỉ dùng instanceof để trả copy hằng đã định, không hiển thị Error.message tùy ý. Arbitrary errors và lỗi giả name vẫn nhận generic message. Fixture browser F02 hiện hữu không thay đổi.

TDD RED đã quan sát unit nhận generic copy thay vì timeout copy; focused GREEN 2/2. Sau fix, frontend typecheck PASS, unit45/45 PASS; coverage mới statements/lines 89.34%, branches 86.62%, functions 87.89%; explicit real frontend build PASS 11/11 trang. Independent code review PASS, không có blocking finding.

Lần full root npm run test:m1 mới đang chạy trên PostgreSQL/Mailpit disposable sau fix; 10 migrations Identity hiện hữu đã PASS. Chưa có overall result nên chưa chuyển PAY-02 sang VERIFIED. Parent cũng đang chạy lại contracts/typecheck/format. Không triển khai PAY-03 hoặc nghiệp vụ Payment.

### Kết quả nghiệm thu cuối PAY-02 foundation — 2026-11-30

**VERIFIED PAY-02 foundation; mandatory CONSTRAINTS gates PASS.** Lần npm run test:m1 cuối exit 0 trong 206.727s: 36 suites PASS, 1 existing provider suite skipped trên 37 suites; 226 tests PASS, 3 existing optional provider tests skipped trên 229 tests; 0 failure. Không thêm skip hoặc sửa browser fixture F02; F02 nay PASS sau trusted typed timeout fix.

| Coverage hiện hành | Statements | Branches | Functions | Lines  |
| ------------------ | ---------- | -------- | --------- | ------ |
| Root toàn bộ       | 90.69%     | 86.94%   | 90.36%    | 91.67% |
| Payment            | 98.31%     | 96.22%   | 96.29%    | 98.09% |
| Frontend           | 89.34%     | 86.62%   | 87.89%    | 89.34% |

Tất cả metric trên >=80%. Test runner đã deploy 10 migrations Identity hiện hữu trên DB disposable, schema diff PASS, seed hai lần PASS và finally xóa owned DB/Mailpit. Không có migration Payment. Lần real PostgreSQL/RabbitMQ harness cuối PASS healthy/outage/recovery/sai credentials/empty DB/cleanup.

Sau frontend fix, contracts:check, typecheck (4 workspace builds và test types) và format:check chạy lại đều PASS. Frontend typecheck, 45 unit tests, coverage và explicit NEXT_PUBLIC_AUTH_MODE=real production build 11/11 trang đều PASS. Independent code review không có blocking finding; docs Prettier và diff check PASS.

Audit bổ sung vẫn FAIL 4 HIGH kế thừa baseline effect/Prisma như security review ở trên; không nâng dependency hoặc suppress finding trong PAY-02, không kết luận toàn repository sạch lỗ hổng. Đây là risk được báo riêng ngoài danh sách mandatory CONSTRAINTS gates. PAY-02 được VERIFIED ở phạm vi foundation đã cho phép; PAY-03 và phần còn lại của Stage 1 chưa triển khai/nghiệm thu. Chưa commit hoặc push.

## Evidence PAY-03 — 2026-12-01

Snapshot nghiệm thu PAY-03 trước pre-commit security patch: **schema/migrations IMPLEMENTED / VERIFIED; Stage 1 technical foundation gates PASS**. Snapshot trước commit/push sau cross-spawn patch: actual hook phải PASS trước remote update; kết quả vận hành cuối báo trong chat, xem phần security cuối tài liệu. Người dùng cho phép schema/migrations theo TDD trên PostgreSQL biệt lập; chưa PAY-04, nghiệp vụ, commit/push. Historical PAY-02 PASS không thay gates của slice này.

| Check                      | Evidence hiện có                                                                                                                                     | Trạng thái / giới hạn                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| TDD RED                    | DB tests fail khi module/migration chưa tồn tại                                                                                                      | Đã quan sát trước implementation                                                                                                          |
| Owned schema/DDL           | Năm Prisma 7.10.1 models, core + hardening migrations, config/generated client/factory                                                               | Schema/migrations IMPLEMENTED / VERIFIED; mandatory gates PASS                                                                            |
| Prior DB run               | 13/15 DB tests PASS, hai failures còn lại do schema-diff predicate normalization                                                                     | Lịch sử: canonical raw casts đã sửa, latest focused 62 PASS; không bỏ diff gate                                                           |
| Test corrections           | Unique indexes đọc pg_index; origin immutable UPDATE kỳ vọng 23514, NOT NULL catalog check riêng giữ nguyên                                          | Không coi metadata test sai hoặc trigger-before-NOT-NULL thành lỗi production                                                             |
| npm run test:payment:db    | PASS sau cleanup fix: 6 suites / 62 tests, 50.35s; Payment coverage statements 98.37%, branches 96.22%, functions 96.42%, lines 98.16%; factory 100% | Real PostgreSQL schema/migration/transaction scope, không thay full-root regression                                                       |
| Root/full quality gates    | PASS cuối: 38 suites / 242 tests, 0 fail; 314.632s                                                                                                   | Existing provider skips 1 suite / 3 tests trên 39 suites / 245 tests; global coverage mọi metric >=80%; owned infrastructure cleanup PASS |
| Initial independent review | Chưa có blocking finding ở lượt đầu                                                                                                                  | Helper re-review PASS; final full root PASS                                                                                               |

Harness dùng PostgreSQL 16 tmpfs, credentials synthetic memory-only, localhost/test-db-name guards; không đọc .env, không migrate demo/service database và finally cleanup exact owned container/sub-databases. PAY-03 DB suite không cần RabbitMQ; real DB/broker readiness riêng vẫn là gate PAY-02 khi source liên quan thay đổi.

TC-PAY-33 chỉ persisted bounds/exact decimal/overflow/NaN/status/VND constraints; không chứng minh request scale/exponent parser vì raw NUMERIC có thể round. TC-PAY-45 gồm deploy empty, populated fixture upgrade/redeploy/no drift, index predicates, required durable fields. Upgrade fixture chính là migration core đầu tiên có đủ final columns/origin; áp baseline SQL + migrate resolve --applied, rồi CLI deploy hardening; không legacy backfill. Invalid existing financial row làm CHECK installation fail/rollback, không sửa fixture âm thầm.

TC-PAY-48 slice này kiểm real SQL failure rollback trên cả năm owned tables và generated Prisma transaction. Unique reservation race được test ở DB index boundary, chưa thay domain idempotency/payload mismatch/consumer ACK protocol. Cross-row refund SUM, terminal transitions, use cases/payment repository và consumers chưa triển khai/nghiệm thu.

Nguồn toolchain: [Prisma v7 partial indexes](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/indexes#configuring-partial-indexes-with-where). partialIndexes preview và due predicate raw normalized ((status)::text = 'PENDING'::text) giữ schema khớp PostgreSQL, không relax actual diff hoặc threshold.

### Lịch sử verification PAY-03 và cleanup fix — 2026-12-01

Sau canonical predicate fix, focused DB+foundation run PASS 6 suites/62 tests trong39.472s. 62 gồm thêm một case so với run61 trước: custom CHECK negatives và real CLI upgrade failure xác minh second ALTER failure rollback CHECK đã cài ở statement trước, giữ nguyên dữ liệu. Payment coverage statements 98.37%, branches 96.22%, functions 96.42%, lines 98.16%; factory 100% mọi metric.

Lần full root PAY-03 đầu FAIL: 37 suites PASS, 1 failed, 1 skipped trên 39 suites;241 tests PASS, 1 failed, 3 skipped trên 245 tests;270.25s. Global coverage statements 90.66%, branches 86.79%, functions 90.38%, lines 91.64%, đều>=80%. Schema functional assertions đã PASS; sole failure trong payment-migrations.spec.ts cleanup báo 57P01 admin termination. Pool.end() trả trước backend disconnect thực tế, DROP DATABASE WITH(FORCE) giết idle connection đang đóng và phát unhandled error.

Đã sửa helper chờ pg_stat_activity cho đúng owned database về0 bằng bounded5s rồi DROP DATABASE thường, không FORCE; created flag chỉ cho cleanup database thực sự tạo thành công. Không ignore errors hoặc đổi DDL để vượt test. Fixture Outbox dùng producer Payment canonical và full business payload lấy từ owned row; đây là fixture correctness, không PAY-04 runtime validation. Focused rerun sau helper/fixture update đang PENDING, sau đó phải full root rerun.

Contracts/typecheck/format đã chạy PASS sau implementation; root format bao gồm Payment prisma.config.ts, tests tsc --noEmit cũng PASS sau test updates. Frontend typecheck,45 unit tests và explicit real build11/11 trang PASS. Readiness integration sau Prisma build PASS healthy/outage/recovery/sai credentials/empty DB/cleanup; DB rỗng ở harness này là intentional vì không chạy migrations, không phải proof deploy schema PAY-03.

Security review PAY-03 hiện hành: Payment nay sở hữu/dùng Prisma 7.10.1 và effect 3.20.0 trong dependency chain, không còn mô tả Prisma-free như snapshot PAY-02. Version không đổi so với baseline. Factory dùng PrismaClient/Pg với internal explicit URL, Prisma config chỉ Schema.Struct primitives, không thấy TemplateLiteral path mới reachable; app/main chưa wire factory vào business runtime. Review chưa xác định reachable advisory path mới; không chứng minh hết lỗ hổng. Fresh npm audit --omit=dev vẫn exit1 cùng4 HIGH effect/Prisma; không upgrade/suppress, audit risk vẫn báo riêng.

### Lịch sử: focused schema PASS sau cleanup fix; full browser regression còn fail — 2026-12-01

Lần focused mới nhất sau helper cleanup fix PASS 6 suites/62 tests trong 50.35s; Payment coverage statements 98.37%, branches 96.22%, functions 96.42%, lines 98.16%, factory 100% mọi metric. Re-review cleanup ownership/wait PASS, không có blocking finding. Poll drain 5s có giả định PostgreSQL responsive; không tuyên bố absolute outage bound cho từng query. Test types và root format sau helper changes PASS.

Compiled CommonJS smoke riêng cũng PASS: tạo owned PostgreSQL container, áp cả hai migrations, require dist/infrastructure/database.js, gọi createPaymentDatabase(url), thực thi db.payment.count()==0 và SELECT1==1; disconnect và remove container. Không sửa source để chạy smoke. Readiness integration riêng tiếp tục PASS healthy/outage/recovery/sai credentials/empty DB/cleanup.

Full root sau cleanup fix: 37 suites PASS, 1 failed, 1 skipped trên 39;241 tests PASS, 1 failed, 3 skipped trên 245;356.674s. Global coverage statements 90.66%, branches 86.79%, functions 90.38%, lines 91.69%, đều>=80%. Payment DB/migration/upgrade/cleanup đều PASS, không tái hiện 57P01. Sole failure mới là frontend browser T01/T02/T10 recovery flow tại line530, timeout 30s khi chờ exact success copy. Chưa xác định root cause; đang targeted browser diagnosis với instrumentation an toàn, chưa product change. Không suy full gate PASS từ focused Payment PASS.

Frontend, Identity, Gateway và contracts không đổi so với HEAD 41e6d26 trong PAY-03; SHA Excel/Word giữ nguyên, không commit/push. Đây là full regression failure đang mở, không tự gọi flaky hoặc bỏ case. Stage 1 gồm PAY-02/PAY-03 technical foundation; schema focused VERIFIED nhưng tổng thể exit gates chưa đạt, PAY-04 vẫn Stage 2 và chưa được triển khai.

### Lịch sử: tightened DB assertions và browser diagnosis — 2026-12-01

DB-only rerun mới nhất PASS 2 suites/16 tests trong 58.604s sau khi siết assertion: transaction rollback phải thấy refunds_amount_check hoặc current transaction is aborted (Prisma 7 explicit transaction có thể bọc original 23514 thành 25P02 sau DB failure), không chấp nhận lỗi CLI bất kỳ. Failed hardening history phải có finished_at NULL; financial snapshots không đổi và payments CHECK không còn sau rollback. Test types sau update PASS; versions Prisma/npm không đổi. Prior full Payment focused 62 PASS, compiled CJS client smoke và real readiness vẫn là các evidence riêng.

Operational boundary: hardening từ chối invalid existing financial data và rollback schema transaction; không tự sửa/reset/backfill dữ liệu. Prisma vẫn lưu failed migration history, nên trước deploy retry cần reviewed repair/resolve workflow; không tự mutate migration history hoặc cung cấp automatic financial-repair commands. Baseline migrate resolve mô tả trong upgrade test chỉ áp owned initial-schema fixture, không phải recovery recipe cho database vận hành.

Browser diagnosis sau lần full-root failure: targeted recovery case PASS 1/1; 22 tests khác bị filter theo tên, 30.41s; tiếp đó toàn browser file PASS 21 tests, 2 existing optional provider skips, 110.76s trên fresh DB/Mailpit. Cả hai lần cleanup PASS. Failure chưa tái hiện, chưa tìm root cause và không có product fix/frontend source change. Transient diagnostic edits đã restore, git diff test file exit 0. Không gọi case flaky hoặc coi rerun targeted là full-root PASS.

Fresh full-root regression đang chạy lại với failure-only safe diagnostics (HTTP path/status và field IDs), không tăng timeout hoặc thêm skip; diagnostics sẽ restore sau kết quả. Canonical full gate hiện vẫn chưa đạt cho đến khi có final overall result, dù DB/schema focused đã VERIFIED.

## Nghiệm thu cuối PAY-03 và Stage 1 technical foundation — 2026-12-01

Snapshot trước pre-commit cross-spawn security patch; các test/coverage dưới đây vẫn là evidence hợp lệ của source PAY-03 tại thời điểm chạy. User sau đó đã cho phép commit/push; trạng thái pre-push hiện hành ở phần security cuối, không còn diễn giải các câu “chưa commit/push” lịch sử thành thiếu quyền.

**PAY-03 IMPLEMENTED / VERIFIED trong phạm vi owned schema/migrations. Stage 1 technical foundation PAY-02 + PAY-03 đạt required exit gates; không release business flows.**

| Gate / evidence cuối                   | Kết quả                                                 | Giới hạn                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| npm run test:m1                        | PASS, exit 0;38 suites / 242 tests PASS,0 fail;314.632s | Tổng39 suites/245 tests;1 existing optional provider suite và 3 existing optional provider tests skipped, không thêm skip |
| Payment focused DB + foundation        | PASS 6 suites/62 tests, 50.35s                          | Factory100% coverage; schema/transaction scope, không consumer/domain protocol                                            |
| Strict DB-only verification            | PASS 2 suites/16 tests, 58.604s                         | Exact real DB error/cause-aware assertions, failed Prisma history và data/schema rollback                                 |
| Prisma validation / actual schema diff | PASS                                                    | Empty deploy, redeploy, populated initial-core hardening; không legacy backfill                                           |
| Contracts / typecheck / format         | PASS                                                    | Payment generate + 4 workspace builds và test types; format có Payment prisma.config.ts                                   |
| Compiled CommonJS factory smoke        | PASS                                                    | Owned migrated PostgreSQL: payment.count()==0,SELECT1==1,disconnect/cleanup                                               |
| Real readiness integration             | PASS                                                    | Healthy200/outage503/liveness200/recovery200, wrong credentials sanitized, empty DB intentional, cleanup                  |
| Frontend types / unit / real build     | PASS / 45 tests PASS / 11 pages PASS                    | Không product source changes trong PAY-03                                                                                 |
| Independent code/security review       | PASS, không blocking finding mới                        | Audit inherited risk vẫn unresolved; không vulnerability-free claim                                                       |
| npm audit --omit=dev                   | FAIL 4 HIGH, inherited effect/Prisma chain              | Versions không đổi; không upgrade/suppress, không chứng minh hết reachable risks                                          |

| Coverage cuối   | Statements | Branches | Functions | Lines  |
| --------------- | ---------- | -------- | --------- | ------ |
| Global root     | 90.66%     | 86.79%   | 90.38%    | 91.64% |
| Payment         | 98.37%     | 96.22%   | 96.42%    | 98.16% |
| Payment factory | 100%       | 100%     | 100%      | 100%   |

Tất cả metrics trên >=80%. Root runner áp 10 migrations Identity hiện hữu, schema diff và seed hai lần PASS; Payment tests chạy riêng UUID sub-databases, không ghi Identity schema. Finally cleanup owned DB/Mailpit đã xác nhận container IDs không còn. Compiled-client/readiness harness cũng cleanup tài nguyên riêng.

Historical recovery-flow timeout không tái hiện trong targeted case, full browser file và final full-root run. Không xác định root cause hoặc product fix, không gọi flaky và không tăng timeout/bỏ case để nghiệm thu. Failure-only temporary instrumentation không phát diagnostics trong final run; agent đã restore tất cả transient frontend edits, git diff --exit-code test file PASS. Các lần FAIL/PENDING phía trên là lịch sử, được giữ để giải thích rerun.

Stage 1 gồm PAY-02/PAY-03 (8 SP) technical foundation: runtime/schema blocker và mandatory gate exit đã được giải quyết. PAY-04 là Stage 2 NOT STARTED; wire money scale/exponent validation, cross-row refund SUM/terminal transitions, repository/use cases/consumers và business saga chưa được hiện thực/nghiệm thu. Accepted DEC IDs/status không đổi, Excel/Word hashes không đổi. Audit4 HIGH inherited được báo riêng ngoài CONSTRAINTS gates; không thay bằng kết luận security-clean. Không commit/push; HEAD 41e6d26.

## Pre-commit security review và lockfile patch — 2026-12-01

Snapshot trước commit/push; PAY-03 scoped VERIFIED giữ nguyên. Actual pre-push hook chạy sau final commit và chặn remote update nếu full tests/build chưa PASS. Final hook/push outcome được báo trong chat; phần này không khẳng định hook hoặc push đã hoàn tất và không cần sửa tài liệu/push thêm chỉ để ghi operational outcome.

User đã cho phép commit và push PAY-03. Trước commit, fresh npm audit cập nhật registry báo 9 findings: 3 HIGH +6 CRITICAL, gồm cross-spawn GHSA-ghv9-86vm-4v8m. HEAD baseline và working copy đều resolve cross-spawn 7.0.6 qua semver ranges cross-env/foreground-child ^7.0.6; finding đã tồn tại trong dependency chain, không do Payment schema đưa vào. Parent dừng để security review trước khi tiếp tục.

Minimal patch: npm update cross-spawn --ignore-scripts --no-audit --no-fund chỉ đổi một package resolution sang 7.1.2, tương thích ranges hiện hữu; không sửa Prisma/argon2 versions, không override hoặc audit suppression. [Official advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) mô tả Windows command injection qua batch forwarders, patched 7.1.0; 7.1.1 có follow-up security fix theo upstream release review, và [release 7.1.2](https://github.com/moxystudio/node-cross-spawn/releases/tag/v7.1.2) sửa batch PATH resolution.

Benign Windows batch-forwarder probe đã có actual RED ở 7.0.6: injectionObserved=true, argumentPreserved=false. Sau 7.1.2 GREEN: injectionObserved=false, argumentPreserved=true. Probe chỉ dùng temporary marker riêng, toàn bộ fixture/marker đã cleanup, không payload ngoài phạm vi. Đây là regression/security proof cho dependency patch, không đổi nghiệp vụ Payment hoặc test fixture browser.

| Check hiện hành                | Kết quả                               | Giới hạn                                                                                                                          |
| ------------------------------ | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Fresh root audit sau patch     | FAIL 3 HIGH / 0 CRITICAL              | effect 3.20.0/Prisma 7.10.1 inherited chain còn tồn tại; không vulnerability-free claim                                           |
| Windows safe argument probe    | RED 7.0.6 → GREEN 7.1.2               | Injection không quan sát sau patch, argument giữ nguyên; fixtures cleanup                                                         |
| Pre-push full tests/build hook | Snapshot trước commit/push: CHƯA CHẠY | Actual hook sau final commit bắt buộc PASS trước remote update; final outcome báo trong chat, không mở lại scoped PAY-03 VERIFIED |
| Commit/push approval           | AUTHORIZED                            | Chưa ghi commit IDs hoặc push success khi chưa có kết quả thực tế                                                                 |

Audit --force đề nghị Prisma 6.12 downgrade đã bị từ chối, không chạy. Các audit 4 HIGH trước đó và9 findings trước patch là snapshots theo thời điểm registry; current root audit là3 HIGH/ 0 CRITICAL. Source schema/business không đổi từ security patch. Commit split đã chuẩn bị: security dependency fix, core schema, constraints, client/tests, DB gate, design docs, acceptance docs. Snapshot này không xác nhận remote push; actual commit IDs/hook/push outcome được báo trong chat.

### Follow-up pre-push: media timeout observation

Lượt pre-push đầu sau dependency patch bị hook chặn: 37 suites PASS, 1 FAIL, 1 provider suite skip; 241 tests PASS, 1 FAIL, 3 provider tests skip, 268.674s. Failure nằm ở `tests/media.spec.ts`: sau Gateway504, fixed sleep250ms quan sát intent còn PENDING thay vì COMMITTED. Không có remote update; owned PostgreSQL/Mailpit đã cleanup.

Test được đổi sang poll chính intent đó đến COMMITTED trong `settings.timeoutMs=4000` hiện hữu, mỗi25ms. Giữ nguyên assertions Gateway504, durable COMMITTED trước replay và replay cùng intent200; không retry mutation trong polling, không catch DB errors, không đổi production code, global timeout hoặc skip tests. Review chấp nhận đây là condition barrier cho outcome sau response timeout, không phải latency SLA250ms.

Focused regression trên disposable PostgreSQL/Mailpit PASS1 test (7 cases khác được name-filtered), 9.766s; migration/seed và cleanup PASS. Test types và Prettier PASS. Bản sửa test và evidence này được tách commit riêng. Snapshot trước lần push tiếp theo: hook đầy đủ vẫn phải PASS; kết quả cuối được báo trong chat. Chưa triển khai PAY-04.

## Evidence PAY-04 — 2026-12-01

Snapshot lịch sử trước merge main và trước chỉ thị commit/push PAY-04; checkpoint ngày 2026-12-02 phía dưới là trạng thái hiện hành.

**PAY-04 technical messaging foundation IMPLEMENTED / VERIFIED.** Catalog-backed five-schema validation, semantic aggregate/route checks, transport mapping, durable topology và injected-handler consumer đã đạt scoped gates. Stage 2 chưa hoàn tất; không runtime worker startup/domain handlers, DB dedupe hoặc Outbox relay, không PAY-05/commit/push. HEAD b2add83 không đổi.

TDD wire-limit regression có actual RED cho 256 ASCII bytes, 128 é (256 UTF-8 bytes) và present inbound null causation; fix GREEN giữ 255-byte boundaries, reject oversize/no truncate, DB correlation TEXT không đổi. Isolated copied-source mutation NACK requeue=false→true làm existing consumer assertion fail (1 FAIL/7 PASS, line 87); temp copy cleanup, production source untouched. Review P2 đã đóng, không blocking finding.

| Gate / evidence                                   | Kết quả                                                                     | Phạm vi / giới hạn                                                                                                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm run test:payment:messaging                    | PASS 4 suites / 67 tests: 49 contracts + 8 consumer + 2 topology + 8 broker | Messaging coverage St 95.36%, Br 93.10%, Fn 96.29%, Ln 97.14%                                                                                                             |
| Actual RabbitMQ                                   | PASS 8 cases, pinned 4.4.0 disposable broker                                | Actual 31s malformed retry→DLQ, restart persistent envelope/topology, 255 ASCII correlation boundary; multibyte 255/256 boundaries là unit-only                           |
| npm run test:payment                              | PASS 7 suites/105 tests                                                     | Selected Payment coverage St 94.89%, Br 92.85%, Fn 94.54%, Ln 95.58%                                                                                                      |
| npm run test:payment:db                           | PASS 9 suites/121 tests, 82.902s                                            | Prisma validate/generate/build PASS; DB+foundation+3 messaging unit specs; coverage St 96.35%, Br 92.85%, Fn 96.36%, Ln 97.18%; không source exclusions/threshold changes |
| npm run test:m1                                   | PASS 42/43 suites, 309/312 tests; 450.181s; 0 fail                          | 1 existing optional provider suite/3 existing provider tests skipped; root coverage St 91.02%, Br 87.33%, Fn 90.77%, Ln 92.06%                                            |
| Root DB setup                                     | PASS 10 Identity migrations/schema diff/seed                                | Payment tests dùng owned sub-databases, không ghi Identity schema                                                                                                         |
| npm run typecheck                                 | PASS full 4 workspace builds + test TypeScript                              | Bao gồm Payment generate/build; earlier mock-tuple type failure đã sửa, không production suppression                                                                      |
| contracts:check / format:check / git diff --check | PASS                                                                        | Five canonical event schemas giữ nguyên; formatter/checks không bị hạ                                                                                                     |
| Frontend production build                         | PASS 11/11 pages với explicit real auth mode                                | Không frontend product changes trong PAY-04                                                                                                                               |
| Compiled CommonJS smoke                           | PASS cả 5 fixtures với cwd ngoài repository                                 | Dist catalog/schema resolution theo module path                                                                                                                           |
| Readiness                                         | Selected Payment unit/HTTP readiness tests PASS                             | PAY-02 real readiness là historical evidence; source readiness không đổi và không rerun real readiness trong PAY-04                                                       |
| Review / mutation                                 | PASS review, P2 closed; mutant bị assertion bắt                             | Không claim domain idempotency/transaction correctness từ technical seam                                                                                                  |
| Owned infrastructure cleanup                      | PASS                                                                        | Root PG/Mailpit, PAY-03 DB runner và PAY-04 brokers đã cleanup; final read-only Docker filters trả empty                                                                  |
| Fresh audit                                       | 22 findings: 3 HIGH inherited effect/Prisma, 18 MODERATE, 1 LOW, 0 CRITICAL | Không AJV finding hoặc package-version change; audit vẫn báo riêng, không vulnerability-free claim                                                                        |

Các coverage metrics đều >=80%. Correlation wire limit 255 UTF-8 bytes tách biệt DB TEXT; actual broker boundary chỉ 255 ASCII, multibyte kiểm bằng unit. Consumer retry bốn attempts tổng với 1s/5s/25s áp cả malformed input, exhaustion NACK requeue=false; ACK transport failure không rerun successful handler trong cùng delivery.

TC-PAY-41 chỉ schema/semantic transport boundary; domain duplicate-reservation mismatch chưa làm. TC-PAY-21 chỉ transport retry/DLQ với injected handler; handler resolve chưa là proof domain commit/dedupe. TC-PAY-42 chỉ properties mapping, không product confirm/return/backpressure/mark-published lifecycle. Broker redelivery vẫn cần later processed_messages transaction; không exactly-once claim. PAY-04 chưa đóng toàn Stage 2 hoặc cho phép PAY-05.

## Checkpoint commit/push PAY-04 — 2026-12-02

Người dùng cho phép commit và push riêng PAY-04 theo Conventional Commits; PAY-05 chưa triển khai. Base cb01f2b đã merge main@19d8530 từ PR #12. Canonical EventCancelled schema/fixture trên main dùng producer `event-service`; Payment catalog và discriminated type đã đồng bộ, aggregate_type vẫn `event`. Không nới schema hoặc đổi ACCEPTED decisions. Evidence ngày 2026-12-01 là snapshot trước merge, không dùng để suy final push success.

| Check trên bản merge                       | Kết quả / giới hạn                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full root `npm run test:m1`                | PASS 48 suites / 343 tests; 1 existing provider suite và 3 existing provider tests skipped; 296.974s; root coverage St 88.66%, Br 84.45%, Fn 85.07%, Ln 89.74%, đều >=80%                                                                                                                                                                                                                                       |
| Typecheck/build                            | PASS 5 workspace builds và test TypeScript                                                                                                                                                                                                                                                                                                                                                                      |
| Frontend                                   | PASS 49 tests, typecheck và explicit real-mode production build 11/11 pages                                                                                                                                                                                                                                                                                                                                     |
| Contracts/format/review                    | Contracts, event contracts, root formatting và diff checks PASS; merge review closed array/Paged compatibility finding, không còn blocking finding                                                                                                                                                                                                                                                              |
| Dependency audit                           | 25 findings: 4 HIGH, 19 MODERATE, 2 LOW, 0 CRITICAL; inherited effect/Prisma chain, gồm @prisma/client propagation; không AJV version change, không security-clean claim                                                                                                                                                                                                                                        |
| Focused messaging trước compatibility fix  | PASS 4 suites / 67 tests, 62.956s; coverage St 95.36%, Br 93.10%, Fn 96.29%, Ln 97.14%                                                                                                                                                                                                                                                                                                                          |
| Publisher/consumer transport compatibility | FIXED / PASS theo TDD: actual Event publisher → Payment decoder regression RED với INVALID_METADATA trước fix, sau fix PASS 4 suites / 61 tests; test types/Prettier/diff checks PASS. Producer bỏ causation header khi không có causal event thay vì gửi chuỗi rỗng; không nới UUID boundary. docs/api/messaging.md ghi AMQP timestamp numeric Unix seconds theo DEC-17; compatibility fix riêng, không PAY-05 |
| Final pre-push / push                      | Snapshot trước push: PENDING; actual hook/push outcome được báo trong chat sau remote verification. Không cần doc-only follow-up push chỉ để cập nhật operational outcome                                                                                                                                                                                                                                       |

Scoped technical seams không chứng minh business idempotency, runtime startup, transactional dedupe hoặc relay. Chưa PAY-05; việc authorise commit/push không mở thêm phạm vi nghiệp vụ.

## Evidence PAY-05 — 2026-12-10

**PAY-05 scoped acceptance: IMPLEMENTED / VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** Base `feature/payment@2432247`; evidence được đo trên working tree ngay trước commit. Mọi kết quả dưới đây được quan sát trực tiếp ngày 2026-12-10 trên PostgreSQL `postgres:16-alpine` và RabbitMQ `4.4.0-management-alpine` (digest pin trong `tests/payment-broker-helpers.ts`) biệt lập, synthetic credentials chỉ trong RAM. Không dùng số liệu PAY-04 hoặc coverage artifact ngày 02/12 làm bằng chứng.

### Hành vi đã triển khai

- `createPaymentHandler` (application): chỉ nhận `ReservationCreated` đã qua strict validation PAY-04, `messageId` phải bằng `event_id`; chuẩn hóa UUID lowercase; tiền xử lý bằng BigInt/string (không Number), tối đa `9999999999.99`, chỉ `VND`; correlation ≤255 UTF-8 bytes.
- `PostgresPaymentRepository.createReservation` (infrastructure): một `$transaction` READ COMMITTED trên connection pinned. Thứ tự: `pg_advisory_xact_lock(eventLockKey)` (statement riêng) → `INSERT processed_messages ... ON CONFLICT DO NOTHING` → nếu đã có payment cùng reservation thì so event/org/user/amount/currency/expiry (`timestamptz(6)`) → `0.00` không tạo payment → đọc tombstone → `INSERT payments ... ON CONFLICT(reservation_id) DO NOTHING` với `clock_timestamp()` sau lock làm decision clock; conflict được đọc lại bằng statement mới.
- Mock: `settlement_due_at = processing time + PAYMENT_MOCK_DELAY_SECONDS`; manual: due NULL. Tombstone sẵn có → FAILED `EVENT_CANCELLED`, due NULL, không Outbox event. Payload immutable mâu thuẫn → `IMMUTABLE_RESERVATION_MISMATCH`, rollback marker, consumer retry 1s/5s/25s rồi NACK `requeue=false` → DLQ (DEC-13/18).
- `startPaymentCheckoutWorker` + `worker.main.ts` (`npm run worker -w @lamu/payment`): opt-in, chỉ `payment.checkout`, prefetch 1, drain → channel → connection → database khi stop; transport loss/cancel fail-closed; startup lỗi dọn tài nguyên một phần và stderr đã sanitize.

### TDD và sửa lỗi trong lượt nghiệm thu này

| Thay đổi                                                                                                                                           | Bằng chứng                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `consumer.stop()` vẫn drain handler đang chạy khi `channel.cancel` lỗi (trước đây bỏ qua drain, có thể đóng database dưới một transaction đang mở) | RED quan sát: test mới `still drains an in-flight handler when cancelling the consumer fails` fail tại `expect(settled).toBe(false)`; sau sửa tối thiểu trong `src/messaging/consumer.ts` GREEN; consumer + worker specs PASS 22/22. Lỗi cancel vẫn được rethrow sau drain nên worker báo `cleanup-failed` như cũ |
| Helper `launch()` trong test kill/restart process chờ cả `exit` lẫn `error`                                                                        | Kiểm chứng hành vi Node: spawn executable không tồn tại chỉ phát `error,close`, không `exit` → helper cũ treo, helper mới kết thúc. Chỉ terminate đúng child do test tạo                                                                                                                                          |
| Bổ sung test cancellation fixture **rollback** dưới shared event lock (trước chỉ có biến thể commit)                                               | Characterization test, PASS ngay (không phải RED): payment PENDING có due, không tombstone còn lại                                                                                                                                                                                                                |

### Review lượt 2 theo yêu cầu người dùng — 2026-12-10

| Lỗi                                                                                                                                                                                                                                                                                                  | Bằng chứng / sửa                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HIGH — rò event advisory lock.** `database.ts` chỉ có `query_timeout` phía client. Khi event lock bị giữ lâu hơn, client bỏ cuộc nhưng backend PostgreSQL vẫn chờ, rồi chiếm lock và nằm `idle in transaction`, chặn mọi writer khác của cùng event và có thể bị tái dùng giữa transaction dở dang | Probe tạm trên PG thật (đã xóa): sau khi blocker commit vẫn còn 1 advisory lock và 1 session idle in transaction. Test `aborts a long event-lock wait server-side so no orphan session keeps the lock` RED (`locks: 1, idle: 1`). Sửa: `statement_timeout: 2500` (server hủy trước `query_timeout: 3000`, cùng mẫu với readiness) → GREEN, DB spec 20/20 |
| **LOW — thông điệp kết thúc sai.** Khi shutdown lỗi, `worker.main` in thêm "transport failed"; logic entrypoint không được kiểm in-process                                                                                                                                                           | Logic chuyển sang `src/messaging/worker-process.ts` (`worker.main.ts` chỉ còn wiring). Missing-module RED, rồi behavioral RED với logic cũ (in thừa "transport failed"); sửa để mỗi outcome có đúng một thông điệp tĩnh → `payment-worker-process.spec.ts` 5/5 PASS, coverage file 100%                                                                  |

### Gates (chạy tuần tự, 2026-12-10)

| Gate                                                                                   | Kết quả                                                                                                                                                                          |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:payment:checkout` lượt đầu (trước mọi sửa đổi)                           | Exit 0; 14 suites / 181 tests PASS; 150s                                                                                                                                         |
| `npm run test:payment:checkout` sau lượt 1                                             | Exit 0; 14 suites / 183 tests PASS; Payment coverage St 92.62%, Br 92.92%, Fn 93.02%, Ln 92.80% (lịch sử)                                                                        |
| `npm run test:payment:checkout` **sau review lượt 2 (hiện hành)**                      | Exit 0; 15 suites / 189 tests PASS; 125s. Payment coverage St 95.42%, Br 94.00%, Fn 93.25%, Ln 95.81%                                                                            |
| `npm run test:payment:db`                                                              | Exit 0; 14 suites / 181 tests PASS; coverage St 95.42%, Br 94.00%, Fn 93.25%, Ln 95.81%                                                                                          |
| `npm run test:payment:messaging`                                                       | Exit 0; 7 suites / 88 tests PASS; messaging coverage St 93.82%, Br 94.39%, Fn 90.00%, Ln 94.69%                                                                                  |
| `contracts:check`, `contracts:events`, `typecheck`, `format:check`, `git diff --check` | Tất cả exit 0                                                                                                                                                                    |
| Frontend production build, `NEXT_PUBLIC_AUTH_MODE=real`                                | Exit 0; 11/11 pages; không có thay đổi frontend                                                                                                                                  |
| `npm run test:m1` (full root regression)                                               | Exit 0; 55 suites / 412 tests PASS; 1 provider suite / 3 provider tests skip sẵn có; 0 fail; 355s; root coverage St 88.94%, Br 84.93%, Fn 85.30%, Ln 89.94%                      |
| Cleanup                                                                                | Sau mỗi gate, `docker ps -a --filter name=lamu` rỗng                                                                                                                             |
| `npm audit`                                                                            | 22 findings: 0 CRITICAL, 3 HIGH, 18 MODERATE, 1 LOW; chuỗi `prisma` → `@prisma/config` → `effect` kế thừa. Không `audit fix --force`/override; không tuyên bố vulnerability-free |

### Mapping test cases

| TC                      | Bằng chứng PAY-05                                                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-01               | DB: lưu đủ context/origin/expiry microseconds, due theo processing clock; broker: ACK chỉ sau commit, giữ unacked khi lock bị chiếm                                          |
| TC-PAY-02               | DB: same ID concurrent ×8 → 1 payment/1 marker; broker: same ID ×3 và sau restart worker object/compiled process không reset context                                         |
| TC-PAY-03               | DB: different ID ×8 → 1 payment; 5 biến thể immutable mismatch không mutate; broker: mismatch thật vào DLQ sau ~31s, marker không lưu                                        |
| TC-PAY-47 (phần PAY-05) | DB: `occurred_at` cũ/expiry quá khứ vẫn PENDING, due = processing clock sau lock (+5s), duplicate/restart không reset due; quyết định settlement/late branch thuộc PAY-07/14 |
| TC-PAY-31 / TC-PAY-35   | Chỉ SQL fixture tombstone (sẵn có, commit và rollback trong lúc chờ lock); **không** phải runtime PAY-15                                                                     |
| TC-PAY-48               | DB: deferred commit failure rollback cả marker và payment rồi redelivery thành công; broker: trigger lỗi rollback trước retry delay, lock đã nhả                             |

### Giới hạn còn lại

- `worker.main.ts` (11 dòng wiring) chỉ được kiểm qua process con, nên coverage in-process báo 0%; logic nằm ở `worker-process.ts` (100%). Không loại trừ khỏi coverage.
- Mỗi statement bị server hủy sau 2.5s: nếu event lock bị giữ lâu hơn ở cả bốn attempts (~31s), message hợp lệ vào DLQ để xử lý thủ công (không mất, không rò lock). Lock holders hiện chỉ là transaction ngắn; cần xem lại khi làm PAY-15/PAY-18.
- Reservation free (`0.00`) không tạo row nên không phát hiện mâu thuẫn nếu sau đó cùng reservation đến với số tiền > 0.
- Số chữ số `total_amount` chỉ bị giới hạn sau `BigInt` (schema chấp nhận `^\d+\.\d{2}$`); kích thước bị chặn bởi broker frame. Chưa có bằng chứng khai thác; ghi nhận để hardening.
- Chưa có Compose/rollout production worker (PAY-18), settlement/expiry (PAY-07/08/14), Outbox relay (PAY-10), handler EventCancelled (PAY-15).

### Merge main vào feature/payment cho PR #18 — 2026-12-10

PR #18 conflict với `origin/main` (13 commit mới, tới `fd0fd49`). Merge commit `f42e669` giải 6 file. Frontend mock/route/store, MyTicketsPage và SellTab lấy main; mock store giữ cả `reservationIdempotency` lẫn `notificationRead`. `EventsTab` lấy main nhưng đọc `availability` dạng mảng theo `gateway-registration.openapi.json`. `check-contracts.cjs` giữ kiểm tra Payment và thêm `gateway-notification`. Không file PAY-05 nào bị conflict.

Merge làm lộ 3 lỗi đến từ main, đã sửa:

| Lỗi                                                                                                                                                                             | Bằng chứng / sửa                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main đổi `producer` của `EventCancelled` thành `event` (nhóm chốt tên ngắn theo messaging §5), catalog/type Payment còn `event-service` → `contracts:check` fail                | Thêm test `declares the canonical %s producer from its schema` vào `payment-event-contracts.spec.ts`: RED (`Expected "event", Received "event-service"`). Đồng bộ `payment.catalog.v1.json` và `event-types.ts` → GREEN 54/54, `contracts:check` PASS |
| Main đổi đích mặc định sau đăng nhập thành `/events` (`fd0fd49`, `docs/ui/01-auth.md`) nhưng không cập nhật `tests/frontend-auth-browser.spec.ts` → 6 test fail trên chính main | Test kiểm phiên trên `/me` giờ mở `/auth?next=%2Fme`; hai lần đăng nhập không có `next` kỳ vọng `/events` theo spec. Không bỏ assertion nào. Suite PASS 21, 2 skip theo điều kiện Cloudinary vốn có                                                   |
| 3 file trên main chưa format → `format:check` fail                                                                                                                              | Commit `style` chỉ chạy Prettier                                                                                                                                                                                                                      |

Gates trên tree cuối (`9a15779`): `test:payment:checkout` 15 suites / 194 tests PASS (Payment coverage 95.42 / 94.00 / 93.25 / 95.81 %); contracts, contracts:events, typecheck, format:check PASS; frontend typecheck, 56 tests và real build 11/11 pages PASS; `test:m1` 59 suites / 435 tests PASS, 1 suite / 3 tests provider skip vốn có, coverage 88.35 / 83.95 / 84.20 / 89.34 %. Không còn container nào sót lại.

## Evidence PAY-06 — 2026-12-10

Phạm vi: vòng đời giao dịch ở tầng domain và DB. Không gồm settle worker, outbox `PaymentSucceeded`/`PaymentFailed` (PAY-07/08/09) hay endpoint `simulate` trả 409 (PAY-11).

| Thành phần                                    | Nội dung                                                                                                                                                                                                                                                        |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/money.ts`                         | Tiền VND theo đơn vị nhỏ nhất (`bigint`), không dùng số thực; chuỗi quá 32 chữ số bị từ chối trước khi gọi `BigInt`. PAY-05 dùng chung hàm này, gỡ giới hạn "độ dài `total_amount` chỉ bị chặn sau BigInt".                                                     |
| `src/domain/payment.ts`                       | `PENDING → SUCCEEDED                                                                                                                                                                                                                                            | FAILED`đúng một lần; trạng thái cuối →`PAYMENT_ALREADY_FINAL`(PAY-11 ánh xạ 409, worker coi là no-op); trạng thái lạ (kể cả`REFUNDED`) → `INVALID_PAYMENT_STATUS`; `FAILED` bắt buộc mã lý do ngắn ổn định (DEC-19). |
| `src/infrastructure/payment-lifecycle.ts`     | `finalizePayment`: `UPDATE … WHERE status='PENDING'` trong transaction của caller, trả `APPLIED`/`ALREADY_FINAL`/`NOT_FOUND`; chỉ caller nhận `APPLIED` mới được ghi outbox. Event lock (DEC-13) và decision clock (DEC-21) là trách nhiệm của use case settle. |
| Migration `202612100001_payment_final_status` | Trigger `payments_preserve_final_status`: payment đã chốt không đổi được `status` hay `failure_reason` (SQLSTATE 23514). Chỉ thêm, không đổi schema Prisma.                                                                                                     |

TDD:

- Unit spec chạy RED vì chưa có module, rồi GREEN 41/41.
- DB spec chạy RED 5/12: DB chấp nhận ghi đè trạng thái cuối, và migration nâng cấp chưa có guard. Sau khi thêm migration thì GREEN.
- Test cạnh tranh (TC-PAY-08) chạy 10 vòng: hai transaction xếp hàng trên cùng row bị khóa, khi nhả ra thì đúng một bên `APPLIED` và trạng thái cuối khớp với bên thắng.

| Gate                                           | Kết quả                                                                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `test:payment:checkout`                        | 17 suites / 248 tests PASS; coverage Payment 95.74 / 94.39 / 93.87 / 96.06 %; `money.ts`, `payment.ts`, `payment-lifecycle.ts` 100 % |
| `test:payment:db`                              | 16 suites / 240 tests PASS                                                                                                           |
| `format:check`, `typecheck`, `contracts:check` | PASS                                                                                                                                 |
| `test:m1`                                      | 61 suites / 489 tests PASS, 3 provider tests skip vốn có; coverage 88.56 / 84.14 / 84.47 / 89.52 %                                   |

Migration được kiểm trên cả DB trống (`migrate deploy`) lẫn DB đã có dữ liệu ở trạng thái PAY-05 (rows giữ nguyên, guard có hiệu lực, `migrate diff` không lệch). Không còn container sót lại.

Sau khi chạy gates, nhánh lỗi không thể xảy ra trong `create-payment.ts` đã được bỏ; `create-payment.ts` đạt 100 % qua `payment-create.spec.ts`.

## Evidence PAY-07/08/09 — 2026-12-10

Phạm vi (người dùng duyệt 2026-12-10): gộp PAY-07/08/09 vào một PR; success quá hạn giữ PENDING chờ PAY-13/14; tích hợp SePay (thay VNPAY) để sau, qua ADR riêng. Chưa có relay (PAY-10) nên outbox được ghi nhưng chưa publish; chưa có API simulate (PAY-11).

| Thành phần                                    | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/settlement.ts`                    | `decideSettlement`: không PENDING → no-op; event đã hủy → `FAILED EVENT_CANCELLED` không phát event; chưa tới hạn hoặc không có lịch (manual) → bỏ qua; failure → `PaymentFailed`; success với `now > expires_at` → giữ PENDING (`EXPIRED`); đúng bằng hạn không tính trễ.                                                                                                                                          |
| `src/application/settle-payment.ts`           | Port `SettlementRepository` dùng chung cho worker và PAY-11.                                                                                                                                                                                                                                                                                                                                                        |
| `src/infrastructure/settlement.repository.ts` | Một TX READ COMMITTED: `pg_advisory_xact_lock` theo event (statement riêng) → `FOR UPDATE SKIP LOCKED` → đọc tombstone → `clock_timestamp()` một lần → `finalizePayment` → chỉ khi `APPLIED` mới ghi outbox (envelope đầy đủ A17, `occurred_at` = `created_at` = decision clock, `causation_id` = `origin_message_id`, `correlation_id` của payment). Candidate đọc ngoài TX, không claim, loại payment đã quá hạn. |
| `src/messaging/mock-settlement.worker.ts`     | Poller 1 s, batch 50, mặc định SUCCESS; không chồng lượt, settle tuần tự; lỗi chỉ báo trường tĩnh (`poll-failed`, `settlement-failed` + `payment_id`); `stop()` chờ settlement đang chạy. Không dùng timer làm nguồn sự thật: restart đọc lại `settlement_due_at` đã lưu.                                                                                                                                           |
| `src/messaging/checkout-worker.ts`            | Khởi poller khi `PAYMENT_PROVIDER_MODE=mock`; dừng poller trước consumer khi shutdown.                                                                                                                                                                                                                                                                                                                              |

TDD (RED đúng lý do trước GREEN):

- `payment-settlement.spec.ts`: RED vì chưa có module → GREEN 14/14.
- `payment-settlement-db.spec.ts` (PG thật): RED vì chưa có repository → GREEN 15/15. Mutation: bỏ `lockPaymentEvent` thì test "waits for the event lock" đỏ; đã khôi phục.
- `payment-mock-settlement-worker.spec.ts`: RED vì chưa có module → GREEN 10/10.
- `payment-checkout-broker.spec.ts` (PG + RabbitMQ thật, process đã build): 2 test mới RED (hết thời gian chờ SUCCEEDED khi worker chưa có poller), 8 test cũ vẫn PASS → sau khi nối poller GREEN 10/10.

| Test case      | Bằng chứng                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-04      | DB + in-process worker: PENDING tới hạn → SUCCEEDED + đúng một `PaymentSucceeded` hợp lệ theo schema, `updated_at >= settlement_due_at`.                                                     |
| TC-PAY-05 (DB) | Settle FAILED → `PaymentFailed` có `failure_reason`; trigger HTTP thuộc PAY-11.                                                                                                              |
| TC-PAY-08      | 10 vòng hai settler (success/failure) cạnh tranh: đúng một bên thắng, đúng một row outbox khớp bên thắng.                                                                                    |
| TC-PAY-23 / 47 | Process đã build: SIGKILL trước hạn, khởi động lại, gửi lại ReservationCreated với message ID mới → settle đúng một lần, `settlement_due_at` không đổi, một outbox, không còn advisory lock. |
| Late success   | `expires_at` đã qua → giữ PENDING, không outbox, không nằm trong candidate (chờ PAY-14).                                                                                                     |
| Rollback       | Outbox insert lỗi → status quay về PENDING, không outbox.                                                                                                                                    |
| Lock           | Event lock bị giữ → settle chờ; row bị khóa → `LOCKED` ngay (SKIP LOCKED), không chờ.                                                                                                        |

| Gate (tuần tự)                                 | Kết quả                                                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `test:payment:checkout`                        | 20 suites / 289 tests PASS; coverage Payment 96.26 / 94.69 / 94.64 / 96.89 %                       |
| `test:payment:db`                              | Lần 1: 268/269, 1 FAIL ở test PAY-05 có sẵn (xem dưới). Lần 2: 18 suites / 269 tests PASS          |
| `contracts:check`, `typecheck`, `format:check` | PASS                                                                                               |
| Frontend build (`NEXT_PUBLIC_AUTH_MODE=real`)  | PASS, 11/11 trang                                                                                  |
| `test:m1`                                      | 64 suites / 530 tests PASS, 3 provider tests skip vốn có; coverage 88.87 / 84.45 / 84.89 / 89.91 % |

Giới hạn và quan sát:

- **Flake PAY-05 chưa rõ nguyên nhân:** `payment-create-db.spec.ts` › "handles the reservation unique conflict across different event locks" một lần trả Prisma `P2010` (lỗi raw query) thay vì `IMMUTABLE_RESERVATION_MISMATCH`. Code tạo payment không đổi trong đợt này. Chạy riêng kịch bản 200 lần: 200/200 đúng kỳ vọng; chạy lại cả gate: PASS. Giả thuyết vi phạm unique index không phải arbiter (`idempotency_key`) chưa được chứng minh (index `reservation_id` tạo trước). Cần theo dõi và ghi lại thông điệp gốc khi tái hiện.
- Success quá hạn nằm PENDING vô thời hạn cho tới PAY-14; Registration tự hết hạn reservation.
- Outbox chưa được publish (PAY-10, đã làm ở mục Evidence PAY-10 bên dưới); TC-PAY-24/25 (E2E Registration) và TC-PAY-37 chưa chạy.
- Nhánh FAILED của mock chỉ đi qua use case/DB; worker mặc định SUCCESS theo AC, trigger thất bại thật là PAY-11.

## Evidence PAY-10 — 2026-12-10

Phạm vi: relay outbox cho Payment theo DEC-14 (một relay active). Không đổi schema, contract hay migration. Kiểu `Publication` được export từ `contracts.ts` (chỉ là kiểu, không đổi hành vi).

| Thành phần                                | Nội dung                                                                                                                                                                                                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/infrastructure/outbox.repository.ts` | `unpublished(limit)`: một câu SELECT ngắn, `published_at IS NULL ORDER BY id`, trả snapshot (envelope, correlation, causation). `markPublished(id)`: UPDATE ngắn `WHERE published_at IS NULL`, không dời `published_at` đã có. Không giữ transaction hay lock khi chờ broker.                  |
| `src/messaging/confirm-publisher.ts`      | Publish trên confirm channel; broker gửi `basic.return` trước `basic.ack` nên message bị return lúc confirm tới là `UNROUTABLE`. Nack, mất kênh hoặc quá 10 s không có confirm → lỗi, không mark.                                                                                              |
| `src/messaging/outbox.worker.ts`          | Quét 500 ms, batch 100, tuần tự theo id. `ROUTED` → mark. `UNROUTABLE`, lỗi publish hoặc lỗi mark → dừng lượt để giữ thứ tự, lượt sau gửi lại đúng `event_id`. Envelope sai contract → báo `invalid-event`, để nguyên cho vận hành, không chặn row sau. Chỉ báo trường tĩnh, không in lỗi/URL. |
| `src/messaging/checkout-worker.ts`        | Mở confirm channel riêng cho relay; mất kênh này cũng fail-closed. Shutdown: dừng poller → relay (chờ confirm đang bay) → consumer → kênh relay → kênh chính.                                                                                                                                  |

TDD (RED đúng lý do trước GREEN):

- `payment-outbox-db.spec.ts` (PG thật): RED vì chưa có repository → GREEN 7/7.
- `payment-outbox-relay.spec.ts`: RED vì chưa có module → GREEN 10/10.
- `payment-outbox-broker.spec.ts` (PG + RabbitMQ thật): RED vì chưa có `confirm-publisher` → GREEN 6/6. Mutation: luôn trả `ROUTED` (bỏ nhận diện return) thì ca unroutable đỏ; đã khôi phục.
- `payment-checkout-broker.spec.ts`: test mới RED (không có message nào ra RabbitMQ khi worker chưa có relay) → GREEN; cả file 11/11, chạy 2 lần.
- `payment-checkout-worker.spec.ts`: bổ sung assertion relay (khởi động, thứ tự shutdown, lỗi kênh relay khi startup, mất kênh relay, log lỗi relay) → 16/16; không nới assertion cũ.

| Test case    | Bằng chứng                                                                                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-19    | Relay chạy trên connection bị mất do restart broker, settle commit sau đó → `publish-failed`, row vẫn chưa publish.                                                                                                                    |
| TC-PAY-20    | Relay mới trên connection mới → queue durable nhận đúng `event_id`, row được mark.                                                                                                                                                     |
| TC-PAY-39    | Mark bị chặn sau confirm (CHECK constraint tạm) → `mark-failed`, gỡ chặn → gửi lại cùng `event_id` và cùng bytes, rồi mark. Mô phỏng trạng thái "đã confirm, chưa mark"; chưa kill process thật đúng khoảnh khắc đó.                   |
| TC-PAY-42    | `PaymentSucceeded` không có queue → `unroutable`, không mark; có queue thì gửi lại cùng `event_id`. `RefundCompleted` không có consumer vẫn được mark (mandatory=false). Nack/timeout/lỗi kênh → không mark (unit + broker-down thật). |
| E2E process  | Worker thật: ReservationCreated → settle mock → `PaymentSucceeded` tới RabbitMQ với bytes = payload outbox, `messageId`, `correlationId`, `causation_id` đúng, rồi `published_at` được ghi.                                            |
| Không giữ TX | Sau khi relay xong, không có session `idle in transaction`.                                                                                                                                                                            |
| TC-PAY-46    | Một phần: `stop()` chờ confirm đang bay và không quét thêm. Chính sách rollout không chồng relay là quy tắc vận hành (DEC-14), test không chứng minh được.                                                                             |

| Gate (tuần tự)                                 | Kết quả                                                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `test:payment:checkout`                        | 23 suites / 316 tests PASS; coverage Payment 96.34 / 94.15 / 94.65 / 97.01 %                       |
| `test:payment:db`                              | 20 suites / 289 tests PASS                                                                         |
| `contracts:check`, `typecheck`, `format:check` | PASS                                                                                               |
| Frontend build (`NEXT_PUBLIC_AUTH_MODE=real`)  | PASS                                                                                               |
| `test:m1`                                      | 67 suites / 557 tests PASS, 3 provider tests skip vốn có; coverage 89.17 / 84.66 / 85.23 / 90.22 % |

Giới hạn và quan sát:

- Lượt chạy đầu `test:payment:checkout` đỏ 7 test ở `payment-checkout-worker.spec.ts` vì fake connection chưa có `createConfirmChannel`; đã bổ sung fake và assertion cho relay, không nới assertion cũ.
- Một lần chạy lẻ `payment-checkout-broker.spec.ts` đỏ vì `dist/` bị build lại từ nhánh khác (`feature/payment`, chưa có poller PAY-07) khi push nhánh ADR. Sau khi build lại: 11/11 hai lần, ca kill/restart 3/3. Các runner chính thức luôn build trước khi chạy.
- `PaymentSucceeded`/`PaymentFailed` không có queue Registration bind trong môi trường test sẽ nằm chưa publish và được báo `unroutable` mỗi lượt quét cho tới khi consumer khai báo queue; đúng contract (mandatory=true), nhưng log sẽ lặp.
- Relay không có backoff riêng: lỗi kéo dài lặp lại mỗi 500 ms. Chưa có metric/alert cho tuổi row chưa publish.

## Evidence PAY-11 — 2026-12-10

Phạm vi: `POST /internal/payments/{paymentId}/simulate` theo OpenAPI đã đóng băng và DEC-05. Không đổi contract, schema hay migration. Theo quyết định của người dùng ngày 2026-12-10, success quá hạn chưa tự hoàn tiền: endpoint trả 409 và payment giữ PENDING cho tới PAY-14. Đây là khác biệt có chủ ý so với dòng catalog "ghi `refunds` nếu `now > expires_at`".

| Thành phần                                    | Nội dung                                                                                                                                                                                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/simulate-signature.ts`            | HMAC-SHA256 trên `${timestamp}.${paymentId}.${outcome}`; đúng một header mỗi loại; timestamp 1..12 chữ số, lệch tối đa 300 s; `sha256=` + 64 hex thường; secret ≥ 32 byte; so sánh `timingSafeEqual` sau khi đã kiểm định dạng.        |
| `src/domain/settlement.ts`                    | Thêm trigger `SCHEDULED` (mặc định, chờ `settlement_due_at`) và `MANUAL` (bỏ qua lịch). Mọi rule khác giữ nguyên: đã chốt, event đã hủy, success quá hạn.                                                                              |
| `src/infrastructure/settlement.repository.ts` | `findEventId` (event_id bất biến nên đọc trước lock). `MANUAL` dùng `FOR UPDATE` chờ row thay cho `SKIP LOCKED`, nên luôn có câu trả lời cuối. Ghi `provider_reference = MOCK-<payment_id>` cùng lúc chốt; event đã hủy thì không ghi. |
| `src/application/simulate-payment.ts`         | `SUCCESS` → SUCCEEDED, `FAILURE` → FAILED `MOCK_DECLINED`; `ALREADY_FINAL`/`EXPIRED`/`CANCELLED` → conflict; `LOCKED`/`NOT_DUE` coi là lỗi lập trình.                                                                                  |
| `src/api/simulate.controller.ts`              | Thứ tự kiểm: header/cửa sổ thời gian (401) → body/path (400) → chữ ký (401) → 404/409/200. Không tiết lộ payment có tồn tại hay không trước khi xác thực. Lỗi dùng `ErrorResponse` chung với `request_id`.                             |
| `src/app.ts`                                  | Đăng ký controller; app tự tạo và đóng Prisma client nếu không được truyền repository.                                                                                                                                                 |

TDD (RED đúng lý do trước GREEN):

- `payment-settlement.spec.ts` (thêm 5 test trigger): RED vì chưa có trigger → GREEN.
- `payment-simulate-hmac.spec.ts`: RED vì chưa có module → GREEN 19/19.
- `payment-simulate-db.spec.ts` (PG thật): RED vì thiếu `findEventId`, chưa ghi `provider_reference`, còn `SKIP LOCKED` → GREEN 9/9 (thêm ca event đã hủy: RED vì gán nhầm reference → GREEN).
- `payment-simulate-http.spec.ts` (Nest app + PG thật, response đối chiếu schema OpenAPI bằng Ajv): RED vì chưa có route → GREEN 22/22.
- `payment-simulate.spec.ts`: 8 test cho mapping của use case (thêm sau gate lần 1 để phủ hai nhánh còn thiếu).
- `payment-simulate-exposure.spec.ts`: test bảo vệ, PASS ngay vì Gateway vốn không có route payment; không phải chu trình RED/GREEN.
- Mutation: bỏ so sánh chữ ký → 4 test HTTP đỏ; cho MANUAL dùng `SKIP LOCKED` → 2 test DB đỏ. Đã khôi phục cả hai.

| Test case | Bằng chứng                                                                                                                                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-05 | `SUCCESS` → 200 đúng schema, `provider_reference = MOCK-<id>`, một `PaymentSucceeded`, `X-Request-Id` được giữ.                                                                                                            |
| TC-PAY-06 | `FAILURE` → 200, `failure_reason = MOCK_DECLINED`, một `PaymentFailed`.                                                                                                                                                    |
| TC-PAY-07 | Gọi lần hai (cả hai outcome) → 409 `CONFLICT`, trạng thái và outbox không đổi (BR-PAY-03).                                                                                                                                 |
| TC-PAY-08 | 10 vòng simulate cạnh tranh với settle của worker: đúng một bên thắng, đúng một outbox khớp bên thắng; bên thua nhận 409 hoặc `ALREADY_FINAL`/`LOCKED`. Ở tầng repository thêm 10 vòng nữa.                                |
| TC-PAY-34 | 401 khi thiếu header, thiếu chữ ký, sai secret, ký cho outcome khác, ký cho payment khác, timestamp quá 300 s, header chữ ký bị lặp; xác thực trước khi lộ 404. Không đổi dữ liệu.                                         |
| 400       | Outcome lạ, chữ thường, thừa thuộc tính, thiếu outcome, body là mảng, JSON hỏng, path không phải UUID.                                                                                                                     |
| Khác      | Success quá hạn → 409, giữ PENDING; event đã hủy → 409, payment FAILED `EVENT_CANCELLED`, không outbox, không reference. Gateway trả 404 cho mọi đường dẫn simulate; không contract Gateway nào có path simulate/internal. |

| Gate (tuần tự)                                 | Kết quả                                                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `test:payment:checkout`                        | 28 suites / 381 tests PASS; coverage Payment 96.72 / 95.03 / 95.03 / 97.32 %                       |
| `test:payment:db`                              | 25 suites / 354 tests PASS                                                                         |
| `contracts:check`, `typecheck`, `format:check` | PASS                                                                                               |
| Frontend build (`NEXT_PUBLIC_AUTH_MODE=real`)  | PASS                                                                                               |
| `test:m1`                                      | 71 suites / 614 tests PASS, 3 provider tests skip vốn có; coverage 89.35 / 85.00 / 85.50 / 90.36 % |

Giới hạn và quan sát:

- `test:m1` chạy trước khi thêm `payment-simulate.spec.ts` (unit thuần, chỉ nằm trong hai runner Payment); hai runner Payment đã chạy lại sau khi thêm.
- Mock worker giờ cũng ghi `provider_reference = MOCK-<payment_id>` khi chốt (trước đây để NULL).
- Chống replay chỉ dựa vào cửa sổ 300 s và bất biến trạng thái chốt (DEC-05); không có nonce.
- Typecheck ban đầu lỗi vì `SettlementRepository` thêm `findEventId`: poller được thu hẹp kiểu về `dueCandidates`/`settle`, fake trong `payment-mock-settlement-worker.spec.ts` đổi khai báo kiểu tương ứng; không đổi assertion.

## Evidence PAY-12 — 2026-12-10

Phạm vi: `GET /internal/payments/{paymentId}` (`PaymentDetail`) và `GET /internal/payments/by-reservation/{reservationId}` (`PaymentSummary`) theo OpenAPI đã đóng băng. Không đổi contract, schema hay migration.

| Thành phần                                 | Nội dung                                                                                                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/application/lookup-payment.ts`        | Kiểu `PaymentRecord` (giá trị đã ở dạng wire) và cổng `PaymentLookupRepository`.                                                                                                                     |
| `src/infrastructure/payment.repository.ts` | `PostgresPaymentLookup`: một câu `SELECT` duy nhất, không transaction, không lock. `refunded_amount` chỉ cộng refund `SUCCEEDED`, làm tròn 2 chữ số. Timestamp định dạng UTC có mili giây trong SQL. |
| `src/api/payments.controller.ts`           | Kiểm UUID (không phân biệt hoa thường, chuẩn hóa về chữ thường) → 400 trước khi đọc DB; không có record → 404; trả đúng các trường của DTO, không lộ `failure_reason`, `user_id`, `correlation_id`.  |
| `src/app.ts`                               | Đăng ký controller; tham số thứ tư `lookups` để test truyền repository giả; app tự tạo Prisma client khi thiếu một trong hai repository.                                                             |

TDD (RED đúng lý do trước GREEN):

- `payment-lookup-http.spec.ts` (Nest app + PG thật, response đối chiếu schema OpenAPI bằng Ajv): RED vì chưa có route (404 thay vì 200/400, message "Request rejected") → GREEN 18/18.
- `payment-lookup.spec.ts` (repository giả): RED vì chưa có route → GREEN 5/5; gồm 500 đã làm sạch khi repository lỗi.
- `payment-bootstrap.spec.ts`: sửa có chủ đích test "does not register business endpoints" vì PAY-12 đăng ký GET; vẫn kiểm `POST /internal/payments`, `GET /internal/payments`, `DELETE` trả 404 và UUID sai trả 400 mà không chạm DB.
- `payment-simulate-exposure.spec.ts`: thêm 5 ca GET tra cứu qua Gateway → 404 (test bảo vệ, PASS ngay).
- Mutation: bỏ điều kiện `status = 'SUCCEEDED'` của refund → 1 test DB đỏ; bỏ chuẩn hóa chữ thường → 1 test controller đỏ. Đã khôi phục cả hai.

| Test case | Bằng chứng                                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-29 | UUID hợp lệ nhưng không có record → 404 `NOT_FOUND` "Payment not found" cho cả hai GET; id payment dùng trên đường reservation (và ngược lại) cũng 404.        |
| 200       | DTO chính xác (toEqual + Ajv `additionalProperties: false`) cho PENDING, SUCCEEDED có reference, FAILED; `refunded_amount` = 30.00 + 20.50 (bỏ refund FAILED). |
| 400       | 8 dạng UUID sai (thiếu/thừa ký tự, không gạch, ngoặc nhọn, ký tự ngoài hex, khoảng trắng, chuỗi SQL) trên cả hai GET; DB không đổi.                            |
| Read-only | Snapshot mọi bảng trước/sau 9 lần tra cứu (200 và 404) bằng nhau; 10 GET song song không để lại phiên `idle in transaction`.                                   |

| Gate (tuần tự)                                 | Kết quả                                                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `test:payment:checkout`                        | 30 suites / 409 tests PASS; coverage Payment 96.86 / 95.16 / 95.33 / 97.43 %                       |
| `test:payment:db`                              | 27 suites / 382 tests PASS                                                                         |
| `contracts:check`, `typecheck`, `format:check` | PASS                                                                                               |
| Frontend build (`NEXT_PUBLIC_AUTH_MODE=real`)  | PASS                                                                                               |
| `test:m1`                                      | 74 suites / 650 tests PASS, 3 provider tests skip vốn có; coverage 89.54 / 85.20 / 85.73 / 90.53 % |

Giới hạn và quan sát:

- Timestamp trả về độ chính xác mili giây (PostgreSQL lưu micro giây), cùng quy ước với envelope outbox.
- Endpoint không có xác thực riêng: chỉ nằm trong mạng nội bộ và Gateway không route (BR-PAY-08), đúng contract.

## Evidence PAY-13 — 2026-12-11

Phạm vi: nghiệp vụ hoàn tiền (domain + repository). Người dùng duyệt tách PAY-13 khỏi PAY-16: chưa có endpoint `POST /internal/payments/{id}/refund` và chưa gọi Identity (RBAC phải chạy **trước** khi mở TX, thuộc PAY-16). Reason mặc định khi ops không truyền: `OPS_REFUND` (DEC-16, người dùng duyệt). Không đổi contract, `schema.prisma` hay migration; không thêm Idempotency-Key (DEC-15) hay trạng thái `REFUNDED`.

| Thành phần                                | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/refund.ts`                    | Thuần, không import framework/ORM. `validateRefundRequest`: amount qua `parseMoney` (bigint), phải > 0; reason 1..300 code point, không ký tự NUL, mặc định `OPS_REFUND`. `decideRefund`: chỉ `SUCCEEDED`; không truyền amount → toàn bộ phần còn lại; vượt → `REFUND_EXCEEDS_REMAINING`; hết tiền → `NOTHING_TO_REFUND`.                                                                                                                                                       |
| `src/application/refund-payment.ts`       | `RefundCommand`, `RefundResult` (`REFUNDED`/`REJECTED`/`NOT_FOUND`), cổng `RefundRepository`; `refundPayment` kiểm request và actor UUID (null cho refund tự động PAY-14/15) trước khi gọi repository.                                                                                                                                                                                                                                                                          |
| `src/infrastructure/refund.repository.ts` | `PostgresRefundRepository`: đọc `event_id` (bất biến) ngoài TX → TX READ COMMITTED: event advisory lock (DEC-13) → `SELECT ... FOR UPDATE` payment → `SUM` refund `SUCCEEDED` → `decideRefund` → `clock_timestamp()` một lần (DEC-21) → INSERT `refunds` + UPDATE `payments.updated_at` + outbox `RefundCompleted` (`aggregate_type` `refund`, `aggregate_id` = refund_id, `causation_id` NULL vì là lệnh HTTP, DEC-17). Bị từ chối thì không ghi gì. Không HTTP/AMQP trong TX. |

TDD (RED đúng lý do trước GREEN):

- RED 1: hai spec mới fail vì chưa có module.
- RED 2 (skeleton biên dịch được, chưa có hành vi): 38/44 fail đúng assertion (ví dụ "expected REFUNDED, got NOT_FOUND"); 6 pass chỉ vì trùng giá trị mặc định của skeleton (NOT_FOUND, PAYMENT_NOT_SUCCEEDED).
- GREEN: `payment-refund.spec.ts` 30/30, `payment-refund-db.spec.ts` 14/14 (PG thật).
- Mutation (đã khôi phục cả bốn): bỏ event lock → test DEC-13 đỏ; bỏ event lock + `FOR UPDATE` → TC-16, TC-44 race, DEC-13 đỏ; cộng cả refund FAILED → test "ignores FAILED refunds" đỏ; `<=` thành `<` → test "equal to the remaining" đỏ.

| Test case | Bằng chứng                                                                                                                                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-13 | Payment 100.00 refund 30.00: một dòng `refunds` SUCCEEDED đúng amount/reason/actor; một `RefundCompleted` hợp lệ `validatePaymentEvent`, envelope đúng từng trường; `created_at` refund = `occurred_at`; payment giữ SUCCEEDED, `updated_at` tăng; `refunded_amount` tra cứu = 30.00. |
| TC-PAY-14 | Còn 70.00, xin 71.00 → `REFUND_EXCEEDS_REMAINING`; `refunds`, outbox, payment không đổi.                                                                                                                                                                                              |
| TC-PAY-16 | Hai phiên song song 70.00 + 70.00, 10 vòng: đúng một REFUNDED, tổng 70.00, một outbox.                                                                                                                                                                                                |
| TC-PAY-44 | Không truyền amount sau 30.00 → 70.00, tổng 100.00; tiếp tục → `NOTHING_TO_REFUND` / `REFUND_EXCEEDS_REMAINING`. Race toàn phần (không actor) + 30.00, 10 vòng: tổng luôn 100.00, số outbox = số refund thành công.                                                                   |
| TC-PAY-48 | CHECK tạm chặn `RefundCompleted` và trigger tạm chặn UPDATE payment: cả hai rollback toàn bộ (không refund, không outbox, payment y nguyên); chạy lại thành công.                                                                                                                     |
| TC-PAY-40 | Chưa áp dụng: thuộc HTTP (PAY-16). Giới hạn DEC-15 giữ nguyên, không có intent key.                                                                                                                                                                                                   |
| Khác      | Payment PENDING/FAILED → `PAYMENT_NOT_SUCCEEDED`, không ghi; refund FAILED không tính; id lạ/sai định dạng → NOT_FOUND; id chữ hoa được chuẩn hóa; refund chờ event lock và thấy refund đã commit trong lúc chờ; sau mỗi test không còn phiên `idle in transaction`.                  |

| Gate (tuần tự)                                                     | Kết quả                                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `test:payment:checkout`                                            | 32 suites / 453 tests PASS; coverage Payment 96.89 / 95.19 / 95.59 / 97.40 %                       |
| `test:payment:db`                                                  | 29 suites / 426 tests PASS                                                                         |
| `contracts:check`, `typecheck`, `format:check`, `git diff --check` | PASS                                                                                               |
| Frontend build (`NEXT_PUBLIC_AUTH_MODE=real`)                      | PASS                                                                                               |
| `test:m1`                                                          | 76 suites / 694 tests PASS, 3 provider tests skip vốn có; coverage 89.72 / 85.45 / 85.96 / 90.70 % |

Giới hạn và quan sát:

- `payments.updated_at` do trigger `payment_touch_updated_at` gán `clock_timestamp()` lúc UPDATE, nên muộn hơn mốc quyết định vài micro giây; `refunds.created_at` và `occurred_at` dùng đúng mốc đã đọc.
- Mock provider: refund luôn SUCCEEDED ngay. SePay không có API refund (ADR-0012); cách ghi refund chờ ops xác nhận sẽ xét khi tích hợp SePay.
- Chưa có HTTP, RBAC, 401/403/502 (PAY-16), late success (PAY-14), hủy event (PAY-15).

## Evidence PAY-14 — 2026-12-11

Phạm vi: success sau hạn giữ chỗ (BR-PAY-04). Người dùng duyệt: simulate SUCCESS trễ trả **200 SUCCEEDED**; mock poller lấy cả payment đã quá hạn để chốt late success; reason refund tự động là `LATE_SUCCESS`. Không đổi contract, `schema.prisma` hay migration.

| Thành phần                                                              | Nội dung                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/settlement.ts`                                              | `decision_time > expires_at` (strict) với success → `LATE_SUCCESS` (`refundReason` `LATE_SUCCESS`); bằng đúng hạn vẫn là success thường; failure trễ vẫn `PaymentFailed`; hủy event vẫn thắng. Bỏ `SKIP EXPIRED`.                                                |
| `src/infrastructure/refund.repository.ts`                               | Tách `refundLockedPayment` (SUM, quyết định, INSERT refund, `updated_at`, `RefundCompleted`) dùng chung cho refund ops (PAY-13) và refund tự động; nhận mốc thời gian đã đọc và `causation_id`.                                                                  |
| `src/infrastructure/settlement.repository.ts`                           | Nhánh late: `finalizePayment` SUCCEEDED (có `MOCK-<id>`) → refund toàn phần trong cùng TX, `actor_user_id` NULL, `causation_id` = `origin_message_id`; không có `PaymentSucceeded`. `dueCandidates` không còn lọc payment quá hạn. Kết quả mới `LATE_SUCCEEDED`. |
| `src/application/simulate-payment.ts`, `src/api/simulate.controller.ts` | `LATE_SUCCEEDED` → 200 `SUCCEEDED`; bỏ conflict `EXPIRED`.                                                                                                                                                                                                       |

TDD (RED đúng lý do trước GREEN):

- Sửa **có chủ đích** các test PAY-07/11 đang khẳng định hành vi tạm "giữ PENDING / EXPIRED / 409": domain (2 chỗ), settlement DB, simulate DB, simulate unit, simulate HTTP (test 409 cũ được thay bằng test 200 chặt hơn: kiểm state, dòng refund, outbox, lần gọi lại 409), và danh sách `dueCandidates` (nay có payment quá hạn).
- RED: 11 fail đúng assertion (ví dụ `Expected "LATE_SUCCEEDED"`, `Expected 200`, `Unexpected manual settlement result`) → GREEN 134/134 trên 8 spec liên quan.
- Mutation (đã khôi phục cả năm): `>` thành `>=` → TC-32 đỏ; refund 0.01 thay vì toàn phần → 3 test đỏ; dùng `now()` (đầu TX) thay `clock_timestamp()` → TC-36 đỏ; lọc lại payment quá hạn → test candidate đỏ; bỏ `causation_id` → TC-09 đỏ.
- Hồi quy phát hiện ở gate lượt 1: `payment-checkout-broker.spec.ts` › quarantine. Fixture `ReservationCreated` có `expires_at` ở quá khứ, nay poller (delay 5 s) chốt late success trong cửa sổ retry ~31 s. Sửa: test đó chạy worker với `PAYMENT_MOCK_DELAY_SECONDS=90` để chỉ quan sát consumer; assertion snapshot giữ nguyên. Lượt 2 PASS.

| Test case    | Bằng chứng                                                                                                                                                                                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-09    | Payment 150000.00 quá hạn, settle success → `LATE_SUCCEEDED`; payment SUCCEEDED + `MOCK-<id>`; một refund 150000.00 `LATE_SUCCESS`, actor NULL; đúng một outbox `RefundCompleted` hợp lệ schema, `causation_id` = `origin_message_id`, `occurred_at` = `created_at` refund; không có `PaymentSucceeded`. |
| TC-PAY-32    | Domain: `now == expires_at` → success thường với `PaymentSucceeded` (strict >).                                                                                                                                                                                                                          |
| TC-PAY-36    | Payment còn 400 ms, settler chờ event lock 900 ms → lấy mốc sau lock → `LATE_SUCCEEDED`, refund 100.00.                                                                                                                                                                                                  |
| Retry / race | Settle lại → `ALREADY_FINAL`, vẫn một refund, một outbox; hai settler MANUAL song song 10 vòng → đúng một `LATE_SUCCEEDED`.                                                                                                                                                                              |
| TC-PAY-48    | CHECK tạm chặn `RefundCompleted` → rollback cả status (PENDING), refund và outbox; chạy lại thành công.                                                                                                                                                                                                  |
| HTTP         | Simulate SUCCESS trễ → 200 `{status:"SUCCEEDED", provider_reference}` khớp OpenAPI; gọi lại → 409. Simulate FAILURE trễ vẫn FAILED.                                                                                                                                                                      |

| Gate (tuần tự, lượt 2)                                             | Kết quả                                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `test:payment:checkout`                                            | 32 suites / 460 tests PASS; coverage Payment 96.70 / 94.80 / 95.62 / 97.31 %                       |
| `test:payment:db`                                                  | 29 suites / 433 tests PASS                                                                         |
| `contracts:check`, `typecheck`, `format:check`, `git diff --check` | PASS                                                                                               |
| Frontend build (`NEXT_PUBLIC_AUTH_MODE=real`)                      | PASS                                                                                               |
| `test:m1`                                                          | 76 suites / 701 tests PASS, 3 provider tests skip vốn có; coverage 89.70 / 85.39 / 85.98 / 90.71 % |

Giới hạn và quan sát:

- Lượt 1 đỏ ở test quarantine (đã nêu ở trên); không có lỗi nào khác.
- Registration nhận `RefundCompleted` không có consumer MUST (publish `mandatory:false`); Registration tự hết hạn giữ chỗ, không gọi Registration từ Payment.
- `payments.updated_at` do trigger gán `clock_timestamp()`, muộn hơn mốc quyết định vài micro giây (như PAY-13).

## Evidence PAY-15 — 2026-12-11

Phạm vi: consume `EventCancelled` (BR-PAY-05/06, BR-ASY-02/05, DEC-19). Người dùng duyệt: consumer chạy **trong checkout worker hiện có, trên channel riêng**; `EventCancelled` có organization **khác tombstone đã lưu** (hoặc khác organization của payment của event) → từ chối, retry 1s/5s/25s rồi vào DLQ. Không đổi contract, `schema.prisma` hay migration.

| Thành phần                                      | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/domain/cancellation.ts`                    | `PENDING` → `FAIL`; `SUCCEEDED` → `REFUND_REMAINING`; còn lại → `NONE`. Reason ngắn `EVENT_CANCELLED`.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/application/cancel-event-payments.ts`      | Handler kiểm envelope theo contract, `event_type`, message ID = `event_id`; chuẩn hóa UUID chữ thường; lỗi → consumer retry/DLQ.                                                                                                                                                                                                                                                                                                                                                                             |
| `src/infrastructure/cancellation.repository.ts` | Một TX READ COMMITTED: event lock → `processed_messages` (trùng → `DUPLICATE`) → tombstone `ON CONFLICT DO NOTHING` (giữ reason đầy đủ và `cancelled_at` = `occurred_at` của tin đầu) → kiểm organization → `SELECT … FOR UPDATE` mọi payment của event (snapshot mới sau khi chờ lock) → `clock_timestamp()` một lần → PENDING `finalizePayment` FAILED `EVENT_CANCELLED` (không outbox), SUCCEEDED `refundLockedPayment` phần còn lại (reason `EVENT_CANCELLED`, actor NULL, `causation_id` = message ID). |
| `src/messaging/checkout-worker.ts`              | Channel + consumer `payment.event-cancelled` thứ hai; fail-closed khi mất transport; dừng theo thứ tự relay → drain checkout → drain cancel → đóng channel → connection → DB.                                                                                                                                                                                                                                                                                                                                |

TDD (RED đúng lý do trước GREEN):

- RED: 39 fail đúng lý do (skeleton trả `DUPLICATE`/`NONE`, handler không gọi repository, worker chưa có consumer thứ hai, broker timeout vì không ai consume). Hai lỗi của chính test được sửa trước khi chốt RED (kiểu tham số `$2` trong fixture SQL; mock `createChannel` cho case "channel").
- Test worker unit được mở rộng **có chủ đích**: thêm channel/subscription hủy sự kiện vào thứ tự dừng và các case khởi động lỗi; không bỏ assertion cũ.
- GREEN: 121/121 trên 7 spec (gồm settle/refund/create DB).
- Mutation (đã khôi phục cả bảy): khóa event sau khi SELECT payment → TC-35 đỏ; bỏ dedupe → TC-12 đỏ; refund toàn bộ thay vì phần còn lại → 3 test đỏ; bỏ `causation_id` → TC-10 đỏ; bỏ kiểm tombstone → ban đầu **sống sót** (test lệch org có payment nên kiểm theo payment chặn thay), đã thêm test "event chưa có payment" và bắt được; bỏ kiểm org của payment → đỏ; ghi đè tombstone → đỏ.

| Test case     | Bằng chứng                                                                                                                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-10     | SUCCEEDED 150000.00 → một refund 150000.00 `EVENT_CANCELLED`, actor NULL; `RefundCompleted` hợp lệ schema, `causation_id` = message ID, `correlation_id` của payment; payment vẫn SUCCEEDED.                                  |
| TC-PAY-11     | PENDING → FAILED `EVENT_CANCELLED`, không provider reference, không outbox.                                                                                                                                                   |
| TC-PAY-12     | Cùng message lần hai → `DUPLICATE`, không refund/outbox thêm; message mới cùng event/org → áp dụng lại, không đổi gì, tombstone giữ bản đầu.                                                                                  |
| TC-PAY-27     | Settle trước rồi hủy → `PaymentSucceeded` + refund 100.00; hủy trước rồi settle → `ALREADY_FINAL`, không thu tiền; song song 10 vòng luôn một trong hai kết quả đó.                                                           |
| TC-PAY-31     | Hủy trước, `ReservationCreated` đến sau → payment FAILED `EVENT_CANCELLED`, không due, không outbox.                                                                                                                          |
| TC-PAY-35     | Session khác giữ event lock và tạo PENDING chưa commit; hủy chờ lock, sau commit thấy và FAILED payment đó.                                                                                                                   |
| TC-PAY-43     | Reason 300 ký tự (có dấu) giữ nguyên ở tombstone; payment chỉ có `EVENT_CANCELLED`.                                                                                                                                           |
| TC-PAY-44     | Đã refund 30.00 → hủy refund 70.00, tổng 100.00; refund ops 30.00 song song với hủy 10 vòng: tổng luôn 100.00, số outbox = số refund.                                                                                         |
| TC-PAY-48     | CHECK tạm chặn `RefundCompleted` → rollback tombstone, marker, PENDING và refund; gửi lại thành công.                                                                                                                         |
| Nhiều payment | 2 PENDING + 2 SUCCEEDED + 1 FAILED → `{failed:2, refunded:2}`, một mốc thời gian chung; event khác không bị đụng.                                                                                                             |
| Broker        | RabbitMQ thật: PENDING FAILED, SUCCEEDED hoàn 300000.00, message được ACK, gửi lại trùng không đổi gì; organization mâu thuẫn → `payment.event-cancelled.dlq` (x-death `rejected`) sau 4 lần, marker và tombstone giữ nguyên. |

| Gate (tuần tự, lượt 1)                                             | Kết quả                                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `test:payment:checkout`                                            | 34 suites / 501 tests PASS; coverage Payment 96.83 / 94.89 / 95.90 / 97.39 %                       |
| `test:payment:db`                                                  | 31 suites / 472 tests PASS                                                                         |
| `contracts:check`, `typecheck`, `format:check`, `git diff --check` | PASS                                                                                               |
| Frontend build (`NEXT_PUBLIC_AUTH_MODE=real`)                      | PASS                                                                                               |
| `test:m1`                                                          | 78 suites / 742 tests PASS, 3 provider tests skip vốn có; coverage 89.88 / 85.55 / 86.25 / 90.88 % |

Giới hạn và quan sát:

- DEC-19: xử lý cả event trong một TX (timeout mặc định của Prisma interactive TX). Chưa đo volume/lock duration; chưa tuyên bố hỗ trợ event có số payment không giới hạn.
- `payments.updated_at` do trigger gán `clock_timestamp()`.

## Evidence PAY-17 — 2026-12-11

Phạm vi: retry, DLQ và idempotency (BR-ASY-02..04). Người dùng duyệt: **thêm script replay DLQ** (không chỉ runbook); message hỏng vĩnh viễn **vẫn retry đủ 1s/5s/25s** rồi mới vào DLQ (đúng BR-ASY-03). Không đổi contract, `schema.prisma` hay migration.

Rà soát cái đã có (không sửa): consumer retry trong tiến trình 1s/5s/25s, 4 lần rồi `nack(message,false,false)`; prefetch 1, manual ACK sau khi handler resolve (PAY-04); dedupe `processed_messages` cùng TX với domain cho `ReservationCreated` (PAY-05) và `EventCancelled` (PAY-15); TC-02/12/41/48 đã có bằng chứng ở các Evidence trước.

| Thành phần                                                                | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/messaging/dlq-replay.ts`                                             | `replayDeadLetters`: kiểm queue thuộc catalog Payment và count 1..100; lấy từng message `<queue>.dlq` (`noAck:false`); route theo `properties.type` chỉ khi event đó bind vào queue; publish lại exchange/routing key gốc, cùng `messageId`, `type`, `timestamp`, `correlationId`, header (bỏ `x-death*`), `persistent`, `mandatory`; dùng `confirmPublisher` (PAY-10); ACK dead letter chỉ khi `ROUTED`. Dừng `UNREPLAYABLE` / `UNROUTABLE` / `NOT_CONFIRMED` và để message lại DLQ (đóng channel trả nó về). `parseReplayArgs`: `--queue` bắt buộc, `--count` mặc định 1. |
| `src/messaging/dlq-replay.main.ts`, `npm run dlq:replay -w @lamu/payment` | CLI chỉ cần `RABBITMQ_URL`; in JSON báo cáo, không in URL; exit 1 khi dừng vì lỗi hoặc tham số sai (`{"error":"UNKNOWN_QUEUE"}`…).                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `tests/payment-no-requeue.spec.ts`                                        | Guard hồi quy: trong `src/` chỉ có một `nack`, ở consumer, với `(message,false,false)`; không `requeue: true`, không `.reject(`.                                                                                                                                                                                                                                                                                                                                                                                                                                            |

TDD:

- RED: 32 fail đúng lý do (skeleton trả `EMPTY`, parser không kiểm gì, CLI exit 0). 3 test PASS ngay vì là guard cho hành vi đã có: TC-38 cho queue hủy sự kiện và hai test no-requeue.
- GREEN: 62/62 trên 6 spec (gồm consumer, broker, outbox relay).
- Mutation (đã khôi phục): ACK trước confirm → 5 test đỏ; giữ header `x-death` → đỏ; publish vào default exchange → 2 đỏ; ACK cả khi unroutable → đỏ; đổi `message_id` → đỏ; consumer `nack(...,true)` → 2 đỏ (guard + consumer spec); bỏ kiểm binding của queue → đỏ. Mutation bỏ dedupe của `EventCancelled` **sống sót** trước test TC-38: hủy sự kiện idempotent theo trạng thái nên chạy lại không đổi gì (mutant tương đương cho kịch bản này); dedupe đã bị bắt bởi TC-12 ở PAY-15.

| Test case      | Bằng chứng                                                                                                                                                                                                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-21      | RabbitMQ + PG thật: trigger tạm làm insert `payments` (hoặc `cancelled_events`) lỗi → 4 lần thử rồi vào `<queue>.dlq`, không marker, không payment.                                                                                                                                                              |
| TC-PAY-22      | Gỡ lỗi → CLI replay `{replayed:1, stopped:"EMPTY", message_ids:[event_id]}` → đúng một payment và một marker cùng ID, queue và DLQ rỗng; đưa lại chính message đã xử lý vào DLQ và replay lần nữa → vẫn một payment, một marker. Với `EventCancelled`: replay → payment FAILED `EVENT_CANCELLED`, một tombstone. |
| TC-PAY-38      | Queue hủy sự kiện: handler commit rồi mất kết quả trước ACK → lần giao lại không tạo refund/outbox thứ hai (một refund, một `RefundCompleted`), DLQ rỗng. Checkout đã có ở PAY-05.                                                                                                                               |
| Replay an toàn | Dead letter có `type` lạ → CLI exit 1 `UNREPLAYABLE`, message vẫn ở DLQ; queue lạ → exit 1 `{"error":"UNKNOWN_QUEUE"}`; output không chứa URL broker.                                                                                                                                                            |

Gates (2026-12-11, chạy tuần tự, đều exit 0): `test:payment:checkout` 37 suites / 536 test (coverage Payment 95.19/92.87/95.65/95.64; `dlq-replay.ts` 100/97.29/100/100); `test:payment:db` 33 / 502; `contracts:check`; `typecheck`; `format:check`; `git diff --check`; frontend build `NEXT_PUBLIC_AUTH_MODE=real`; `test:m1` 81 suites / 777 pass, 3 skipped có từ trước (coverage 89.55/85.23/86.38/90.49). `dlq-replay.main.ts` 0% trong Jest vì chỉ chạy dưới dạng tiến trình con từ `dist/` ở test broker (giống `worker.main.ts`).

## Evidence PAY-16 — 2026-12-11

Phạm vi: `POST /internal/payments/{paymentId}/refund` (BR-PAY-07, BR-RBAC-01/02). Contract đã có sẵn, không đổi; không migration. Người dùng duyệt: thêm biến `PAYMENT_IDENTITY_TIMEOUT_MS` (mặc định 3000, 1..60000; timeout trả 502 vì contract không có 504); TC-40 làm cả test lẫn tài liệu, không thêm Idempotency-Key (DEC-15).

| Thành phần                              | Nội dung                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/application/ops-refund.ts`         | `requestOpsRefund`: validate amount/reason/actor → tra payment (`event_id`, `organization_id` bất biến) → `RefundAuthorizer` → `refundPayment` của PAY-13. Identity được hỏi trước khi repository lấy event lock và row lock.                                                                                                                                              |
| `src/infrastructure/identity.client.ts` | `IdentityRefundAuthorizer`: `POST {IDENTITY_URL}/internal/authorization/check` với `{user_id, organization_id, resource_type:"EVENT", resource_id:event_id, permission:"payment.refund"}`, chuyển tiếp `X-Request-Id`, `redirect:"error"`, `AbortSignal.timeout`. Chỉ `200` + `allowed:true` cho phép, `allowed:false` từ chối, còn lại → `AuthorizationUnavailableError`. |
| `src/api/refund.controller.ts`          | 401 (`extractVerifiedIdentity`, gồm header trùng) → 400 (path, body chỉ `amount`/`reason` kiểu string) → 404 → 403 → 409; 502 cho Identity lỗi. Lỗi theo `ErrorResponse`, có `request_id`.                                                                                                                                                                                 |
| `src/config.ts`, `.env.example`         | `identityTimeoutMs` từ `PAYMENT_IDENTITY_TIMEOUT_MS`.                                                                                                                                                                                                                                                                                                                      |

TDD:

- RED: 48 fail đúng lý do (route chưa có → 404, client stub trả `false`, config thiếu biến). 37 PASS ngay là guard: Gateway không route `/refund`, các ca config cũ, 404 payment lạ, client trả `false` khi Identity deny.
- GREEN: 182/182 trên 10 spec (gồm refund-db, lookup, simulate-http, bootstrap).
- Mutation (9/9 bị bắt, đã khôi phục): refund trước khi hỏi Identity; bỏ qua deny; coi lỗi Identity là deny; scope ORG; dùng event làm organization; không ghi actor; bỏ timeout; nhận property lạ; bỏ kiểm `X-User-Id`. Lần đầu M2 bị lỗi hạ tầng (`prisma migrate deploy`), chạy lại riêng: bị bắt bởi TC-17.

| Test case                   | Bằng chứng                                                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-14                   | Còn 70.00, xin 71.00 → 409, snapshot DB không đổi; xin 70.00 → 200.                                                                                               |
| TC-PAY-15                   | Payment `PENDING` / `FAILED` → 409, không mutation.                                                                                                               |
| TC-PAY-17                   | Identity deny → 403 `FORBIDDEN`, snapshot không đổi (cả với adapter thật qua HTTP).                                                                               |
| TC-PAY-18                   | Identity 500 hoặc treo quá `PAYMENT_IDENTITY_TIMEOUT_MS`=200 → 502 `UPSTREAM_UNAVAILABLE`, không refund.                                                          |
| TC-PAY-40                   | Gọi lại refund một phần 40.00 sau khi “mất” response → refund thứ hai; `GET` cho `refunded_amount` 80.00 để đối soát; lần thứ ba → 409; tổng không vượt `amount`. |
| TC-PAY-44                   | Bỏ `amount` → hoàn phần còn lại (100000.00 sau khi đã hoàn 50000.00), reason `OPS_REFUND`, `actor_user_id` = actor, outbox `RefundCompleted`.                     |
| Không giữ lock khi gọi HTTP | Trong lúc Identity đang trả lời, kết nối khác `SELECT … FOR UPDATE NOWAIT` được payment và không có advisory lock nào.                                            |
| Không public                | Gateway trả 404 cho `/api/payments/{id}/refund`, `/api/internal/…`, `/internal/…`.                                                                                |
| TC-PAY-30                   | Một phần: ops refund dùng được cho payment đã thành công; kịch bản release sớm liên service chờ PAY-20.                                                           |

Gates (2026-12-11, chạy tuần tự): `test:payment:checkout` 39 suites / 587 test (coverage Payment 95.39/92.81/95.83/95.77; `identity.client.ts` 100%, `refund.controller.ts` 97.61, `ops-refund.ts` 94.11); `test:payment:db` 35 / 553; `contracts:check`, `typecheck`, `format:check`, `git diff --check`, frontend build `NEXT_PUBLIC_AUTH_MODE=real`: PASS. `test:m1` lần 1 có 1 fail: `payment-migrations.spec.ts` vượt timeout 60 s (suite 133 s, máy chậm; spec này PASS ở hai gate trên, PAY-16 không đổi migration). Chạy lại không sửa gì: 83 suites, 828 pass, 3 skipped có từ trước (coverage 89.76/85.42/86.56/90.66).

## Evidence PAY-18 — 2026-12-11

Phạm vi: Dockerfile, Compose (migration/service/worker), probes, log có cấu trúc, không publish port nội bộ, smoke (AC PAY-18). Không đổi contract HTTP/event, không migration, `domain/` không đổi. Người dùng chọn: profile Compose riêng `payment` (không gộp `m1`); log JSON cho worker (`time`, `level`, `service`, `event`; lỗi DLQ thêm `message_id`, `correlation_id`; không in URL, secret, nội dung message); smoke là script riêng `npm run test:payment:compose`, chạy làm bằng chứng, không thuộc 8 gate.

| Thành phần                                                             | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/logging.ts`                                                       | `logLine(service, level, event, fields)` → một dòng JSON; `time/level/service/event` đứng đầu, field của caller không ghi đè được.                                                                                                                                                                                                                                                                                             |
| `src/messaging/consumer.ts`                                            | Báo `rejected` (DLQ) kèm `message_id`, `correlation_id` từ AMQP properties nếu là ASCII in được 1..255 ký tự; ngược lại bỏ trường.                                                                                                                                                                                                                                                                                             |
| `src/messaging/worker-process.ts`, `checkout-worker.ts`, `src/main.ts` | Vòng đời worker (`worker_ready`, `worker_startup_failed`, `worker_transport_failed`, `worker_shutdown_failed`), lỗi consumer/relay/poller và lỗi khởi động HTTP (`startup_failed`) đều là JSON. Request log HTTP (`HTTP_LOG=1`, có `request_id`) đã có từ trước.                                                                                                                                                               |
| `services/payment-service/Dockerfile`                                  | Multi-stage: `build` → `tools` (USER node, `db:deploy`) → `production-deps` (prune) → `runtime` (USER node, kèm `shared/contracts/events` vì catalog/schema đọc lúc chạy). Base `node:24.19.0-bookworm-slim` như các service Node khác.                                                                                                                                                                                        |
| `docker-compose.yml`                                                   | `x-payment-env` dùng chung; `payment-migrate` (target `tools`, `restart: "no"`), `payment-service` (healthcheck `/readyz`), `payment-worker` (cùng image, `stop_grace_period: 40s` vì retry 1s/5s/25s có thể giữ message ~31 s). Cả ba `profiles: [payment]`, chỉ network `backend`, không `ports`. `PAYMENT_SIMULATE_HMAC_SECRET` lấy từ `.env` không default (`:-` để profile khác vẫn chạy; service tự từ chối secret yếu). |
| `scripts/payment-compose-smoke.cjs`                                    | Project tạm `lamu-pay18-smoke-<ts>`, `--env-file .env.example`, secret ngẫu nhiên chỉ trong RAM; `up --build --wait`; kiểm port, migrate exit 0, healthy, probes, log JSON, SIGTERM, pending work, secret trong log; cuối cùng `down` + xóa volume chỉ của project đó.                                                                                                                                                         |

TDD:

- RED: 23 fail đúng lý do (Dockerfile/Compose chưa có, `logging.ts` chưa có, log còn dạng text, thiếu `message_id`/`correlation_id`). 43 PASS ngay là guard: profile `m1` không cần HMAC, ID không an toàn bị loại, hành vi retry/DLQ cũ.
- GREEN: lần đầu 6 fail ở `payment-checkout-worker.spec.ts` do kỳ vọng log cũ và dòng `mock_settlement_failure` của mock poller chạy thật lẫn vào; sửa kỳ vọng sang JSON, lọc theo `event` (không tắt poller). Kết quả cuối: 8 suite / 73 test PASS (`payment-logging`, `payment-compose`, `compose-exposure`, `payment-consumer`, `payment-worker-process`, `payment-checkout-worker`, `payment-broker` với RabbitMQ thật, `payment-checkout-startup`).
- Mutation (10/10 bị bắt, file đã khôi phục): M1 field ghi đè khóa gốc; M2 bỏ `message_id`; M3 log ID không an toàn; M4 worker in text; M5 relay in JSON trần; M6 publish port `8090:8080`; M7 bỏ grace period; M8 HMAC bắt buộc (`:?`); M9 runtime chạy root; M10 healthcheck `payment-service` đổi `/readyz` → `/healthz` (lần chạy đầu dừng vì chuỗi có ở 3 service; chạy lại với chuỗi neo trong khối `payment-service`, bị bắt bởi test healthcheck readiness).

| Test case                | Bằng chứng                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-28 (phần Payment) | `payment-compose.spec.ts` và `compose-exposure.spec.cjs`: không service Payment nào có `ports`; smoke trên Docker thật: `published` rỗng cho cả 4 container. Gateway không route `/api/payments/*`, `/internal/*` đã có bằng chứng ở PAY-11 (`payment-simulate-exposure.spec.ts`) và PAY-16. E2E qua Gateway đầy đủ chờ PAY-20.                                                                     |
| TC-PAY-46                | Một phần. Smoke: `docker compose stop -t 40` worker → dừng 592 ms, exit 0; publish `ReservationCreated` hợp lệ khi worker đang dừng, chạy lại worker → payment xuất hiện (`PENDING`), không mất pending work. Unacked delivery quay lại queue và `stop()` chờ confirm đã có ở test consumer/broker và PAY-10. Rollout không chồng relay vẫn là quy tắc vận hành DEC-14, test không chứng minh được. |
| Probes                   | Trong network: `/healthz` 200, `/readyz` 200; `payment-service` healthy theo healthcheck `/readyz`.                                                                                                                                                                                                                                                                                                 |
| Log                      | Dòng `worker_ready` là JSON có `time/level/service/event`; request log có `request_id`; quét log 4 container: 0 lần xuất hiện 4 secret tổng hợp của project smoke (`JWT_SECRET`, mật khẩu PostgreSQL, mật khẩu RabbitMQ, `PAYMENT_SIMULATE_HMAC_SECRET`).                                                                                                                                           |

Smoke Compose thật (`npm run test:payment:compose`): lần 1 (trước khi thêm bước pending work) PASS trong 2 phút 26 giây; lần 2 (đủ các bước) PASS trong 48 giây (image đã cache), `result: "PASS"`, `secrets_in_logs: 0`. Sau mỗi lần: 0 container, 0 volume, 0 network của project smoke; stack demo `lumasoa` và container khác không bị chạm.

Gates (2026-12-11, chạy tuần tự, mỗi gate một lần, không chạy lại): `test:payment:checkout` 41 suites / 607 test (coverage Payment 95.45/92.75/95.91/95.83; `logging.ts` 100% statements/lines, branch 0/1 là giá trị mặc định `fields = {}` không caller nào dùng; `worker-process.ts` 100%, `checkout-worker.ts` 100/93.75, `consumer.ts` 93.44/87.09); `test:payment:db` 37 / 573; `contracts:check`, `typecheck`, `format:check`, `git diff --check`, frontend build `NEXT_PUBLIC_AUTH_MODE=real`: PASS. `test:m1`: 85 suites, 848 pass, 3 skipped có từ trước (coverage 89.81/85.44/86.65/90.70), không timeout. `payment-compose.spec.ts` gọi `docker compose config` nên cần Docker; nằm trong `test:payment:checkout`, `test:payment:db`, `test:m1` và `npm test` (đều vốn cần Docker).

## Evidence PAY-19 — 2026-12-11

Phạm vi: PAY-19 tổng hợp bằng chứng TC-PAY-01..48 từ PAY-05 → PAY-18 và thêm guard cho toolchain kiểm thử (TC-PAY-45). Người dùng chọn (2026-12-11): làm guard phát hiện spec và cập nhật ma trận; **không** viết thêm test cho TC-23 (worker tắt qua thời điểm đến hạn), TC-37 (phần Payment) và TC-41 (EventCancelled sai schema qua broker thật). Ba mục đó ghi là khoảng trống bên dưới. Không đổi code `src/`, contract, migration.

| Thành phần                             | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/payment-test-discovery.spec.ts` | Mọi `tests/payment-*.spec.{ts,cjs}` phải chạy trong `test:payment:checkout`; mọi spec không cần broker (tên không kết thúc `-broker.spec.ts`) phải chạy trong `test:payment:db`; ba runner Payment chỉ liệt kê file có thật, không trùng; hai runner có coverage đo trên toàn bộ `services/payment-service/src/**/*.ts` (chỉ loại `main.ts`, `generated`); `jest.config.cjs` giữ ngưỡng ≥ 80% (4 chỉ số) cho Payment và global; `jest --listTests` thấy mọi spec Payment. |
| `scripts/test-payment-checkout.cjs`    | Thêm `payment-test-discovery`, `payment-runtime-contracts`, `payment-broker` (trước đây chỉ chạy ở `test:m1`/`test:payment:messaging`).                                                                                                                                                                                                                                                                                                                                   |
| `scripts/test-payment-db.cjs`          | Thêm `payment-test-discovery`, `payment-runtime-contracts`, `payment-mock-settlement-worker` (unit, không cần broker).                                                                                                                                                                                                                                                                                                                                                    |

TDD:

- RED: 2 fail đúng lý do: checkout thiếu `payment-broker`, `payment-runtime-contracts` (và spec mới); DB thiếu `payment-mock-settlement-worker`, `payment-runtime-contracts` (và spec mới). 8 guard PASS ngay (runner không có file ma/trùng, coverage đúng phạm vi, ngưỡng 80%, `--listTests`).
- GREEN: 10/10 sau khi thêm vào runner.
- Mutation (8/8 bị bắt, mỗi cái đúng test dự kiến, file đã khôi phục): N1 checkout bỏ `payment-broker`; N2 DB bỏ `payment-mock-settlement-worker`; N3 liệt kê trùng; N4 trỏ tới file không tồn tại; N5 loại `messaging/` khỏi coverage; N6 runner DB bỏ `--coverage`; N7 hạ ngưỡng Payment xuống 70; N8 Jest không còn tìm `.spec.cjs`.

### Ma trận bằng chứng TC-PAY-01..48 (tại commit PAY-19)

PASS = có test tự động trên PostgreSQL/RabbitMQ thật (hoặc unit/HTTP với Nest app thật) chạy trong gate hiện hành; chi tiết ở mục Evidence ghi trong cột cuối. Không có TC nào dùng mock frontend làm bằng chứng.

| TC                     | Kết quả  | Bằng chứng chính (spec)                                                                                                                                                                                                                                                                                                                                    | Evidence                       |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| 01, 02, 03             | PASS     | `payment-create-db`, `payment-checkout-broker`                                                                                                                                                                                                                                                                                                             | PAY-05                         |
| 04                     | PASS     | `payment-settlement-db`, `payment-checkout-broker`                                                                                                                                                                                                                                                                                                         | PAY-07/08/09                   |
| 05, 06, 07, 34         | PASS     | `payment-simulate-http`, `payment-simulate-hmac`                                                                                                                                                                                                                                                                                                           | PAY-11                         |
| 08                     | PASS     | `payment-lifecycle-db`, `payment-simulate-http` (10 vòng cạnh tranh)                                                                                                                                                                                                                                                                                       | PAY-07/08/09, PAY-11           |
| 09, 32, 36             | PASS     | `payment-settlement`, `payment-settlement-db`                                                                                                                                                                                                                                                                                                              | PAY-14                         |
| 10, 11, 12, 31, 35, 43 | PASS     | `payment-cancel-db`, `payment-checkout-broker`                                                                                                                                                                                                                                                                                                             | PAY-15                         |
| 13, 16                 | PASS     | `payment-refund`, `payment-refund-db`                                                                                                                                                                                                                                                                                                                      | PAY-13                         |
| 14, 15, 17, 18, 40     | PASS     | `payment-refund-http`, `payment-identity-client`                                                                                                                                                                                                                                                                                                           | PAY-13, PAY-16                 |
| 19, 20, 42             | PASS     | `payment-outbox-broker`, `payment-outbox-relay`                                                                                                                                                                                                                                                                                                            | PAY-10                         |
| 21, 22, 38             | PASS     | `payment-dlq-replay-broker`, `payment-checkout-broker`                                                                                                                                                                                                                                                                                                     | PAY-17                         |
| 29                     | PASS     | `payment-lookup-http`                                                                                                                                                                                                                                                                                                                                      | PAY-12                         |
| 33                     | PASS     | `payment-lifecycle` (parse/format, `1e3`, scale, overflow), `payment-database` (ràng buộc NUMERIC)                                                                                                                                                                                                                                                         | PAY-03, PAY-06                 |
| 44                     | PASS     | `payment-refund-db`, `payment-cancel-db` (race 10 vòng), `payment-refund-http`                                                                                                                                                                                                                                                                             | PAY-13, PAY-15, PAY-16         |
| 45                     | PASS     | `payment-migrations` (deploy rỗng, nâng cấp fixture, không drift), `payment-test-discovery` (spec/coverage thật sự được chạy)                                                                                                                                                                                                                              | PAY-03, PAY-19                 |
| 47                     | PASS     | `payment-create-db`, `payment-checkout-broker` (kill/restart không reset due)                                                                                                                                                                                                                                                                              | PAY-05, PAY-07/08/09           |
| 48                     | PASS     | `payment-create-db`, `payment-refund-db`, `payment-settlement-db`, `payment-cancel-db` (rollback)                                                                                                                                                                                                                                                          | PAY-05, PAY-13, PAY-14, PAY-15 |
| 23                     | Một phần | Kill trước hạn rồi khởi động lại: PASS (`payment-checkout-broker`). Worker tắt qua thời điểm đến hạn: **NOT RUN** (khoảng trống, người dùng chưa chọn làm).                                                                                                                                                                                                | PAY-07/08/09                   |
| 26                     | Một phần | Phía Payment: reservation miễn phí được ACK, không tạo payment (`payment-checkout-broker`). Luồng đặt vé miễn phí qua Registration: chờ PAY-20.                                                                                                                                                                                                            | PAY-05                         |
| 27                     | Một phần | Phía Payment: cả hai thứ tự thắng, không over-refund, 10 vòng song song (`payment-cancel-db`). Registration chặn confirm sai: chờ PAY-20.                                                                                                                                                                                                                  | PAY-15                         |
| 28                     | Một phần | Không publish port (`payment-compose`, `compose-exposure`, smoke), Gateway không route (`payment-simulate-exposure`, `payment-refund-http`). E2E qua Gateway: chờ PAY-20.                                                                                                                                                                                  | PAY-11, PAY-16, PAY-18         |
| 30                     | Một phần | Ops refund cho payment đã thành công (`payment-refund-http`). Release sớm liên service: chờ PAY-20.                                                                                                                                                                                                                                                        | PAY-16                         |
| 39                     | Một phần | Mark lỗi sau confirm → gửi lại cùng `event_id` (`payment-outbox-broker`). Chưa kill process thật đúng khoảnh khắc giữa confirm và mark.                                                                                                                                                                                                                    | PAY-10                         |
| 41                     | Một phần | Schema/metadata sai → retry rồi DLQ trên broker thật cho `payment.checkout` (`payment-broker`); payload bất biến lệch → DLQ (`payment-checkout-broker`); EventCancelled lệch tổ chức → DLQ (PAY-15); decode từng queue ở `payment-consumer`/`payment-event-contracts`. EventCancelled **sai schema** qua worker + broker thật: **NOT RUN** (khoảng trống). | PAY-04, PAY-05, PAY-15         |
| 46                     | Một phần | SIGTERM drain, pending work sau restart (smoke), `stop()` chờ confirm (PAY-10). Rollout không chồng relay là quy tắc vận hành DEC-14.                                                                                                                                                                                                                      | PAY-10, PAY-18                 |
| 24, 25                 | BLOCKED  | E2E cần Registration/Event/Identity chạy thật: PAY-20.                                                                                                                                                                                                                                                                                                     | —                              |
| 37                     | NOT RUN  | Phần Payment (settle trước hạn khi broker tắt, hết hạn, broker lên lại → publish `event_id`/`occurred_at` gốc, không tự refund) chưa có test riêng (khoảng trống, người dùng chưa chọn làm); phần Registration/ops: PAY-20. Hành vi relay giữ nguyên `event_id` khi broker hồi phục đã có ở TC-19/20.                                                      | —                              |

Tổng: 37 PASS, 8 một phần, 2 BLOCKED (PAY-20), 1 NOT RUN. (Cập nhật sau: TC-23, TC-37, TC-41 xem [Evidence PAY-19 bổ sung](#evidence-pay-19-bổ-sung--tc-23-37-41--2026-12-11); tổng mới 39 PASS, 7 một phần, 2 BLOCKED, 0 NOT RUN.)

Gates (2026-12-11, chạy tuần tự): lượt 1 dừng vì Docker Desktop tắt giữa chừng (`test:payment:checkout`/`db` exit 1 sau 12 s/1 s với lỗi kết nối Docker, chưa chạy test nào; các gate không cần Docker PASS); khởi động lại Docker rồi chạy lại cả 8 gate, không sửa gì. Lượt 2: `test:payment:checkout` 44 suites / 629 test (coverage Payment 95.54/93.10/95.91/95.93); `test:payment:db` 40 / 597 (95.35/92.58/95.91/95.73); `contracts:check`, `typecheck`, `format:check`, `git diff --check`, frontend build `NEXT_PUBLIC_AUTH_MODE=real`: PASS; `test:m1` 86 suites, 858 pass, 3 skipped có từ trước (89.81/85.44/86.65/90.70).

## Evidence PAY-21 — 2026-12-11

Phạm vi: tài liệu bàn giao và kịch bản nghiệm thu (AC PAY-21). Người dùng chọn (2026-12-11): demo tự động `npm run demo:payment` trên project Compose riêng; runbook mới [PAYMENT_RUNBOOK.md](PAYMENT_RUNBOOK.md), README thêm mục "Bắt đầu nhanh" trỏ tới runbook, các mục lịch sử của README giữ nguyên; refund trong demo chỉ chứng minh nhánh 502 khi không có Identity (refund thành công đã có bằng chứng ở PAY-16, E2E chờ PAY-20). Không đổi `src/`, contract, migration.

| Thành phần                                                        | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/PAYMENT_RUNBOOK.md`                                         | 11 mục: tổng quan, cấu hình (bảng env), build/migrate/test (8 gate), chạy Compose/local, hợp đồng API/event (bảng route, exchange, routing key, queue, DLQ), vận hành (probe, log, DLQ replay, dừng worker), demo, bù trừ và đối soát (TC-30/37, DEC-15: tra `refunded_amount` trước khi gọi lại refund), triển khai và rollback (migration chỉ tiến, DEC-14 dừng worker cũ trước), giới hạn còn mở, checklist bàn giao. |
| `tests/payment-runbook.spec.ts`                                   | Checklist bàn giao tự động: đủ 11 mục theo thứ tự; mọi biến env mà `src/` đọc có trong bảng cấu hình §2; mọi `npm run` được nhắc tới tồn tại (root hoặc `-w @lamu/payment`); mọi route OpenAPI, exchange, routing key, queue và DLQ của catalog nằm trong bảng §5; link tương đối trỏ tới file có thật; không có chuỗi giống secret (hex ≥ 32, private key, URL có mật khẩu); README trỏ tới runbook.                    |
| `scripts/payment-demo-lib.cjs` + `tests/payment-demo-lib.spec.ts` | Dựng `ReservationCreated`/`EventCancelled` và AMQP properties từ catalog, ký `/simulate` theo DEC-05, tìm/che secret trong log. Test dùng chính `decodePaymentDelivery` và `verifySimulateRequest` của service.                                                                                                                                                                                                          |
| `scripts/payment-demo.cjs`                                        | Project `lamu-pay21-demo-<ts>`, secret tổng hợp chỉ trong RAM, không đọc `.env`, `RABBITMQ_MANAGEMENT_PORT=0`; publish và gọi HTTP chạy bên trong container (không mở port). Kết thúc bằng `down` và xóa volume chỉ của project đó. Khi lỗi in `step` và dòng lỗi Docker đã che secret.                                                                                                                                  |

TDD:

- RED: 8 test runbook fail vì chưa có `PAYMENT_RUNBOOK.md` (ENOENT), suite demo-lib không nạp được vì chưa có `payment-demo-lib.cjs`; guard discovery PAY-19 10/10 PASS (hai spec mới đã được thêm vào hai runner).
- GREEN: 25/25 (runbook 8, demo-lib 7, discovery 10).
- Mutation lượt 1: 11/14 bị bắt. Ba mutation sống (bỏ backtick một biến env, bỏ tên một DLQ, đổi `/healthz`) vì tên đó vẫn xuất hiện ở mục khác; siết guard: env phải nằm trong bảng §2, route/exchange/key/queue/DLQ phải là ô riêng trong bảng §5. Lượt 2: 16/16 bị bắt (thêm N15 bỏ hàng tra cứu theo id, N16 bỏ ô routing key `refund.completed.v1`), file đã khôi phục.

Demo trên Docker thật (`npm run demo:payment`):

- Lần 1 và 2: FAIL ở bước dựng (script khi đó chỉ báo "Docker command failed"). Thêm dòng lỗi đã che secret, lần 3 cho thấy nguyên nhân: RabbitMQ 4.4 từ chối queue quan sát non-durable (`transient_nonexcl_queues` deprecated). Đổi queue quan sát sang durable (bị xóa cùng project).
- Lần 4: PASS trong 109 giây. Lần cuối trên code commit: PASS trong 189 giây (gồm build image).

| Bước                    | Kết quả lần cuối                                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A mock                  | `PENDING` → `SUCCEEDED` (mock delay 20 s), `amount` `150000.00`; `PaymentSucceeded` tới queue quan sát.                                                                |
| B simulate              | Chữ ký sửa 1 ký tự → 401 `UNAUTHENTICATED`, vẫn `PENDING`; chữ ký đúng → 200 `FAILED`, `PaymentFailed` được phát; gọi lại → 409 `CONFLICT`.                            |
| C refund không Identity | 502 `UPSTREAM_UNAVAILABLE`, `refunded_amount` vẫn `0.00`.                                                                                                              |
| D EventCancelled        | `refunded_amount` `150000.00` = `amount`, `RefundCompleted` được phát. Queue quan sát nhận đúng 3 event, mỗi loại một lần, đúng `payment_id`.                          |
| E DB tắt                | `/readyz` 503; sau 4 lần thử message vào `payment.checkout.dlq`; log `consumer_failure` `rejected`, `attempts: 4`, có `message_id` và `correlation_id` `pay21-demo-c`. |
| F replay                | Bật DB, `/readyz` 200; `dlq-replay` báo `DONE`, đúng `message_id`; payment xuất hiện `PENDING`; DLQ rỗng.                                                              |
| G log                   | Mọi dòng của `payment-service`/`payment-worker` là JSON; 0 secret tổng hợp trong log của 3 container.                                                                  |

Sau mỗi lần chạy: 0 container, 0 volume, 0 network của project demo; stack demo `lumasoa` và container khác không bị chạm.

| Test case         | Bằng chứng                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Handoff checklist | Tự động: `payment-runbook.spec.ts`. Thủ công: runbook §11, cần một thành viên khác chạy lại và ký nhận (review nhóm qua PR, chưa có).                                                                              |
| TC-PAY-30         | Vẫn một phần: quy trình ops refund và đối soát ở runbook §8; demo chỉ chạy nhánh 502. Release sớm liên service chờ PAY-20.                                                                                         |
| TC-PAY-37         | Vẫn NOT RUN như Evidence PAY-19 tại thời điểm PAY-21 (phần Payment đã làm sau, xem Evidence PAY-19 bổ sung); runbook §8 ghi quy trình xử lý thủ công khi `PaymentSucceeded` tới sau khi reservation đã giải phóng. |

Gates (2026-12-11, chạy tuần tự một lần, sau lần demo cuối): `test:payment:checkout` 46 suites / 644 test (coverage Payment 95.54/93.10/95.91/95.93); `test:payment:db` 42 / 612 (95.35/92.58/95.91/95.73); `contracts:check`, `typecheck`, `format:check`, `git diff --check` (gồm file mới), frontend build `NEXT_PUBLIC_AUTH_MODE=real`: PASS. `test:m1`: 88 suites, 873 pass, 3 skipped có từ trước (coverage global 89.81/85.44/86.65/90.70; `services/payment-service/src` 98.43/94.54/100/98.33). Demo không thuộc gate.

## Evidence PAY-19 bổ sung — TC-23, 37, 41 — 2026-12-11

Phạm vi: lấp ba khoảng trống còn lại của Evidence PAY-19 theo yêu cầu người dùng (2026-12-11). Chỉ thêm test: spec mới `tests/payment-gaps-broker.spec.ts` (PostgreSQL + RabbitMQ thật), thêm `stop()`/`resume()` cho `IsolatedPaymentBroker` (container và queue durable giữ nguyên), đăng ký spec vào `test:payment:checkout`. Không đổi `src/`, contract, migration.

| Test case                   | Kịch bản                                                                                                                                                                                                                       | Kết quả                                                                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-PAY-23 (qua hạn)         | Worker đã build, mock delay 3 s; tạo payment, SIGKILL trước hạn; chờ qua `settlement_due_at` 1,5 s: vẫn `PENDING`, outbox rỗng. Khởi động lại, **không gửi lại message**.                                                      | Poller chốt `SUCCEEDED` đúng một lần, `settlement_due_at` không đổi, một `PaymentSucceeded`, không refund, một payment, không còn advisory lock. PASS                                                                                                                             |
| TC-PAY-23 (qua hạn giữ chỗ) | Như trên, nhưng worker tắt qua cả `expires_at`.                                                                                                                                                                                | Khởi động lại: `SUCCEEDED` + refund 100% `LATE_SUCCESS`, chỉ `RefundCompleted`, không `PaymentSucceeded` (PAY-14). PASS                                                                                                                                                           |
| TC-PAY-41 (phần còn thiếu)  | Worker thật, `EventCancelled` có trường lạ trong payload (sai `event-cancelled.v1`) qua broker thật, cho sự kiện đang có payment `PENDING`.                                                                                    | Sau ≥ 30 s (retry 1 s/5 s/25 s) vào `payment.event-cancelled.dlq`, `x-death` `rejected`, đúng `messageId`; không tombstone, không marker, payment vẫn `PENDING`, không outbox, không refund, queue chính rỗng. PASS                                                               |
| TC-PAY-37 (phần Payment)    | Tạo payment (expiry 8 s), dừng worker; **tắt RabbitMQ**; poller mock chỉ dùng PostgreSQL chốt `SUCCEEDED` trước hạn → `PaymentSucceeded` chưa publish, `occurred_at` < `expires_at`. Chờ qua hạn, bật lại broker, chạy worker. | Relay phát đúng `event_id` và payload đã lưu (gồm `occurred_at` gốc trước hạn) sau khi đã hết hạn; đánh dấu published; payment vẫn `SUCCEEDED`, **không refund tự động**, outbox chỉ một row. PASS. Phần Registration (không xuất vé sai) và bù trừ ops (runbook §8): chờ PAY-20. |

Ghi chú TC-37: trong worker thật, mất broker làm worker dừng (`worker_transport_failed`), nên test cho poller mock chạy riêng với PostgreSQL trong lúc broker tắt; đây là cùng code poller/repository mà worker dùng.

TDD:

- RED: guard discovery PAY-19 fail đúng lý do (`payment-gaps-broker.spec.ts` chưa có trong `test:payment:checkout`); spec mới không chạy được ngoài runner DB tạm (đúng thiết kế).
- GREEN: 4/4 test mới PASS ngay lần đầu trên code hiện có (hành vi đã có từ PAY-07/10/14/15; đây là test lấp khoảng trống, không có sửa code); cùng discovery 14/14.
- Mutation trên `src/` (6/6 bị bắt, mỗi lần build lại `dist` vì TC-23 chạy worker đã build; file đã khôi phục, build lại sạch): G1 poller bỏ qua payment quá hạn hơn 1 s; G2 thành công trễ coi như đúng hạn; G3 truy vấn đến hạn bỏ payment đã hết giữ chỗ; G4 relay đóng dấu lại `occurred_at`; G5 không kiểm schema `EventCancelled`; G6 bỏ retry trong process trước DLQ. G4 lần đầu viết sai kiểu TypeScript (build lỗi, ts-jest vẫn bắt); chạy lại với dạng đúng kiểu, build 0, vẫn bị bắt.

Ma trận sau bổ sung: 39 PASS, 7 một phần (26, 27, 28, 30, 37, 39, 46), 2 BLOCKED (24, 25 → PAY-20), 0 NOT RUN.

Gates (2026-12-11, tuần tự một lần): `test:payment:checkout` 47 suites / 648 test (coverage Payment 95.54/93.10/95.91/95.93); `test:payment:db` 42 / 612; `contracts:check`, `typecheck`, `format:check`, `git diff --check`, frontend build `NEXT_PUBLIC_AUTH_MODE=real`: PASS; `test:m1` 89 suites, 877 pass, 3 skipped có từ trước (global 89.81/85.49/86.65/90.70; `services/payment-service/src` 98.43/94.54/100/98.33).

## Evidence PAY-23 — SePay sandbox và PAY-20 một phần — 2026-12-12

Người dùng duyệt riêng SePay sandbox, polling (không IPN/tunnel), Gateway JWT checkout, TTL 900, PENDING_MANUAL và contract/migration; tự ghi key vào .env. Agent không đọc/in file. Chọn sandbox, không có chuyển tiền ngân hàng production.

### Browser E2E và đối chiếu provider

- Stack riêng lamu-pay20-spike: Identity/Event/Registration/Payment/Notification/Gateway, PG/RabbitMQ thật, frontend real+sepay. Event producer snapshot có organization_id, không nhập payment trực tiếp để giả saga.
- Giá 2.000 VND; reservation `8c9d404a-cdce-4979-864d-2ae379fd62ef`; invoice `LAMU0b355757cd334ef0a000119aa8e59e43`; provider transaction `10b2db58-f630-11f1-8895-0afffe87053b`.
- Hosted QR SePay hiện ngân hàng giả lập ACMEBank; bấm nút Giả lập thanh toán của SePay → API order CAPTURED, PAYMENT/APPROVED/BANK_TRANSFER đúng 2000.00 VND → Payment SUCCEEDED, provider_captures đúng một receipt cùng transaction → Registration CONFIRMED/payment_status SUCCEEDED → vé ISSUED `37a0d979-d791-4aef-bf73-5989aa59e537`.
- Người mua đăng nhập và đúng chủ reservation đã được kiểm. API không có tên/tài khoản người gửi; tên trên QR là bên nhận, không xác minh danh tính người chuyển.
- Đơn hủy được người dùng cho phép riêng: reservation `85e63357-a504-4caa-9330-11e57e7567a2`, invoice `LAMUfb6af1a6c7774fb1bfc83cbb8cee071d`. Link hủy hosted chỉ return, order vẫn AUTHENTICATION_NOT_NEEDED; gọi API cancel rồi reread CANCELLED → PaymentFailed đã publish → Registration RELEASED. Inventory capacity5/sold1/reserved0/available4. Không khẳng định link hosted tự hủy thành công.
- 11 ảnh thật + gallery/bản đối chiếu JSON được gửi trong hội thoại. [Đánh giá ưu/nhược và kế hoạch cải thiện](PAYMENT_SEPAY_SANDBOX_EVALUATION.md). Project riêng đã dọn 0 container/network/volume; .env và stack khác giữ nguyên.

### TDD, review và mutation

Các spec SePay domain/config/HTTP/DB/reconciler/refund-confirm, Gateway identity và frontend form/return đã có RED/GREEN. Bổ sung 12/12: create-payment từ chối mode SePay (RED INVALID_SCHEDULING); cancellation/capture bị bỏ sót, tombstone làm mất khoản nhận và reuse receipt (3 assertion failures RED) → receipt ledger + tiếp tục polling FAILED provider chưa đóng → GREEN. Test sửa hủy chưa được xác nhận: PENDING không phải CANCELLED. Không giảm coverage, xóa test hoặc nới assertion.

R1..R5 (12/12): từ chối mode SePay, ép cancel PENDING thành CANCELLED, chỉ poll local PENDING, bỏ refund capture sau cancel, cho reuse provider transaction: 5/5 bị bắt bằng assertion (1/1/1/2/3 failures). Source khôi phục byte-for-byte; focused GREEN sau khôi phục 46/46. Lịch sử 20 mutation trước bản sửa nằm trong log phiên trước, không coi đó là rerun cả 20 trên source cuối. Review bổ sung không còn HIGH/CRITICAL trong các đường đã rà; không thay thế production audit.

### Gates và giới hạn

Gates cuối 12/12/2026 (tuần tự, source trước mutation và khôi phục nguyên vẹn sau mutation): checkout 52 suites/709 test PASS, coverage Payment 95.43/92.29/96.21/96.26; DB 47 suites/673 PASS; contracts, workspace typecheck, format, frontend typecheck/build (real+sepay), Event PASS. test:m1: 95 suites PASS, 1 suite bỏ qua từ trước; 944 PASS/3 skipped; coverage global 90.61/86.54/87.55/91.60. Frontend unit lượt đầu bị áp NEXT_PUBLIC_AUTH_MODE=real (48 PASS/11 FAIL với fixture mock); gỡ hai biến NEXT_PUBLIC_AUTH_MODE/NEXT_PUBLIC_PAYMENT_PROVIDER và chạy lại nguyên test: 59/59 PASS, không sửa test. Mutation mới R1..R5: 5/5 bị bắt bằng assertion failure; khôi phục rồi focused GREEN 46/46. Audit: 0 critical, 3 high, 18 moderate, 1 low (Prisma/effect HIGH còn mở).

Logs cuối tại thư mục tạm lamu-sepay-review/gates; frontend-retry.log, mutation-results.json, restored-green.log; không commit cấu hình/secret tạm. format:check và diff check được chạy lại sau docs. PAY-20 chỉ PARTIAL: phần paid success/failure qua provider có evidence; không suy rằng TC-24/25 đầy đủ, TC-26/27/28/30/37, free/event cancel/outage/refund ngân hàng/no-oversell đều đã PASS. Manual confirmation có app + PG/Identity stub, không hoàn tiền ngân hàng thật E2E. Một suite/ba tests skipped của m1 có từ baseline, không thêm skip mới.

Pre-commit lần 1 chặn nhầm biến SECRET chứa public test vector (không key thật); đổi tên PUBLIC_TEST_VECTOR_KEY, giữ nguyên giá trị và assertion, domain test 9/9 PASS; không bỏ qua hook.

Probe body chậm cục bộ: timeout 100 ms ngắt đọc JSON sau khoảng 107 ms. Client AbortSignal vẫn tác động khi đọc response body; không ghi đây là thiếu timeout. Chưa thêm regression test tự động cho slow-body.

Pre-push wrapper lần 1: 943 PASS/1 FAIL/3 skipped (94 suites PASS, 1 failed, 1 skipped). Test p4-env khởi động Identity/Gateway vượt timeout con 10 giây, status null thay vì1; không lỗi Payment. Không nới timeout/assertion, không sửa source; chạy focused lại p4-env nguyên test: 3/3 PASS (5.531s). Wrapper lần1 dọn PG/Mailpit riêng và không push; cần chạy lại full wrapper.

## Evidence PAY-23 follow-up — Hủy checkout qua backend — 2026-12-13

Người dùng yêu cầu triển khai tiếp chức năng hủy qua backend, kiểm thử sandbox và chụp toàn bộ quy trình. Bằng chứng thuộc nhánh `codex/payment-sepay-cancel`, tách từ `014a8b1` (#37); chưa nhập `main` tại `3d47c26` hoặc Notification #36. Phần hủy không thêm migration hoặc thay đổi event schema. Không đọc hoặc in tệp `.env`; Compose sử dụng khóa sandbox do người dùng đã cấu hình. Không sử dụng tiền production hoặc xác minh danh tính người gửi qua ngân hàng.

### TDD, mutation và review

| Phạm vi                | Bằng chứng RED → GREEN                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------- |
| Unit                   | RED vì chưa có use case (`module missing`) → 12 kiểm thử PASS.                                            |
| API app và PostgreSQL  | RED: 9 kiểm thử thất bại với HTTP `404`, 1 PASS trước khi nối controller → 10 PASS.                       |
| Provider client        | RED: 5 kiểm thử thất bại do che lỗi HTTP `401`/`403`/`408`/`429` và bỏ qua shared abort signal → 19 PASS. |
| Gateway                | RED: 5 kiểm thử thất bại với HTTP `404`, 5 kiểm thử checkout PASS → 11 PASS, gồm contract và deadline.    |
| Frontend               | Policy RED → 7 kiểm thử mới PASS; tổng frontend 66 PASS.                                                  |
| Focused trước mutation | 7 suites, 74 kiểm thử PASS.                                                                               |

| Mutation | Thay đổi cố ý                                     | Số assertion failures |
| -------- | ------------------------------------------------- | --------------------- |
| C1       | Bỏ điều kiện chủ sở hữu trong SQL.                | 1                     |
| C2       | Chốt hủy khi kết quả provider còn chưa chắc chắn. | 3                     |
| C3       | Bỏ kiểm tra capture trong dữ liệu local.          | 1                     |
| C4       | Dùng snapshot cũ thay cho trạng thái đã commit.   | 2                     |
| C5       | Che lỗi xác thực hoặc throttling của provider.    | 4                     |
| C6       | Bỏ kiểm tra danh tính đã xác thực.                | 1                     |
| C7       | Cho UI hủy payment đã final.                      | 1                     |

Kết quả: **7/7 mutations bị phát hiện (`killed`)** bằng assertion failures, không chỉ bằng lỗi biên dịch. Các tệp được khôi phục nguyên byte trong `finally`; source đã khôi phục được build sandbox và qua toàn bộ gates GREEN. Không thêm skip, nới assertion hoặc hạ ngưỡng coverage.

PostgreSQL thật với provider gateway điều khiển kiểm tra: 3 lệnh hủy đồng thời chỉ tạo một chuyển trạng thái và một outbox event; capture thắng trả `409`, ghi receipt và `PaymentSucceeded`, không refund; capture sau event cancellation tạo `PENDING_MANUAL`; mất lần ghi closure được phục hồi khi retry mà không nhân đôi outbox; provider missing/pending trả `202` và không thay đổi trạng thái final; lỗi provider trả `502` với thông báo tĩnh; body, danh tính và chủ sở hữu được kiểm tra trước provider HTTP. Provider client được kiểm qua HTTP stub thật cục bộ.

Review đọc code không phát hiện HIGH/CRITICAL còn lại trên các đường đã rà soát; đây không phải ký nhận production.

### Browser sandbox và provider thật

Lượt chính sử dụng Registration, reservation, AMQP, Payment và Gateway thật cùng khóa sandbox:

| Luồng                   | Định danh                                                                                                                                              | Kết quả quan sát                                                                                                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hủy checkout            | Reservation `2f1ab96b-2f9c-475f-9e1b-02e39e93afb1`; invoice `LAMUbe56735ddda7469f91ad34e3f21c7d17`                                                     | UI nhận `200 CANCELLED` → Payment `FAILED`, lý do `PROVIDER_CANCELLED` → đúng một `PaymentFailed` được publish → Registration `RELEASED`. Không có capture, refund hoặc ticket. Quota: `3/0/0/3`. Retry trả `200`, không thêm event.             |
| Đối chứng đã thanh toán | Reservation `ae6a5b6a-db3c-4145-a788-3201c4f6ce12`; invoice `LAMUe2acbaae0a634a1b952bf646a7879020`; transaction `d7f77d42-f65c-11f1-8895-0afffe87053b` | SePay `CAPTURED`/`APPROVED` → đúng một capture và một `PaymentSucceeded` được publish → reservation `CONFIRMED`, ticket `ISSUED`. API hủy trả `409 PAYMENT_NOT_PENDING`; UI không còn nút hủy và vé được giữ nguyên. Quota cuối lượt: `3/1/0/2`. |

Lượt bổ sung **không bấm nút hủy của nhà cung cấp**: quay về return URL, ghi nhận trạng thái provider trước khi xác nhận hủy trên UI Lamu. Reservation `6ae70654-3eae-428c-b2bd-b86d763d39b0`, invoice `LAMU02d9d5c474924bde82ca6d20b65e6149` có kết quả:

| Thời điểm                 | Provider và Payment                                                                                                          | Saga và quota                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Trước lệnh backend        | Provider `AUTHENTICATION_NOT_NEEDED`; Payment `PENDING`, provider chưa đóng; 0 capture, outbox rỗng.                         | Chưa có kết quả hủy.                               |
| Sau xác nhận trên UI Lamu | `200 CANCELLED`; provider `CANCELLED`; Payment `FAILED`, provider đã đóng; 0 capture, đúng một `PaymentFailed` được publish. | Registration `RELEASED`/`FAILED`; quota `3/0/0/3`. |

Lượt bổ sung chứng minh backend chủ động đổi trạng thái provider, không suy kết quả từ query string hoặc hộp thoại của nhà cung cấp. Lượt này chạy image cùng source; source không đổi từ sau các gates, ngoại trừ tài liệu và metadata. Hai lượt dùng dữ liệu riêng; không gộp quota. Các số quota được giữ theo thứ tự của bằng chứng từng lượt.

Bằng chứng gồm **16 ảnh UI của lượt chính** (hủy và đối chứng đã thanh toán), cùng **4 ảnh bổ sung** chứng minh provider còn chờ trước lệnh backend và đã hủy sau lệnh. Ảnh, safe JSON, gallery và ZIP được gửi riêng, không commit ảnh, cấu hình hoặc khóa. Thư mục bằng chứng:

- `C:/Users/NGOCTHAO/.codex/visualizations/2026/12/12/01a26a63-fc7e-7280-b9bd-d9bbb9165614/sepay-cancel-2026-12-13`: 16 ảnh chính và safe JSON.
- Thư mục con `active-cancel-proof/`: 4 ảnh bổ sung và safe JSON trước/sau lệnh backend.
- [Báo cáo đánh giá và cải thiện](PAYMENT_SEPAY_CANCELLATION_EVALUATION.md).

Các project được nhận diện đúng bằng label/prefix và dọn sau từng lượt; không dùng `down -v` hoặc tác động đến project `hotel`.

### Gates

Coverage trong bảng theo thứ tự **statements / branches / functions / lines**:

| Gate          | Kết quả                                                                    | Coverage (%)                                  |
| ------------- | -------------------------------------------------------------------------- | --------------------------------------------- |
| Checkout      | 54 suites, 736 kiểm thử PASS.                                              | Payment: `95.43 / 92.50 / 96.29 / 96.41`      |
| DB            | 49 suites, 700 kiểm thử PASS.                                              | Payment: `95.30 / 92.17 / 96.29 / 96.27`      |
| `test:m1`     | 97 suites PASS; 1 suite skipped từ baseline. 977 kiểm thử PASS, 3 skipped. | Toàn bộ gate: `90.70 / 86.76 / 87.67 / 91.75` |
| Frontend      | 66/66 kiểm thử PASS; typecheck và build với cấu hình real + SePay PASS.    | Không suy rộng từ coverage backend.           |
| Kiểm tra khác | Contracts, workspace typecheck, format và diff PASS.                       | Không áp dụng.                                |

Các gates chạy tuần tự một lượt; không hạ ngưỡng hoặc thêm skip. Audit ghi nhận từ baseline: `0 critical / 3 HIGH / 18 moderate / 1 low`; không coi gates PASS là đã xử lý các cảnh báo audit này.

Logs nằm tại `Temp/lamu-sepay-cancel/gates`. Các bằng chứng RED/GREEN và mutation gồm `unit-red.log`, `http-red.log`, `client-red.log`, `focused-green.log`, `mutation-results.json`; logs RED/GREEN của frontend và Gateway được lưu riêng trong Temp. Doc/API table được cập nhật cùng thay đổi contract để guard runbook không bị lệch; Evidence, backlog và traceability được cập nhật sau gates. Format, diff và docs guard đã chạy lại sau cập nhật tài liệu. Kết quả commit/push cuối cùng được ghi tại PR, HANDOFF hoặc chat; không suy PASS chỉ từ trạng thái process đã hoàn tất.

### Giới hạn phạm vi

- `202 PROCESSING` chỉ mô tả một lần thử đồng bộ chưa xác định được kết quả; không lưu ý định hủy bền vững và không tạo retry job tự hủy trước expiry. Người dùng có thể thử lại; provider polling vẫn độc lập quan sát cancellation/capture và giữ fallback khi hết hạn.
- Chưa có invoice local trả `409 PAYMENT_NOT_READY`; provider chưa có order nhưng local đã có invoice vẫn là kết quả chưa chắc chắn, không chốt hủy.
- Nút “Hủy giữ chỗ” tại EventDetail vẫn thuộc Registration, tách biệt với lệnh hủy checkout này; khoảng trống PAY-22 chưa được đóng.
- Chưa chạy exact race trên ngân hàng thật, outage production, load, xác minh danh tính người gửi hoặc E2E hoàn tiền ngân hàng. Sandbox thực chứng minh hủy order đang chờ và từ chối hủy order đã trả tiền; race/recovery được kiểm bằng PostgreSQL thật và provider điều khiển.
- Không tuyên bố sẵn sàng production hoặc đóng toàn bộ PAY-20; PAY-20 vẫn PARTIAL.

## Evidence PAY-23 — Hợp nhất Hủy giữ chỗ — 2026-12-13

Checkpoint này thay thế các giới hạn ở checkpoint trước: nút Hủy giữ chỗ tại EventDetail không còn chỉ gọi Registration trong mode SePay; hủy trước checkout không còn mặc định trả `409 PAYMENT_NOT_READY` khi chưa có invoice. Các mục Evidence trước được giữ làm lịch sử. Phạm vi này không đóng PAY-22 hoặc toàn bộ PAY-20.

### RED, GREEN và mutation

Lượt backend HTTP RED đầu tiên có fixture tombstone dùng sai cột, sau đó đã sửa. Lượt RED sau khi sửa fixture có 4 FAIL / 10 PASS vì hủy trước checkout vẫn trả 409. Bộ kiểm thử backend tập trung cuối cùng đạt GREEN 34/34, bao gồm: hủy cục bộ, hủy đồng thời và lặp lại, rollback khi ghi outbox lỗi, ưu tiên tombstone hủy sự kiện, từng marker checkout tồn tại riêng, checkout thắng cuộc đua và chủ sở hữu thay đổi trong lúc chờ khóa event, chặn capture, kết quả provider chưa rõ và cuộc đua với thanh toán thành công. Các kiểm tra marker và chủ sở hữu được gọi trực tiếp trên PostgreSQL thật; không nới timeout hoặc assertion. Frontend RED ban đầu do thiếu module, sau đó thiếu các export mới; bằng chứng chỉ có trong đầu ra công cụ, không có tệp log RED gốc và không được tính là RED do assertion. Kiểm thử bổ sung cho chặn thao tác đồng thời có implementation từ trước nên PASS ngay.

Mutation backend lượt đầu bắt được 4/6 lỗi cố ý; hai mutation bỏ kiểm tra invoice và chủ sở hữu dưới khóa chưa bị bắt vì bộ test chưa gọi trực tiếp đúng đường. Sau khi bổ sung test, cả 2/2 mutation còn lại đều bị bắt bằng assertion, đạt tổng cộng 6/6. Frontend bắt được 3/3 mutation bằng assertion: fallback DELETE, chặn thao tác đồng thời và kiểm tra phiên/sự kiện; không tính lỗi biên dịch là bắt được mutation. Source được khôi phục nguyên byte; bộ frontend tập trung đạt 17/17.

Review backend trên source đã khôi phục không phát hiện HIGH, CRITICAL hoặc MEDIUM có ảnh hưởng đáng kể trong đường đã rà. Review frontend ghi nhận một MEDIUM: kết quả lấy vé đang chờ của giữ chỗ cũ có thể ghi đè màn hình thành công của lần đặt vé miễn phí mới. Test trình duyệt local với phản hồi điều khiển đã tái hiện bằng AssertionError: kết quả lấy vé cũ ghi đè vé miễn phí mới. Sau khi xóa activeReservation và cập nhật phaseRef đồng bộ ở nhánh miễn phí, lượt GREEN PASS. Đây là fixture local riêng, không phải bằng chứng SePay hay toàn bộ free E2E qua các service. Bản sửa frontend này được bổ sung sau gate m1; backend không đổi, frontend được kiểm tra lại riêng trước commit. Đã có kiểm thử helper và lượt trình duyệt quay lại, tải lại, hủy; chưa có bộ kiểm thử hook bao phủ đầy đủ mọi thứ tự phản hồi.

### Browser SePay sandbox thực

| Nhánh              | Đối chiếu                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Trước checkout     | Reservation `b50dfc75-b202-4a4f-b468-508407bd928a`: chưa có invoice, Payment `PENDING` → lệnh hủy từ UI trả 200 → `FAILED / PROVIDER_CANCELLED`, một `PaymentFailed` đã publish → Reservation `RELEASED`; không có capture hoặc refund.                                                                                                                            |
| Sau QR             | Reservation `c6560aa5-e7d3-418e-9d8f-a6372c5aa8ec`, invoice `LAMUd8ccb97d5f9a419d98ae376dd72fef3e`: quay lại và tải lại vẫn khôi phục đúng đơn `HELD`; đóng hộp xác nhận không gửi POST hủy. Provider `AUTHENTICATION_NOT_NEEDED` → hủy tại EventDetail trả 200 → provider `CANCELLED`, Payment `FAILED` → Reservation `RELEASED`; một `PaymentFailed` đã publish. |
| Đã thanh toán      | Reservation `37de1158-f536-4a4b-8a91-077c45ed652d`, invoice `LAMU9fe04d360a934909bbc889d46ef72a5b`: nút giả lập của SePay → `CAPTURED` → một capture và `PaymentSucceeded` → Reservation `CONFIRMED`, vé `ISSUED`. Lệnh hủy trả `409 PAYMENT_NOT_PENDING`, giữ nguyên vé và receipt; không có refund.                                                              |
| Tồn kho và request | `capacity = 3`, `sold = 1`, `reserved = 0`, `available = 2`; không có request DELETE reservation, có 3 POST tạo reservation cho 3 đơn. GET cuối ghi nhận hai đơn `RELEASED / FAILED`, một đơn `CONFIRMED / SUCCEEDED`.                                                                                                                                             |

Có 20 ảnh UI thật cùng JSON đã loại dữ liệu nhạy cảm, gallery và báo cáo tại `C:/Users/NGOCTHAO/.codex/visualizations/2026/12/12/01a26a63-fc7e-7280-b9bd-d9bbb9165614/unified-hold-cancel-2026-12-13`. Ảnh 16a ghi nhận checkout trả 404 sau 3 lần gọi, với tổng thời gian chờ giữa các lần là 900 ms, do Payment chưa tạo xong bản ghi; bấm thử lại sau đó thành công. Không che lỗi hoặc tạo giữ chỗ mới. Nhánh QR không bấm hủy tại SePay; backend đã chuyển provider từ trạng thái chờ sang `CANCELLED`. Không dùng endpoint simulate của Payment; chưa kiểm chứng tiền production, danh tính người gửi hoặc hoàn tiền ngân hàng E2E.

Project thử nghiệm `lamu-unified-cancel-1797135428658` đã được dọn, còn 0 container, 0 network và 0 volume. Lần dọn đầu thất bại an toàn khi compose down chưa hoàn tất; thử lại sau khi dừng xong đạt PASS. Không dùng `down -v`, không tác động stack hotel, không đọc hoặc in tệp môi trường.

### Gate tuần tự

| Gate     | Kết quả                                                                                      | Coverage statements/branches/functions/lines |
| -------- | -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Checkout | 54/54 suite PASS; 748/748 test PASS                                                          | 95.38 / 92.5 / 96.34 / 96.51                 |
| DB       | 49/49 suite PASS; 712/712 test PASS                                                          | 95.25 / 92.18 / 96.34 / 96.37                |
| m1       | 97 suite PASS, 1 suite skipped (98 tổng cộng); 989 test PASS, 3 test skipped (992 tổng cộng) | Toàn cục: 90.74 / 86.85 / 87.72 / 91.84      |
| Frontend | 83 test PASS; typecheck và build với real + SePay PASS                                       | Không suy coverage frontend từ backend       |
| Khác     | Contracts, workspace typecheck, format và git diff check PASS                                | Không áp dụng                                |

Log nằm tại `Temp/lamu-unified-cancel/gates` và các tệp GREEN/mutation tương ứng. Mười kiểm tra tuần tự đã PASS tại checkpoint này. Không hạ ngưỡng coverage, bỏ test hoặc nới assertion; các skip hiện hữu được giữ nguyên theo log m1. Tài liệu được cập nhật sau lượt gate; kiểm tra format, diff và 29 test docs guard/discovery/Gateway sau chỉnh sửa đã PASS. Các số liệu backend thuộc lượt gate chính; bản sửa race vé miễn phí được kiểm bằng browser RED/GREEN và lượt frontend riêng được ghi bên dưới.

Audit hiện tại không đổi: 0 CRITICAL, 3 HIGH, 18 MODERATE và 1 LOW; các cảnh báo phụ thuộc vẫn còn mở. Kết quả commit, push và PR chỉ được ghi ở bàn giao sau khi thực hiện; không suy PASS từ việc tiến trình nền đã thoát. `202` vẫn là kết quả chưa rõ, không lưu ý định hủy bền vững. Con trỏ phục hồi chỉ có phạm vi cùng tab và phiên. Toàn bộ các luồng E2E vé miễn phí, hết hạn, hủy sự kiện, không bán vượt tồn kho, mất kết nối, production và hoàn tiền ngân hàng vẫn NOT RUN.

Sau bản sửa frontend bổ sung: typecheck, 83/83 unit, build real+SePay, contracts, format/diff và 29 kiểm thử runbook/discovery/Gateway đều PASS. Backend không đổi so với lượt gate chính. Browser fixture ban đầu không dựng được CSS trong thư mục tạm; các lỗi setup được tách khỏi lượt RED assertion hợp lệ và GREEN trên frontend local trực tiếp. Log tại Temp/lamu-unified-cancel/post-fix và synthetic-booking-race; không nới timeout/assertion của các suite hiện hữu.

## Evidence PAY-23 — Chờ checkout và thử lại — 2026-12-13

Thay đổi chỉ nằm ở frontend; không đổi backend, contract, cấu hình, migration hoặc cơ chế thử lại khi hủy. Luồng chuẩn bị checkout chỉ tự thử lại khi nhận HTTP 404, với tối đa 6 lần gửi. Các khoảng chờ lần lượt là 500, 1000, 2000, 3000 và 4000 ms, tổng cộng 10,5 giây. Ngân sách 12 giây bao gồm các lệnh POST và khoảng chờ, nên mạng chậm có thể khiến luồng dừng trước lần gửi thứ 6. Khi hết lượt hoặc hết thời gian, người dùng có thể thử lại với cùng giữ chỗ; không tạo giữ chỗ mới hoặc chuyển sang DELETE.

Nút Thử lại sau khi hết lượt hoặc hết ngân sách và đường khôi phục chuyển trang đều đọc GET mới của cùng giữ chỗ trước khi cho phép chuẩn bị checkout tiếp. GET này dùng timeout 10 giây hiện có của API client và nằm ngoài ngân sách 12 giây của helper. Lỗi mạng hoặc form không hợp lệ chỉ hiển thị BookingError; nút thanh toán thông thường có thể bắt đầu lượt chuẩn bị mới mà không qua bước GET dành riêng cho nút Thử lại. Với HTTP 409, luồng đọc lại giữ chỗ bằng GET trong cùng khóa thao tác. Mỗi POST vẫn được backend kiểm tra trạng thái `PENDING` và xử lý invoice theo cơ chế idempotent. Cơ chế làm mới phiên đăng nhập của API client được giữ nguyên và xử lý riêng; giới hạn readiness không có nghĩa là mọi HTTP 401 chỉ dẫn đến một request.

Sau khi gửi form, luồng giữ khóa chặn thao tác đồng thời và hiển thị “Đang mở SePay”. Sau 5 giây, nếu trang vẫn mở, người dùng có thể chọn khôi phục bằng GET mới trước khi thử lại; khi quay về từ BFCache, sự kiện `pageshow` cũng kích hoạt GET để khôi phục. Khi GET xác nhận trạng thái cuối (`CONFIRMED` hoặc `RELEASED`), checkout bị vô hiệu hóa trước khi chờ tải vé. Đồng hồ hết hạn phía client chỉ dừng checkout, không tự chuyển giữ chỗ sang `RELEASED` hoặc xóa con trỏ phục hồi. Luồng hủy vẫn giữ cơ chế thử lại 3 lần, với tổng khoảng chờ 900 ms.

### RED/GREEN, mutation và review

Lượt RED đầu tiên của helper thất bại vì module chưa tồn tại; lượt GREEN có 24 kiểm thử PASS. Kiểm thử dispatch ban đầu đặt assertion trong callback nên lỗi bị bắt bởi luồng xử lý lỗi; kiểm thử đã được sửa để kiểm tra số lần gọi ở bên ngoài. Assertion RED xác nhận đã có 1 lần gọi thay vì 0; sau khi thêm điều kiện kiểm tra ngay trước dispatch, kiểm thử chuyển sang GREEN. Lỗi bất ngờ khi chờ cũng có lượt RED hợp lệ, sau đó được phân loại thành `ERROR`. Coverage của helper theo thứ tự statements/branches/functions/lines là 100 / 90.74 / 100 / 100; có kiểm thử hàm chờ mặc định cả khi hoàn thành và khi bị hủy. Cả 8/8 mutation R1..R8 đều bị bắt bằng assertion, và các tệp được khôi phục đúng từng byte trước khi chạy format. Các mutation bao phủ: lọc HTTP 404, số lần gửi tối đa, thời gian đã trôi qua, form về muộn, phạm vi hợp lệ tại dispatch, deadline, giới hạn khoảng chờ theo ngân sách còn lại và thời điểm đúng bằng deadline.

Các kịch bản trình duyệt với phản hồi điều khiển đạt 7/7 PASS: khóa thao tác khi chuyển trang; giải phóng khóa khi gửi form ném lỗi; trạng thái thanh toán `null`, retry 404 thành công và bấm đúp; hết lượt rồi thử lại thủ công với cùng ID; quan sát trạng thái cuối trước khi chờ vé; đăng xuất rồi loại bỏ form về muộn; HTTP 409 rồi GET lại cùng giữ chỗ. Lượt RED hợp lệ của kịch bản chuyển trang thất bại tại assertion vì nút hủy vẫn còn được bật. Các lỗi thiết lập CSS, font hoặc phân tích TypeScript không được tính là RED về hành vi. Không thay timeout hoặc assertion của kiểm thử cũ, không thêm skip. Review chỉ đọc diff cuối không ghi nhận CRITICAL, HIGH hoặc MEDIUM có ảnh hưởng đáng kể; reviewer không chạy lại kiểm thử.

### Live sandbox: không gộp hai fixture

- **Giữ chỗ cũ:** `4a8d61da-6d71-4a48-85a0-4140bd611b94`. Khi worker bị tạm dừng, đã quan sát 12 phản hồi HTTP 404 qua 2 chu kỳ trên cùng ID. Worker khởi động lại mất hơn 12 giây, vượt ngân sách readiness; sau đó trình duyệt gặp `ERR_NETWORK_CHANGED` khi chuyển sang nhà cung cấp. Runtime và dịch vụ ngừng trong khoảng gián đoạn; bộ đệm HTTP cũ bị mất, nên số liệu trước đó được ghi rõ là lấy từ đầu ra công cụ đã có. Sau khi phục hồi: Registration ở trạng thái `RELEASED` do hết hạn; Payment vẫn `PENDING`, capture 0, refund 0; trạng thái phía SePay là `MISSING`. Không có bằng chứng thanh toán thành công hoặc nhà cung cấp đã hủy đơn này.
- **Giữ chỗ mới, tạo sau khi đơn cũ đã `RELEASED`:** `9016f210-8d40-4f6a-bc3e-bf3d9968b462`, invoice `LAMU2c3c82c25e404152b12cf9e6207814f3`. Lượt này có 1 POST tạo giữ chỗ, 1 checkout trả HTTP 200 ngay và 0 DELETE; không chứng minh retry tự động từ 404 thành công. QR trị giá 2000 VND được thanh toán qua nút Giả lập của SePay, sau đó provider báo `CAPTURED`. Payment chuyển sang `SUCCEEDED`, ghi receipt và 1 capture, đồng thời phát `PaymentSucceeded` với trạng thái đã published; Registration chuyển sang `CONFIRMED` và có 1 vé `ISSUED`. Tồn kho cuối: capacity 3, sold 1, reserved 0, available 2.
- **Ảnh và bản ghi:** 16 ảnh UI của lượt sandbox thật được tách khỏi 7 ảnh của kịch bản điều khiển; các kịch bản điều khiển không gọi nhà cung cấp. JSON đã lọc dữ liệu nhạy cảm, gallery và báo cáo nằm tại `C:/Users/NGOCTHAO/.codex/visualizations/2026/12/12/01a26a63-fc7e-7280-b9bd-d9bbb9165614/checkout-readiness-2026-12-13`. Bản ghi của lượt mới được lưu liên tục, không chứa token, khóa hoặc form đã ký. Không có ảnh QR của lượt cũ và không dựng ảnh lỗi mạng giả. Kết quả dọn tài nguyên của project riêng `lamu-checkout-readiness-1797147779052` là 0 container, 0 network và 0 volume được dọn; không chạy `down -v`, không tác động project `hotel`, không đọc hoặc in nội dung `.env`.

### Gate tuần tự

| Gate              | Kết quả                                                                                       | Coverage statements/branches/functions/lines |
| ----------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Checkout          | 748 kiểm thử PASS trong 54 suite; không skip                                                  | 95.38 / 92.50 / 96.34 / 96.51                |
| DB                | 712 kiểm thử PASS trong 49 suite; không skip                                                  | 95.25 / 92.18 / 96.34 / 96.37                |
| m1                | 989 kiểm thử PASS, 3 kiểm thử skip có từ baseline; 97 suite PASS, 1 suite skip có từ baseline | Global: 90.74 / 86.85 / 87.72 / 91.84        |
| Frontend          | 107 kiểm thử PASS; typecheck và build ở chế độ real + SePay PASS                              | Helper riêng: 100 / 90.74 / 100 / 100        |
| Các kiểm tra khác | Contracts, typecheck workspace, format và diff đều PASS                                       | Không áp dụng                                |

Log của các gate nằm tại `Temp/lamu-checkout-readiness/gates`; log RED/GREEN, mutation, coverage và kịch bản điều khiển được lưu riêng. Cả 10 kiểm tra tuần tự đều PASS trước lượt cập nhật tài liệu này. Không hạ ngưỡng, bỏ kiểm thử hoặc nới timeout; các skip có từ baseline trong log m1 được giữ nguyên. Kết quả kiểm tra sau khi sửa tài liệu được ghi riêng trong bàn giao khi đã thực hiện. Audit, commit, push và PR chỉ được ghi nhận sau khi thực hiện; không suy ra số liệu audit mới từ các gate trên. Phạm vi này không xác nhận production, danh tính người trả tiền, hoàn tiền ngân hàng, toàn bộ PAY-20/PAY-22 hoặc ý định hủy bền vững mới.
