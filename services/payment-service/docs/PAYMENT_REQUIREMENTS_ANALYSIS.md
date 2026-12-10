# Phân tích yêu cầu Payment và đối chiếu nguồn

## Phạm vi triển khai Stage 2 PAY-04 — 2026-12-02

**Checkpoint PAY-05 — 2026-12-10: IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** ReservationCreated hợp lệ tạo đúng một payment PENDING (hoặc FAILED `EVENT_CANCELLED` khi tombstone đã tồn tại) trong một transaction READ COMMITTED: event advisory lock → marker `processed_messages` → so sánh immutable payload → insert; consumer chỉ ACK sau commit. Worker opt-in chỉ subscribe `payment.checkout`. [Evidence PAY-05](PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Chưa đóng Stage 2: chưa PAY-06/10/15/17 đầy đủ, settlement, refund, Outbox relay hoặc handler `EventCancelled`; các cancellation race tests chỉ là SQL fixture. Banner PAY-04 ngay dưới là snapshot lịch sử.

PAY-04 **technical messaging foundation IMPLEMENTED / VERIFIED**; chưa runtime startup/domain handlers/transactional dedupe/Outbox relay và chưa triển khai PAY-05. Người dùng đã cho phép chia nhỏ commit và push riêng PAY-04. Base trước các commit này là cb01f2b, đã merge main@19d8530 (PR #12). [Checkpoint hiện hành](PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02) ghi re-verification và giới hạn; snapshot trước push: final pre-push hook/push outcome PENDING; actual hook và remote outcome được báo trong chat. Các câu no commit/push, HEAD b2add83 và evidence ngày 2026-12-01 bên dưới là snapshot lịch sử, không còn là permission blocker. IDs và các quyết định ACCEPTED giữ nguyên.

Snapshot giai đoạn phân tích/phê duyệt trước implementation (lịch sử): Cập nhật 2026-11-30. Chỉ cập nhật tài liệu theo chấp thuận của người dùng; chưa triển khai code/schema/migration. DEC-01..DEC-11 là ACCEPTED theo ADR-0009; DEC-12..DEC-21 đã ACCEPTED theo ADR-0010. Người dùng đã phê duyệt rõ các quyết định này; implementation vẫn chưa được cho phép.

Nguồn: [Excel gốc](../../../docs/Lamu_Payment_Product_Backlog.xlsx), [Word gốc](../../../docs/Lamu_Payment_Product_Backlog.docx), [Business Rules](../../../docs/business-rules.md), [ADR-0009](../../../docs/adr/0009-payment-service-decisions.md), [HTTP canonical](../../../shared/contracts/http/payment.openapi.json), [event catalog](../../../shared/contracts/events/payment.catalog.v1.json).

## Phê duyệt DEC-12 đến DEC-21 — 2026-11-30

Người dùng đã phê duyệt trực tiếp trong chat: “Tôi phê duyệt DEC-12 đến DEC-21 theo khuyến nghị, chọn A cho DEC-15 và các lựa chọn cụ thể đã nêu ở DEC-16/17.” Nguồn quyết định hiện hành: [ADR-0010 — Payment reliability và data decisions](../../../docs/adr/0010-payment-reliability-and-data-decisions.md). Owner quyết định: người dùng/phụ trách Payment; approval evidence là chỉ thị trên, không suy thành review của các service owner chưa thực hiện. DEC-12..DEC-21 là **ACCEPTED**. Các lần mô tả PROPOSED trước đó là lịch sử đề xuất.

Chấp thuận thiết kế trước đây không cấp quyền implementation; chỉ thị sau đó cho phép riêng PAY-02. Schema/migration, canonical API/event artifacts và nghiệp vụ vẫn chưa được yêu cầu triển khai. Business runtime Payment vẫn SPECIFICATION ONLY; tests/migration/concurrency/recovery/E2E chưa chạy vẫn NOT RUN. Test cases 33..48, file/harness chưa có và STRETCH vẫn giữ nhãn kế hoạch/PROPOSED khi phù hợp. Gates cần bằng chứng thực thi vẫn bắt buộc.

## Phương pháp và phạm vi đọc

Đã đối chiếu từng dòng 25 PBI giữa Excel Backlog!A2:N26 và Word §4; title/Epic/priority/scope/SP/sprint/dependency/toàn bộ User Story/AC/rule trace khớp sau chuẩn hóa dấu câu/paragraph. Không dùng tổng số để suy ra nội dung giống nhau. Đã đọc11 worksheets, 705 paragraph elements gồm ô bảng, 7 tables và footer Word. Không có hidden sheets/rows/columns; không comments/footnotes/endnotes/tracked changes trong Word. Không render hoặc xác minh page/layout; không dùng số trang suy đoán.

Excel gồm Tổng quan, Backlog, Epics, Sprint, Tests, Decisions, Dependencies, API, Events, DoR DoD, Nguồn. Toàn bộ17 formula cached values khớp tính độc lập; native Excel recalculation NOT RUN. Range dashboard cố định đếnrow 26 nên khi thêm PBI cần review range, không tự sửa workbook. Không ID trùng, không dependency ID ngoài tập gốc sau chuẩn hóa short IDs/ranges; dependency external được giữ thành integration condition, không coi là PBI.25 assignee/evidence trống;25 status To Do;32 testsNot Run.

| Chỉ số                    | Kết quả                                              |
| ------------------------- | ---------------------------------------------------- |
| PBI                       | 25;21MUST/105 SP;4STRETCH/34 SP;139 SPtổng           |
| Priority                  | P0:16/84 SP;P1:5/21 SP;P2:4/34 SP                    |
| Sprint gốc                | 1:4 PBI/18 SP;2:8/35;3:5/28;4:4/24;STRETCH không xếp |
| Epics / tests / decisions | 9 /32 /8 trong input                                 |

## Nguồn và authority

Accepted ADR0001/0007/0008/0009 cùng canonical BR, HTTP/event artifacts phải được reconcile rõ với input; không im lặng bỏ một nguồn khi conflict. ADR-0009:3 ghi Chấp nhận, ngày 2026-11-27; dòng7..17 chốt DEC-01..11. Banner DRAFT chung của catalog/messaging không phủ nhận acceptance Payment cụ thể ở ADR-0009:18. Input baseline main/d538e33 cũ hơn HEAD033ec12; quyết định Open trong input không phản ánh trạng thái current. Service README là supporting docs, existing implementation là evidence hiện trạng; mock frontend không phải runtime proof. event-context.draft.openapi.json vẫn DRAFT, không dependency Payment theo DEC-06.

## Cross-document validation

| Nội dung       | Excel                  | Word  | Kết quả                                            |
| -------------- | ---------------------- | ----- | -------------------------------------------------- |
| 25 PBI         | Backlog!A2:N26         | §4    | MATCH25/25tất cả trường nội dung                   |
| 32 tests       | Tests!A2:D33           | §7    | Scenario/expected/PAY khớp; ID prefix khác         |
| 8decisions     | Decisions!A2:E9        | §8    | Problem/proposal khớp; Excel thêm Open/related PAY |
| 6dependencies  | Dependencies!A2:D7     | §8    | Khớp; Excel thêm trạng thái                        |
| 9 Epics        | Epics!A2:C10           | §2    | ID/title khớp; Excel thêm goals                    |
| API/events     | API!A2:D7;Events!A2:F6 | §5    | Khớp; Word thêm envelope metadata                  |
| Sprint/DoR/DoD | Sprint;DoR DoD         | §9/10 | Khớp; Word giải thích acceptance gate              |
| 10 sources     | Nguồn!A2:B11           | §12   | Khớp                                               |

Word riêng có DB field summaries/idempotency_key/refund provider_reference, target folders, common envelope, gate late-refund trước nghiệm thu success và5 artifact names cũ. Mission hiện hành yêu cầu10 docs nên cập nhật10 file đã có. Excel riêng có dashboard/formulas, assignee/status/evidence, related PAY/status cho decisions/dependencies. Không có business conflict giữa hai input. Alias bắt buộc TC-PAY-01..32 (Excel) ↔ TC-01..32 (Word); không silently rename.

## Ma trận toàn bộ PBI

Repository evidence R1=package.json:6..17 (chưa Payment workspace);R2=services/payment-service/src/README.md (scaffold, không source .ts);R3=shared/contracts/http/payment.openapi.json:14..264;R4=shared/contracts/events/payment.catalog.v1.json:9..77;R5=docs/adr/0009-payment-service-decisions.md:7..18;R6=services/identity-service/src/modules/organizations/authorization.service.ts:17..84;R7=jest.config.cjs:2,14..22;R8=frontend/src/lib/apiClient.ts:18..24. Tất cả line references theo snapshot khảo sát033ec12; doc đang sửa có thể đổi dòng. Không suy từ R3/R4 thành runtime implemented.

| Backlog ID | Excel           | Word      | Repository Evidence | Validation Status        | Findings                                                      | Proposed Action                                                     |
| ---------- | --------------- | --------- | ------------------- | ------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------- |
| PAY-01     | Backlog!A2:N2   | §4 PAY-01 | R3,R4,R5            | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-02     | Backlog!A3:N3   | §4 PAY-02 | R1,R2,R3,R4         | VALID; cần executable AC | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-03     | Backlog!A4:N4   | §4 PAY-03 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-04     | Backlog!A5:N5   | §4 PAY-04 | R1,R2,R3,R4         | VALID; cần executable AC | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-05     | Backlog!A6:N6   | §4 PAY-05 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-06     | Backlog!A7:N7   | §4 PAY-06 | R1,R2,R3,R4         | VALID; cần executable AC | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-07     | Backlog!A8:N8   | §4 PAY-07 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-08     | Backlog!A9:N9   | §4 PAY-08 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-09     | Backlog!A10:N10 | §4 PAY-09 | R1,R2,R3,R4         | VALID; cần executable AC | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-10     | Backlog!A11:N11 | §4 PAY-10 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-11     | Backlog!A12:N12 | §4 PAY-11 | R1,R2,R3,R4         | OUTDATED một phần        | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-12     | Backlog!A13:N13 | §4 PAY-12 | R1,R2,R3,R4         | OUTDATED một phần        | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-13     | Backlog!A14:N14 | §4 PAY-13 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-14     | Backlog!A15:N15 | §4 PAY-14 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-15     | Backlog!A16:N16 | §4 PAY-15 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-16     | Backlog!A17:N17 | §4 PAY-16 | R5,R6               | CONFLICTING một phần     | Resolver requirement bị supersede DEC-06                      | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-17     | Backlog!A18:N18 | §4 PAY-17 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-18     | Backlog!A19:N19 | §4 PAY-18 | R1,R2,R3,R4         | VALID; cần executable AC | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-19     | Backlog!A20:N20 | §4 PAY-19 | R7,R8               | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-20     | Backlog!A21:N21 | §4 PAY-20 | R7,R8               | BLOCKED                  | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-21     | Backlog!A22:N22 | §4 PAY-21 | R1,R2,R3,R4         | NEEDS REVISION           | Runtime chưa tồn tại; artifacts không thay execution evidence | Giữ title/estimate/ID gốc; dùng AC tinh chỉnh trong refined backlog |
| PAY-22     | Backlog!A23:N23 | §4 PAY-22 | R1,R2,R3,R4         | OUT OF SCOPE             | STRETCH chưa được yêu cầu triển khai                          | Giữ deferred; approval riêng                                        |
| PAY-23     | Backlog!A24:N24 | §4 PAY-23 | R1,R2,R3,R4         | OUT OF SCOPE             | STRETCH chưa được yêu cầu triển khai                          | Giữ deferred; approval riêng                                        |
| PAY-24     | Backlog!A25:N25 | §4 PAY-24 | R1,R2,R3,R4         | OUT OF SCOPE             | STRETCH chưa được yêu cầu triển khai                          | Giữ deferred; approval riêng                                        |
| PAY-25     | Backlog!A26:N26 | §4 PAY-25 | R1,R2,R3,R4         | OUT OF SCOPE             | STRETCH chưa được yêu cầu triển khai                          | Giữ deferred; approval riêng                                        |

## Rule traceability đúng

| Rule                | Ý nghĩa                                       | PAY             | Module                 | AC/test dự kiến | Status                       |
| ------------------- | --------------------------------------------- | --------------- | ---------------------- | --------------- | ---------------------------- |
| BR-INV-07           | Free ticket không qua Payment                 | 05,20           | Create/integration     | TC-PAY-26       | NOT RUN                      |
| BR-PAY-01           | Một reservation một payment                   | 03,05,17        | Repository/create      | 01..03          | NOT RUN                      |
| BR-PAY-02           | Mock success sau delay                        | 07              | Scheduler              | 04,23,47        | NOT RUN                      |
| BR-PAY-03           | Terminal immutable                            | 06,11           | Domain/settle          | 06,08           | NOT RUN                      |
| BR-PAY-04           | Late success tự refund, không success event   | 14              | Settle/refund          | 09,32,36        | NOT RUN                      |
| BR-PAY-05           | Cancel pending chuyểnFAILED                   | 15              | Cancel                 | 11,31,35        | NOT RUN                      |
| BR-PAY-06           | Cancel succeeded refund100%tổng               | 13,15           | Refund/cancel          | 10,12,27,44     | NOT RUN                      |
| BR-PAY-07           | Refund<=remaining                             | 13,16           | Refund/repository      | 13..16,40,44    | NOT RUN                      |
| BR-PAY-08           | Frontend không gọiPayment                     | 12,18,20        | Gateway/network        | 28              | Static evidence; E2E NOT RUN |
| BR-ASY-01           | Domain+outbox atomic                          | 08..10,13..15   | Repository/relay       | 19,20,39,42,48  | NOT RUN                      |
| BR-ASY-02           | Dedupe/domain atomic;ACK after commit         | 05,15,17        | Consumer/repository    | 02,12,22,38,48  | NOT RUN                      |
| BR-ASY-03/04        | Retry1/5/25,DLQ;manualreplay cùngID           | 17              | Consumer/ops           | 21,22           | NOT RUN                      |
| BR-ASY-05/06        | Cancelqueues độc lập;khôngreverseHTTP         | 05,15,20        | Consumers/integration  | 27,31,35,41     | NOT RUN                      |
| BR-RSV-01/02        | Registration duy nhất confirm;non-HELD ignore | 08,20           | Registration           | 24,27,30,37     | BLOCKED nghiệm thu thật      |
| BR-RSV-03/04        | TTL/delay/releaseonce                         | 07,20           | Scheduler/Registration | 23,27,32,47     | NOT RUN                      |
| BR-RBAC-01/02/04/07 | Identity authority;seedcode;crossorgdeny      | 16              | Identityclient         | 17,18           | NOT RUN choPayment           |
| BR-FMT-11/18        | Decimal/VND;UUID                              | 03,04,06,11..16 | Money/DTO/contracts    | 29,33,34,41     | NOT RUN runtime              |

BR-FMT-13/14 là sales window/quantity, không phải money. BR-ASY-03 là retry, không phải dedupe. BR-PAY-08 về frontend boundary, không thay toàn bộ authentication specification.

## Findings: risk, evidence và hành động

Các dòng tài liệu đã được thay đổi trong đợt cập nhật này được tham chiếu bằng phiên bản tracked 033ec12, không phải line number mới sau sửa.

| ID / Severity | Description / Evidence                                                                                      | Impact                                                                     | Recommendation / Verification                                            | PAY          |
| ------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| F-01 / HIGH   | 20/25 ID Markdown bị gán lại; Excel Backlog!A2:N26 so với refined backlog trước sửa:12..33                  | Scope, test mapping và SP sai                                              | Khôi phục 25 title/SP/priority/scope từ nguồn; kiểm tra từng ID          | 01..25       |
| F-02 / HIGH   | Requirements trước sửa:9..13,20,23 gắn sai BR; canonical business-rules.md:123..140                         | Nghiệm thu sai quy tắc                                                     | Review từng nội dung BR và traceability                                  | 01,05..17,19 |
| F-03 / MEDIUM | Input PAY-16 yêu cầu resolver; ADR-0009:12 không yêu cầu                                                    | Dependency và coupling sai                                                 | Mark OUTDATED phần resolver; giữ Identity EVENT check thật               | 16,20        |
| F-04 / HIGH   | Technical specification trước sửa:20 dùng occurred_at + delay; architecture.md:221 nói sau khi tiêu message | Broker backlog làm đổi timing                                              | DEC-12 ACCEPTED; test delivery trễ và restart                            | 03,05,07     |
| F-05 / HIGH   | Technical specification trước sửa:37..42 và design:54 chỉ nêu tombstone/check                               | Hai TX có thể bỏ sót payment chưa commit                                   | DEC-13 ACCEPTED; PostgreSQL hai sessions có barrier                      | 05,15,17,19  |
| F-06 / HIGH   | Refund OpenAPI:188..264 không có operation key; transaction design chỉ row lock                             | Partial retry có thể hoàn thêm một intent                                  | DEC-15 ACCEPTED; ops reconciliation và lost-response test                | 13,16        |
| F-07 / HIGH   | architecture.md:227..229; messaging.md:108,133..134                                                         | Success settle trước hạn nhưng giao sau hạn; không vé và có thể cần refund | DEC-20 ACCEPTED; broker fault, E2E và ops runbook                        | 10,14,16,20  |
| F-08 / HIGH   | package.json:6..17; jest.config.cjs:2,14..22; tsconfig.tests.json include                                   | Root green bỏ sót Payment                                                  | Wire workspace/discovery/coverage/format; report phải chứa nguồn Payment | 02,19        |
| F-09 / MEDIUM | Outbox chỉ có published_at; BIGSERIAL không có ownership                                                    | Parallel relay hoặc rollout overlap gây duplicate/order ambiguity          | DEC-14 ACCEPTED; no-overlap hoặc claim protocol riêng; crash test        | 10,18,19     |
| F-10 / MEDIUM | Word §6 khác technical schema trước sửa                                                                     | Idempotency, refund reference, reason và types chưa rõ                     | DEC-16 đã chốt column ledger; schema assertions trước migration          | 03           |
| F-11 / MEDIUM | messaging.md:98..99; Outbox metadata design                                                                 | Causation sau restart và AMQP timestamp mapping chưa rõ                    | DEC-17 ACCEPTED; broker-property assertions                              | 04,07,10     |
| F-12 / MEDIUM | EventCancelled reason tối đa300 ký tự; failure prefix + VARCHAR300                                          | Message hợp lệ có thể gây DB overflow                                      | DEC-19 ACCEPTED; stable failure code và test đủ300 ký tự                 | 09,15        |
| F-13 / MEDIUM | Implementation plan trước sửa:17 hạn chế file root                                                          | Không thể wire test configs cần thiết                                      | Cho phép scope có lý do; không hạ 80%                                    | 02,19        |
| F-14 / MEDIUM | Payment README:28..32 khác canonical API/ADR-0008                                                           | Manual refund, probe và public boundary bị hiểu sai                        | Handoff task ghi docs drift; không sửa file ngoài10docs trong lần này    | 12,16,18,21  |
| F-15 / MEDIUM | Test plan trước sửa:5..19 thiếu detailed records/evidence                                                   | Chưa execution-ready                                                       | Giữ32cases/aliases; bổ sung33..48 PROPOSED                               | 19,20,21     |

F-05..F-12 là design gap hoặc contract limitation, không khẳng định bug runtime đã xảy ra. Lần này chỉ thay tài liệu; không đổi canonical BR/API/schema/ADR hoặc hai input. Trạng thái DOCUMENTED không đồng nghĩa runtime FIXED.

## Nghiệp vụ và phạm vi

Payment chỉ sở hữu giao dịch và refund; không sở hữu reservation, inventory hoặc ticket. Payment status chỉ PENDING/SUCCEEDED/FAILED. Refund ghi bảng riêng, không thêm REFUNDED. Success quá hạn ghi SUCCEEDED + full refund + RefundCompleted nguyên tử, không phát PaymentSucceeded. Cancellation của payment PENDING chuyển FAILED, không PaymentFailed; payment SUCCEEDED chỉ hoàn remaining để tổng successful refunds đạt100% sau partial refund.

Registration tự recheck HELD/expiry trước confirm hoặc release. Row lock bảo vệ tổng refund không vượt amount, không tự bảo vệ HTTP intent idempotency. Delayed success delivery sau expiry là compensation gap riêng cần test/runbook.

DEC-01..DEC-11 đã ACCEPTED và giải quyết các câu hỏi draft cũ. Chi tiết mới DEC-12..DEC-21 đã ACCEPTED theo ADR-0010. Queue payment.refund theo ReservationReleased vẫn là PAY-22 STRETCH. Không thêm provider thật, REST create, reconciliation hoặc Ops UI vào MUST. Chưa cần PBI MUST mới; các khoảng trống nằm trong AC/tasks hiện hữu.

## Lịch sử phê duyệt

- 2026-11-30: Người dùng phê duyệt DEC-12..DEC-21 theo khuyến nghị, chọn A cho DEC-15 và chi tiết DEC-16/17; đồng bộ ADR-0010 và ACCEPTED. Không code/migration/contract change hoặc runtime verification.

## Phạm vi nghiệm thu PAY-03 — 2026-12-01

User authorization mở riêng schema/migrations và TDD PostgreSQL test biệt lập. PAY-03 schema/migrations VERIFIED và full mandatory gates PASS; PAY-02 evidence không tự nghiệm thu PAY-03. Scope TC-PAY-33 ở slice này là persisted money boundaries, không API wire parse/scale/exponent; TC-PAY-45 là empty deploy, redeploy/no drift và populated initial-schema hardening; TC-PAY-48 là rollback năm bảng/Prisma transaction, không business consumer protocol.

Money/status/VND/idempotency equality, origin/snapshot immutability và local FK là DB constraints đã có working copy. Cross-row refund SUM, terminal transitions, locking, consumers và wire validation còn dependency PBI sau. Không đổi original PAY/TC IDs, estimates hoặc accepted DEC choices. Không PAY-04, commit/push hoặc full Stage 1 completion. [Test Plan](PAYMENT_TEST_PLAN.md#evidence-pay-03--2026-12-01).

## PAY-04 scope và test trace — 2026-12-01

**Technical foundation VERIFIED**, giữ original PAY/TC IDs và accepted choices. TC-PAY-41 slice này kiểm five-schema validation, aggregate identity, metadata/route rejection; duplicate-reservation immutable payload comparison vẫn PAY-05/PAY-17. TC-PAY-21 kiểm transport retry/DLQ với injected handler, chưa domain transaction/dedupe. TC-PAY-42 chỉ publication properties; confirm/return/backpressure và Outbox lifecycle vẫn PAY-10.

Actual broker tests chứng minh topology/transport persistence, không settlement restart hoặc exactly-once. Chưa runtime startup, domain create/refund/settlement, processed_messages/dedupe hoặc relay. Stage 2 chưa hoàn tất, không PAY-05/commit/push. [Evidence và limits](PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01).
