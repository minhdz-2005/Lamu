# Kế hoạch kiểm thử Payment Service

## Phạm vi triển khai PAY-02 — 2026-11-30

PAY-02: **VERIFIED foundation; mandatory CONSTRAINTS gates PASS**. Đã kiểm HTTP/config/startup, workspace/toolchain, real PostgreSQL/RabbitMQ readiness và outage/recovery; full root regression PASS 36 suites / 226 tests, 0 fail (1 suite / 3 optional provider tests skip theo baseline). Dependency audit bổ sung vẫn FAIL 4 HIGH kế thừa từ baseline; không coi repository vulnerability-free. Không triển khai PAY-03, schema/migration Payment, nghiệp vụ, consumer hoặc worker; không commit/push. Xem [evidence nghiệm thu hiện hành](PAYMENT_TEST_PLAN.md#tái-kiểm-tra-pay-02-trên-hạ-tầng-biệt-lập--2026-11-30). Các snapshot trước được giữ làm lịch sử; không suy nghiệm thu foundation thành toàn Stage 1 Done.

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
| TC-PAY-26 / TC-26 | E     | Free amount0.00                                                           | Create free booking                                                                                                             | Không tạo payment                                                                          | 20    |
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

Known limitations: expiry guard không chặn mọi delayed success delivery; không exactly-once/FIFO từ BIGSERIAL/prefetch1; partial refund không HTTP intent-idempotent; chỉ retry known-aborted TX, không ambiguous commit. PAY-14 trước success acceptance; PAY-22 vẫn STRETCH.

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
| Payment coverage                  | Statements98.31%, branches96.22%, functions96.29%, lines98.09%; tất cả >=80%      | Entry main.ts excluded theo convention root; entrypoint được child-process smoke test riêng                                                                                        |
| npm run typecheck                 | PASS sau workspace wiring                                                         | Root build/runtime/Identity/Gateway/Payment và test types                                                                                                                          |
| npm run contracts:check           | PASS                                                                              | Artifacts không đổi                                                                                                                                                                |
| npm run format:check              | PASS                                                                              | Payment source đã trong glob                                                                                                                                                       |
| Full npm test                     | FAIL:22 suites failed,13 passed,2 skipped;125 failed,79 passed,25 skipped         | Chạy với explicit synthetic test URL127.0.0.1:1 vì không có test DB; các integration failures báo DB unreachable/ECONNREFUSED. Không production DB, không hạ gates/skip thêm tests |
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

Security review bổ sung: lock entries ở HEAD và working copy cùng effect 3.20.0, @prisma/config, prisma và @prisma/client 7.10.1; PAY-02 không đưa advisory vào mới. Payment/shared runtime không import Prisma/effect, không thấy TemplateLiteral usage trong app hoặc @prisma/config đã cài; chưa chứng minh exploitability qua Payment. [Advisory upstream](https://github.com/Effect-TS/effect/security/advisories/GHSA-7589-6fvf-x4pw) đã có patch effect 3.22.1; npm audit vẫn báo không có fix tự động cho dependency chain đang pin. Đây là inherited risk, không phải kết luận vulnerability-free. Không upgrade hoặc suppress advisory trong PAY-02. Audit không có trong bảng gates bắt buộc của CONSTRAINTS, nhưng được báo riêng để không che kết quả FAIL.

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

Lần full npm run test:m1 sau explicit NEXT_PUBLIC_AUTH_MODE=real hoàn tất trong 237.478s: 35 suites PASS, 1 failed, 1 skipped (36/37 suites được chạy); 225 tests PASS, 1 failed, 3 skipped trên 229 tests. Global coverage statements90.64%, branches86.79%, functions90.36%, lines91.62%, tất cả >=80%; Payment metrics không đổi. Runner đã cleanup toàn bộ test containers trong finally.

Sole failure là frontend-auth-browser F02 tại line920: expected copy cho bounded session-lock timeout không render. Diagnostic ME password case trước đó nay PASS11.128s, xác nhận build-mode environment đã được khắc phục. Root cause mới: frontend withSessionLock throw plain Error khi timeout, formatIdentityError sanitize plain Error thành generic message nên mất expected timeout copy. Đang thực hiện sửa tối thiểu theo TDD cho trusted typed timeout và phải chạy lại full regression; chưa chuyển PAY-02 sang VERIFIED/Done. Không triển khai nghiệp vụ Payment/PAY-03.

### Lịch sử: TDD fix browser session-lock timeout — chờ full regression

Đã sửa tối thiểu bốn file frontend/src/lib/auth.ts, frontend/src/lib/errors.ts, frontend/tests/auth.test.ts và frontend/tests/client.test.ts. Trusted SessionLockTimeoutError mang loại lỗi riêng; formatter chỉ dùng instanceof để trả copy hằng đã định, không hiển thị Error.message tùy ý. Arbitrary errors và lỗi giả name vẫn nhận generic message. Fixture browser F02 hiện hữu không thay đổi.

TDD RED đã quan sát unit nhận generic copy thay vì timeout copy; focused GREEN 2/2. Sau fix, frontend typecheck PASS, unit45/45 PASS; coverage mới statements/lines89.34%, branches86.62%, functions87.89%; explicit real frontend build PASS11/11 trang. Independent code review PASS, không có blocking finding.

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
