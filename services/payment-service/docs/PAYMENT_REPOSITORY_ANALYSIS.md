# Payment Service — Phân tích repository

## Phạm vi triển khai PAY-02 — 2026-11-30

PAY-02: **VERIFIED foundation; mandatory CONSTRAINTS gates PASS**. Đã kiểm HTTP/config/startup, workspace/toolchain, real PostgreSQL/RabbitMQ readiness và outage/recovery; full root regression PASS 36 suites / 226 tests, 0 fail (1 suite / 3 optional provider tests skip theo baseline). Dependency audit bổ sung vẫn FAIL 4 HIGH kế thừa từ baseline; không coi repository vulnerability-free. Không triển khai PAY-03, schema/migration Payment, nghiệp vụ, consumer hoặc worker; không commit/push. Xem [evidence nghiệm thu hiện hành](PAYMENT_TEST_PLAN.md#tái-kiểm-tra-pay-02-trên-hạ-tầng-biệt-lập--2026-11-30). Các snapshot trước được giữ làm lịch sử; không suy nghiệm thu foundation thành toàn Stage 1 Done.

Snapshot giai đoạn phân tích/phê duyệt trước implementation (lịch sử): Ngày khảo sát: 2026-11-30. Scope: analysis/documentation, chưa implementation.

## Phê duyệt DEC-12 đến DEC-21 — 2026-11-30

Người dùng đã phê duyệt trực tiếp trong chat: “Tôi phê duyệt DEC-12 đến DEC-21 theo khuyến nghị, chọn A cho DEC-15 và các lựa chọn cụ thể đã nêu ở DEC-16/17.” Nguồn quyết định hiện hành: [ADR-0010 — Payment reliability và data decisions](../../../docs/adr/0010-payment-reliability-and-data-decisions.md). Owner quyết định: người dùng/phụ trách Payment; approval evidence là chỉ thị trên, không suy thành review của các service owner chưa thực hiện. DEC-12..DEC-21 là **ACCEPTED**. Các lần mô tả PROPOSED trước đó là lịch sử đề xuất.

Chấp thuận thiết kế trước đây không cấp quyền implementation; chỉ thị sau đó cho phép riêng PAY-02. Schema/migration, canonical API/event artifacts và nghiệp vụ vẫn chưa được yêu cầu triển khai. Business runtime Payment vẫn SPECIFICATION ONLY; tests/migration/concurrency/recovery/E2E chưa chạy vẫn NOT RUN. Test cases 33..48, file/harness chưa có và STRETCH vẫn giữ nhãn kế hoạch/PROPOSED khi phù hợp. Gates cần bằng chứng thực thi vẫn bắt buộc.

## Snapshot trước PAY-02 và authority

Branch `feature/payment`, HEAD `033ec12b964ab3e92e84844e4cf0466eec362727`; input baseline `d538e3361ceff1f71af49a22b1e907383ba02f5b`. Hai input [Excel](../../../docs/Lamu_Payment_Product_Backlog.xlsx), [Word](../../../docs/Lamu_Payment_Product_Backlog.docx) giữ nguyên. User cho cập nhật 10 tài liệu, không code; DEC-12..DEC-21 đã ACCEPTED theo ADR-0010.

| Nguồn                                                                                                                                     | Authority                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [AGENTS](../../../AGENTS.md), [CONSTRAINTS](../../../CONSTRAINTS.md)                                                                      | Boundaries và quality floor; không hạ bar                                     |
| [ADR index](../../../docs/adr/README.md), ADR-0001/0007/0008/0009                                                                         | ACCEPTED; DEC-01..DEC-11 đã accepted                                          |
| [Business Rules](../../../docs/business-rules.md)                                                                                         | Canonical BR meanings                                                         |
| [OpenAPI](../../../shared/contracts/http/payment.openapi.json), [event catalog](../../../shared/contracts/events/payment.catalog.v1.json) | Payment contracts freeze theo ADR-0009; chưa runtime                          |
| [Architecture](../../../docs/architecture.md), [catalog](../../../docs/api/catalog.md), [messaging](../../../docs/api/messaging.md)       | Đọc cùng ADR, ghi conflicts; banner draft chung không phủ nhận Payment freeze |
| Event context draft                                                                                                                       | DRAFT boundary khác; Payment không dùng theo DEC-06                           |
| Excel/Word                                                                                                                                | Giữ ID và scope, reconcile decisions draft cũ                                 |
| README/source/mock                                                                                                                        | Bằng chứng hiện trạng; không tự thay approved contract                        |

## Trạng thái baseline trước PAY-02

| Thành phần                      | Status                                  | Evidence / giới hạn                                                                                          |
| ------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Gateway                         | IMPLEMENTED cho Identity/JWT/proxy      | gateway/src/app.ts; không Payment public route                                                               |
| Identity                        | IMPLEMENTED                             | Nest modules/Prisma migrations/auth/org/RBAC/media/recovery/outbox; toàn runtime NOT RUN phiên này           |
| Shared runtime                  | IMPLEMENTED                             | index.ts/contracts.ts/identity-headers.ts; technical helpers                                                 |
| Payment                         | PLACEHOLDER runtime; SPECIFICATION ONLY | src/tests/migrations chỉ README,10 tài liệu/contracts; không manifest/source.ts/Prisma schema/SQL/Dockerfile |
| Event/Registration/Notification | PLACEHOLDER trong checkout              | README layers/tests/migrations; không suy tiến độ remote branches                                            |
| Frontend                        | IMPLEMENTED UI + MOCK business          | apiClient.ts:18–24; store.ts:440–473,537 không backend evidence                                              |
| Infrastructure                  | IMPLEMENTED CONFIGURATION               | Compose có 5 PostgreSQL/Rabbit/Identity/Gateway; process/bindings thật UNVERIFIED                            |
| tests/scripts                   | IMPLEMENTED baseline                    | Chưa Payment business harness                                                                                |

Stack: Node>=24.11<25; npm khai báo11.17.0; Nest11.2.10; TS5.9.3; Prisma7.10.1; Jest30.5.2; Ajv8.20.0; Postgres16; Rabbit Compose4.4.0. Giữ CommonJS/Node16/decorator metadata. Không copy Nest12 API hoặc đổi package manager từ skill.

Root package.json:6–10,16–25 chỉ workspace/build/format Gateway/Identity/Runtime. jest.config.cjs:2,14–22 chỉ root tests và coverage ba workspace; tsconfig.tests.json:7–12 chưa Payment. Root green không nghiệm thu Payment. Không thấy .github trong checkout; CI ngoài repo UNVERIFIED. payment-db chỉ backend:5432, không host port map. Không đọc .env hoặc truy cập DB.

## Finding register

Line references của PAYMENT docs dưới đây là baseline HEAD trước khi viết lại; dùng heading/Git baseline để truy nguyên. Đây là design gaps, không tuyên bố runtime defects đã quan sát.

| ID/Severity | Evidence                                        | Description/Impact                                                  | Recommendation/Verification                                                                                                                            | PAY gốc     |
| ----------- | ----------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| F-01/HIGH   | Excel Backlog A2:N26; Word §4; refined cũ:12–33 | 20/25 IDs đổi nghĩa, PAY-21 MUST docs thành REST STRETCH            | Khôi phục mapping toàn bộ 10 tài liệu; exact ID-title check                                                                                            | 01–25       |
| F-02/HIGH   | requirements cũ:9–23; BR:123–140                | BR-PAY-01..BR-PAY-05 lệch; dedupe/money sai rule                    | Unique: BR-PAY-01; mock: BR-PAY-02; terminal: BR-PAY-03; late: BR-PAY-04; pending cancel: BR-PAY-05; dedupe: BR-ASY-02; money: BR-FMT-11; trace review | 01,05–17,19 |
| F-03/MEDIUM | Word PAY-16; ADR-0009:12                        | Resolver dependency cũ tạo blocker giả                              | Bỏ Payment resolver, giữ Identity EVENT check; integration verification                                                                                | 16,20       |
| F-04/HIGH   | technical cũ:20; architecture:221               | Due occurred_at+delay trái delay sau consumption                    | DEC-12 ACCEPTED; delayed-delivery/restart tests                                                                                                        | 03,05,07    |
| F-05/HIGH   | architecture design cũ:54; technical cũ:37      | Tombstone không tự serialize absent-payment race                    | DEC-13 ACCEPTED; event lock/statement snapshot; two-session barrier                                                                                    | 05,15,17    |
| F-06/HIGH   | OpenAPI:188–261; technical cũ:73                | Partial refund intent không retry-idempotent dù không over-refund   | Không retry ambiguous response; ops reconciliation; DEC-15 ACCEPTED phương án A, giữ contract/ops reconciliation                                       | 13,16,19    |
| F-07/HIGH   | architecture:227–229; messaging §9              | Success settle trước hạn nhưng giao sau expiry vẫn cần compensation | Fault test broker outage qua expiry; ops refund DEC-20; auto STRETCH                                                                                   | 10,16,20    |
| F-08/HIGH   | package:6–25; jest:2,14; TS includes            | Gates bỏ Payment                                                    | Wire build/discovery/types/coverage/format; inspect source reports                                                                                     | 02,19       |
| F-09/MEDIUM | requirements cũ:21; outbox schema               | BIGSERIAL không global FIFO/relay ownership                         | DEC-14 single active relay/no-overlap ACCEPTED; crash-confirm-before-mark                                                                              | 10,18,19    |
| F-10/MEDIUM | Word §6; technical cũ§1                         | idempotency_key/providerref/reason/correlation type chưa reconcile  | DEC-16 đã chốt column ledger; schema assertions trước migration; schema check                                                                          | 03          |
| F-11/MEDIUM | messaging metadata; technical cũ:19–21          | Causation restart và transport timestamp chưa rõ                    | DEC-17 mapping; broker properties test                                                                                                                 | 04,07,10    |
| F-12/MEDIUM | technical cũ:18,83; cancellation schema         | Reason dài 300 ký tự thêm prefix overflow; mass cancel chưa bounded | DEC-19 short reason/full tombstone, volume/recovery tests                                                                                              | 15          |
| F-13/MEDIUM | implementation cũ:17                            | Scope cũ cấm sửa verification config cần thiết                      | Scoped root wiring trong plan, không lower threshold                                                                                                   | 02,19       |
| F-14/MEDIUM | Payment README:28–32                            | Gateway/refund/probe prose drift                                    | Theo canonical; README ngoài 10 file chưa sửa, follow-up PAY-21                                                                                        | 12,16,18,21 |
| F-15/MEDIUM | test plan cũ:5–19                               | Thiếu records/data/evidence/aliases                                 | Catalog đầy đủ, runtime NOT RUN                                                                                                                        | 19–21       |

Root architecture còn bốn bảng legacy; ADR-0009 đã thêm cancelled_events. Không chọn overview cũ để bỏ accepted table. Identity M3 dùng exchange `lamu.events` và queue `identity.m3.delivery.v1`; Payment dùng `luma.payment`, `luma.registration`, `luma.event` theo exact catalog. Không sao chép topology Identity sang Payment.

## Evidence, blockers và navigation

Phiên analysis ngày 30/11/2026 đã chạy contracts:check PASS và focused Jest payment-runtime-contracts.spec.ts --no-cache PASS: 1 suite / 4 tests. Chỉ helpers/static contracts, không phải 32 business cases. Independent 17 công thức Excel khớp cached values; native Excel recalculation NOT RUN. Full build/typecheck/test/coverage/migration/Compose/E2E NOT RUN vì artifacts/data mutation ngoài scope. Kết quả kiểm tài liệu mới được ghi riêng, không biến historical evidence thành Payment runtime PASS. Trong đợt cập nhật 10 tài liệu ngày 2026-11-30, parent đã chạy lại `npm run contracts:check`: PASS. Hai input Excel/Word có SHA256 không đổi. Full test/build vẫn NOT RUN; kết quả kiểm liên kết, IDs và Markdown được báo riêng khi hoàn tất.

Snapshot blockers trước PAY-02: runtime Payment/harness chưa có; Event/Registration/Notification thật chưa có trong checkout; frontend business mock; DEC-12..DEC-21 đã ACCEPTED, không còn blocker phê duyệt các decision này; chưa velocity/capacity. Event resolver không là Payment blocker. Stage 0 docs được cập nhật theo user approval; implementation vẫn chưa được phép.

Đọc [requirements](PAYMENT_REQUIREMENTS_ANALYSIS.md), [backlog](PAYMENT_PRODUCT_BACKLOG_REFINED.md), [architecture](PAYMENT_ARCHITECTURE_DESIGN.md), [technical](PAYMENT_TECHNICAL_SPECIFICATION.md), [plan](PAYMENT_IMPLEMENTATION_PLAN.md), [tests](PAYMENT_TEST_PLAN.md), [decisions](PAYMENT_DECISION_REGISTER.md), [standards](PAYMENT_ENGINEERING_STANDARDS.md), [traceability](PAYMENT_TRACEABILITY_MATRIX.md). Không tạo docs tree trùng lặp.

## Lịch sử phê duyệt

- 2026-11-30: Người dùng phê duyệt DEC-12..DEC-21 theo khuyến nghị, chọn A cho DEC-15 và chi tiết DEC-16/17; đồng bộ ADR-0010 và ACCEPTED. Không code/migration/contract change hoặc runtime verification.

## Hiện trạng PAY-02

Payment đã có manifest @lamu/payment, tsconfig, config/app/main, health controller và readiness adapter (pg SELECT1, AMQP handshake; không schema/topology). Root workspaces/build/types/coverage/format đã include Payment, test discovery giữ root tests. setupHttp shared chỉ thu hẹp type xuống rateLimit/authRateLimit, không đổi Identity/Gateway behavior. Lockfile cập nhật offline bằng packages đã có; không nâng version. Health/startup/schema độc lập: không tạo bảng/Prisma hoặc payment business endpoint. Real PostgreSQL/RabbitMQ readiness, outage/recovery và sanitized credential failures đã PASS qua harness biệt lập; full regression trên disposable Identity DB PASS 36 suites / 226 tests, 0 fail; mandatory CONSTRAINTS gates PASS, dependency audit bổ sung vẫn FAIL 4 HIGH kế thừa từ baseline; xem Test Plan.
