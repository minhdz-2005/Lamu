# Product Backlog Payment — giữ định danh theo Excel/Word

## Phạm vi triển khai Stage 2 PAY-04 — 2026-12-02

**Checkpoint PAY-05 — 2026-12-10: IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** ReservationCreated hợp lệ tạo đúng một payment PENDING (hoặc FAILED `EVENT_CANCELLED` khi tombstone đã tồn tại) trong một transaction READ COMMITTED: event advisory lock → marker `processed_messages` → so sánh immutable payload → insert; consumer chỉ ACK sau commit. Worker opt-in chỉ subscribe `payment.checkout`. [Evidence PAY-05](PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Chưa đóng Stage 2: chưa PAY-06/10/15/17 đầy đủ, settlement, refund, Outbox relay hoặc handler `EventCancelled`; các cancellation race tests chỉ là SQL fixture. Banner PAY-04 ngay dưới là snapshot lịch sử.

PAY-04 **technical messaging foundation IMPLEMENTED / VERIFIED**; chưa runtime startup/domain handlers/transactional dedupe/Outbox relay và chưa triển khai PAY-05. Người dùng đã cho phép chia nhỏ commit và push riêng PAY-04. Base trước các commit này là cb01f2b, đã merge main@19d8530 (PR #12). [Checkpoint hiện hành](PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02) ghi re-verification và giới hạn; snapshot trước push: final pre-push hook/push outcome PENDING; actual hook và remote outcome được báo trong chat. Các câu no commit/push, HEAD b2add83 và evidence ngày 2026-12-01 bên dưới là snapshot lịch sử, không còn là permission blocker. IDs và các quyết định ACCEPTED giữ nguyên.

Snapshot giai đoạn phân tích/phê duyệt trước implementation (lịch sử): Cập nhật 2026-11-30. Chỉ cập nhật tài liệu theo chấp thuận của người dùng; chưa triển khai code/schema/migration. DEC-01..DEC-11 là ACCEPTED theo ADR-0009; DEC-12..DEC-21 đã ACCEPTED theo ADR-0010. Người dùng đã phê duyệt rõ các quyết định này; implementation vẫn chưa được cho phép.

Nguồn: [Excel gốc](../../../docs/Lamu_Payment_Product_Backlog.xlsx), [Word gốc](../../../docs/Lamu_Payment_Product_Backlog.docx), [Business Rules](../../../docs/business-rules.md), [ADR-0009](../../../docs/adr/0009-payment-service-decisions.md), [HTTP canonical](../../../shared/contracts/http/payment.openapi.json), [event catalog](../../../shared/contracts/events/payment.catalog.v1.json).

## Phê duyệt DEC-12 đến DEC-21 — 2026-11-30

Người dùng đã phê duyệt trực tiếp trong chat: “Tôi phê duyệt DEC-12 đến DEC-21 theo khuyến nghị, chọn A cho DEC-15 và các lựa chọn cụ thể đã nêu ở DEC-16/17.” Nguồn quyết định hiện hành: [ADR-0010 — Payment reliability và data decisions](../../../docs/adr/0010-payment-reliability-and-data-decisions.md). Owner quyết định: người dùng/phụ trách Payment; approval evidence là chỉ thị trên, không suy thành review của các service owner chưa thực hiện. DEC-12..DEC-21 là **ACCEPTED**. Các lần mô tả PROPOSED trước đó là lịch sử đề xuất.

Chấp thuận thiết kế trước đây không cấp quyền implementation; chỉ thị sau đó cho phép riêng PAY-02. Schema/migration, canonical API/event artifacts và nghiệp vụ vẫn chưa được yêu cầu triển khai. Business runtime Payment vẫn SPECIFICATION ONLY; tests/migration/concurrency/recovery/E2E chưa chạy vẫn NOT RUN. Test cases 33..48, file/harness chưa có và STRETCH vẫn giữ nhãn kế hoạch/PROPOSED khi phù hợp. Gates cần bằng chứng thực thi vẫn bắt buộc.

## Baseline và quy tắc kế thừa

25 PBI gốc: 21 MUST/105 SP; 4 STRETCH/34 SP; tổng 139 SP. P0=16/84 SP, P1=5/21 SP, P2=4/34 SP. Estimate giữ nguyên để review, không quy đổi giờ hay cam kết velocity. Sprint gốc1/2/3/4=18/35/28/24 SP. Stage là phân bổ đóng PBI theo plan mới, không cam kết lịch.

Mỗi record dưới đủ19trường yêu cầu bằng nội dung riêng và các trường kế thừa: **Description** gồm AC nguồn + AC tinh chỉnh; **Technical Requirements** là [technical specification](PAYMENT_TECHNICAL_SPECIFICATION.md) cùng BR/decision tương ứng; **DoR** gồm contract/decision/dependency rõ, test data và owner được xác nhận; **DoD** gồm toàn bộ AC đạt, test thực chạy, coverage Payment>=80%, review, docs và evidence. Không đánh dấu Done chỉ vì có docs. **Assignee** chưa phân công; **Evidence runtime** NOT RUN. Related Files là đường dẫn dự kiến tương đối service root, root files được ghi rõ; không có quyền tạo code trong lần cập nhật này. **Test Cases** dùng TC-PAY-xx; Word alias TC-xx cho01..32,33..48 là PROPOSED theo test plan.

## PAY-01 — Phân tích kiến trúc và đóng băng hợp đồng

| Trường                         | Nội dung                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PBI ID / Epic                  | PAY-01 / EP-01                                                                                                                                                                                                                 |
| Loại                           | Technical Enabler                                                                                                                                                                                                              |
| Title                          | Phân tích kiến trúc và đóng băng hợp đồng                                                                                                                                                                                      |
| User Story nguồn               | Là Developer, tôi muốn hiểu kiến trúc và thống nhất hợp đồng trước khi lập trình.                                                                                                                                              |
| Business Value                 | hiểu kiến trúc và thống nhất hợp đồng trước khi lập trình.                                                                                                                                                                     |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                                                                  |
| Sprint gốc / Stage đóng        | 1 / 0                                                                                                                                                                                                                          |
| Dependencies nguồn             | -                                                                                                                                                                                                                              |
| Dependencies tinh chỉnh        | -                                                                                                                                                                                                                              |
| Business Rules / Source        | BR-PAY-01..08; BR-ASY-01..06; Architecture §3.4; Catalog §4; Messaging §13                                                                                                                                                     |
| Acceptance Criteria nguồn      | Đọc architecture, business rules, API, messaging và ADR; xác định MUST/STRETCH, boundaries và dependency; thống nhất OpenAPI, 5 JSON Schema, topology và quyết định mở; chủ service liên quan review; lập kế hoạch triển khai. |
| Acceptance Criteria tinh chỉnh | Given hai input và repository snapshot; When review toàn bộ; Then không orphan PAY/BR/test, có authority và decision owner.                                                                                                    |
| Related Files                  | docs/PAYMENT\_\*.md                                                                                                                                                                                                            |
| Risks                          | LOW; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                                                               |
| Test Cases                     | 31,32; contract checks                                                                                                                                                                                                         |
| Current Status                 | PARTIALLY IMPLEMENTED — artifacts/design, không runtime                                                                                                                                                                        |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010; PAY-02 được cho phép riêng, dependency probe evidence PASS                                                                                                                |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                                                               |

## PAY-02 — Khởi tạo Payment Service

| Trường                         | Nội dung                                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PBI ID / Epic                  | PAY-02 / EP-01                                                                                                                                                                                   |
| Loại                           | Technical Enabler                                                                                                                                                                                |
| Title                          | Khởi tạo Payment Service                                                                                                                                                                         |
| User Story nguồn               | Là Developer, tôi muốn có service độc lập, nhất quán với monorepo.                                                                                                                               |
| Business Value                 | có service độc lập, nhất quán với monorepo.                                                                                                                                                      |
| Priority / Scope / Story Point | P0 / MUST / 3                                                                                                                                                                                    |
| Sprint gốc / Stage đóng        | 1 / 1                                                                                                                                                                                            |
| Dependencies nguồn             | 01                                                                                                                                                                                               |
| Dependencies tinh chỉnh        | 01                                                                                                                                                                                               |
| Business Rules / Source        | BR-PAY-08; Architecture §5; Payment README                                                                                                                                                       |
| Acceptance Criteria nguồn      | NestJS/TypeScript; đăng ký npm workspace, scripts và cấu hình; phân tầng API/Application/Domain/Infrastructure/Messaging vừa đủ; tái sử dụng runtime; GET /healthz; build và startup thành công. |
| Acceptance Criteria tinh chỉnh | Given config hợp lệ; When chạy built app; Then probes đúng canonical và Payment nằm trong build/typecheck/discovery; config sai fail startup.                                                    |
| Related Files                  | package.json; tsconfig.json; src/main.ts; src/app.ts; src/config.ts; src/api/health.controller.ts; root workspace/test configs                                                                   |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                              |
| Test Cases                     | 45,46                                                                                                                                                                                            |
| Current Status                 | VERIFIED foundation; mandatory CONSTRAINTS gates PASS; real DB/broker và full regression PASS; audit hiện hành báo riêng trong TestPlan                                                          |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED, scoped implementation approval đã có và execution evidence PASS                                                                                           |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                                 |

## PAY-03 — Thiết kế database và migrations

| Trường                         | Nội dung                                                                                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-03 / EP-01                                                                                                                                                                                                       |
| Loại                           | Technical Enabler                                                                                                                                                                                                    |
| Title                          | Thiết kế database và migrations                                                                                                                                                                                      |
| User Story nguồn               | Là Developer, tôi muốn lưu dữ liệu giao dịch toàn vẹn và độc lập.                                                                                                                                                    |
| Business Value                 | lưu dữ liệu giao dịch toàn vẹn và độc lập.                                                                                                                                                                           |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                                                        |
| Sprint gốc / Stage đóng        | 1 / 1                                                                                                                                                                                                                |
| Dependencies nguồn             | 01,02                                                                                                                                                                                                                |
| Dependencies tinh chỉnh        | 01,02                                                                                                                                                                                                                |
| Business Rules / Source        | BR-PAY-01,07; BR-ASY-01,02; BR-FMT-11; Architecture §3.4, §3.6                                                                                                                                                       |
| Acceptance Criteria nguồn      | Kết nối payment_db; migrations cho payments, refunds, processed_messages, outbox_events; NUMERIC(12,2); unique reservation/idempotency key và message_id; không FK chéo; duyệt lưu expires_at và lịch mock bền vững. |
| Acceptance Criteria tinh chỉnh | Given test DB sạch; When áp migration đã duyệt; Then constraints/index đúng, duplicate bị từ chối, rollback không để domain/outbox/marker dở dang.                                                                   |
| Related Files                  | prisma.config.ts; prisma/schema.prisma; prisma/migrations; src/infrastructure/database.ts; src/infrastructure/payment.repository.ts                                                                                  |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                                                    |
| Test Cases                     | 33,45,48                                                                                                                                                                                                             |
| Current Status                 | IMPLEMENTED / VERIFIED schema/migrations; required Stage 1 technical exit gates PASS; PAY-04 technical foundation VERIFIED; runtime/domain integration deferred                                                      |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED, scoped implementation approval đã có và execution evidence PASS                                                                                                               |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                                                     |

## PAY-04 — RabbitMQ topology và event validation

| Trường                         | Nội dung                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PBI ID / Epic                  | PAY-04 / EP-05                                                                                                                                                                 |
| Loại                           | Technical Enabler                                                                                                                                                              |
| Title                          | RabbitMQ topology và event validation                                                                                                                                          |
| User Story nguồn               | Là Developer, tôi muốn giao tiếp bất đồng bộ đúng hợp đồng.                                                                                                                    |
| Business Value                 | giao tiếp bất đồng bộ đúng hợp đồng.                                                                                                                                           |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                  |
| Sprint gốc / Stage đóng        | 1 / 2                                                                                                                                                                          |
| Dependencies nguồn             | 01,02                                                                                                                                                                          |
| Dependencies tinh chỉnh        | 01,02                                                                                                                                                                          |
| Business Rules / Source        | BR-ASY-02..04; Messaging §1–5                                                                                                                                                  |
| Acceptance Criteria nguồn      | Hai queue durable payment.checkout và payment.event-cancelled, prefetch=1; bind theo topology duyệt; DLQ; validate envelope/payload; manual ACK; giữ correlation/causation ID. |
| Acceptance Criteria tinh chỉnh | Given broker thật; When assert topology và nhận payload invalid; Then đúng queue/DLQ, không domain mutation.                                                                   |
| Related Files                  | src/messaging/contracts.ts; topology.ts; consumer.ts                                                                                                                           |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                            |
| Test Cases                     | 21,41,42                                                                                                                                                                       |
| Current Status                 | TECHNICAL FOUNDATION VERIFIED; scoped gates PASS; runtime/domain integration chưa có                                                                                           |
| Definition of Ready            | Kế thừa baseline; PAY-04 được cho phép riêng, accepted decisions giữ nguyên; scoped execution evidence PASS theo TestPlan                                                      |
| Definition of Done             | Kế thừa baseline                                                                                                                                                               |

## PAY-05 — Khởi tạo giao dịch từ ReservationCreated

| Trường                         | Nội dung                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-05 / EP-02                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Loại                           | User Story                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Title                          | Khởi tạo giao dịch từ ReservationCreated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| User Story nguồn               | Là Người mua vé, tôi muốn tự khởi tạo thanh toán khi giữ chỗ có phí.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Business Value                 | tự khởi tạo thanh toán khi giữ chỗ có phí.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Sprint gốc / Stage đóng        | 2 / 2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Dependencies nguồn             | 03,04                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Dependencies tinh chỉnh        | 03,04; messaging/dedupe tối thiểu trước consumer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Business Rules / Source        | BR-PAY-01; BR-INV-07; BR-ASY-02; BR-PAY-01; BR-INV-07                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Acceptance Criteria nguồn      | Validate event; lưu reservation/event/org/user ID, amount, currency và hạn giữ chỗ theo thiết kế duyệt; PENDING; key=reservation_id; cùng hoặc khác message ID không tạo giao dịch thứ hai; không gọi producer; vé miễn phí không tạo payment.                                                                                                                                                                                                                                                                                         |
| Acceptance Criteria tinh chỉnh | Given paid reservation; When deliver lặp cùng/khác message ID hoặc race cancellation; Then chỉ một payment, không reset due/status, không thu khi đã bị chặn. Theo DEC-13 ACCEPTED: nếu cùng reservation nhưng message ID khác có immutable payload event/org/user/amount/currency/expiry mâu thuẫn, không overwrite payment; quarantine/manual review qua DLQ hiện hữu theo DEC-13 và retry policy đã chốt. Disposition đã được người dùng chốt tại DEC-13; benign duplicate vẫn giữ hành vi accepted, không tạo payment tự động mới. |
| Related Files                  | src/application/create-payment.ts; src/infrastructure/payment.repository.ts; src/infrastructure/event-lock.ts; src/messaging/checkout-worker.ts; src/messaging/worker.main.ts                                                                                                                                                                                                                                                                                                                                                          |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Test Cases                     | 01,02,03,31,35,48                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10, đã commit/push theo chỉ thị người dùng (xem Evidence PAY-05 trong PAYMENT_TEST_PLAN.md); cancellation race chỉ SQL fixture, PAY-15 chưa làm                                                                                                                                                                                                                                                                                                                                                  |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## PAY-06 — Quản lý vòng đời giao dịch

| Trường                         | Nội dung                                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-06 / EP-02                                                                                                                                                            |
| Loại                           | User Story                                                                                                                                                                |
| Title                          | Quản lý vòng đời giao dịch                                                                                                                                                |
| User Story nguồn               | Là Người vận hành, tôi muốn ngăn chuyển trạng thái sai và settlement trùng.                                                                                               |
| Business Value                 | ngăn chuyển trạng thái sai và settlement trùng.                                                                                                                           |
| Priority / Scope / Story Point | P0 / MUST / 3                                                                                                                                                             |
| Sprint gốc / Stage đóng        | 2 / 2                                                                                                                                                                     |
| Dependencies nguồn             | 03                                                                                                                                                                        |
| Dependencies tinh chỉnh        | PAY-01 cho pure domain; PAY-03 cho persistence                                                                                                                            |
| Business Rules / Source        | BR-PAY-03; BR-FMT-11; BR-PAY-03                                                                                                                                           |
| Acceptance Criteria nguồn      | Chỉ PENDING → SUCCEEDED hoặc FAILED; trạng thái cuối bất biến; simulate lặp trả 409; cạnh tranh chỉ một kết quả; refund lưu bảng riêng, không tạo trạng thái REFUNDED.    |
| Acceptance Criteria tinh chỉnh | Given terminal payment; When settle lại; Then status bất biến, simulate409, worker no-op không outbox mới; không REFUNDED status.                                         |
| Related Files                  | src/domain/money.ts; src/domain/payment.ts; src/infrastructure/payment-lifecycle.ts; prisma/migrations/202612100001_payment_final_status                                  |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                       |
| Test Cases                     | 06,08,33                                                                                                                                                                  |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10 (xem Evidence PAY-06 trong PAYMENT_TEST_PLAN.md): domain + guard DB; simulate 409 thuộc PAY-11, settle/outbox thuộc PAY-07/08/09 |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                               |
| Definition of Done             | Kế thừa baseline                                                                                                                                                          |

## PAY-07 — Mock Payment Provider

| Trường                         | Nội dung                                                                                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-07 / EP-03                                                                                                                                                                                             |
| Loại                           | User Story                                                                                                                                                                                                 |
| Title                          | Mock Payment Provider                                                                                                                                                                                      |
| User Story nguồn               | Là Người mua vé, tôi muốn thanh toán tự động trong demo.                                                                                                                                                   |
| Business Value                 | thanh toán tự động trong demo.                                                                                                                                                                             |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                                              |
| Sprint gốc / Stage đóng        | 2 / 3                                                                                                                                                                                                      |
| Dependencies nguồn             | 05,06                                                                                                                                                                                                      |
| Dependencies tinh chỉnh        | 05,06                                                                                                                                                                                                      |
| Business Rules / Source        | BR-PAY-02; BR-RSV-03; BR-PAY-02; BR-RSV-03                                                                                                                                                                 |
| Acceptance Criteria nguồn      | Mode mock; mặc định SUCCESS sau 5s; delay nhỏ hơn TTL 120s; không dữ liệu thẻ; idempotent; phục hồi PENDING sau restart theo thiết kế duyệt; không xử lý lại trạng thái cuối.                              |
| Acceptance Criteria tinh chỉnh | Given durable PENDING; When due/restart; Then settle một lần và due không được reset bởi redelivery.                                                                                                       |
| Related Files                  | src/messaging/mock-settlement.worker.ts; src/application/settle-payment.ts                                                                                                                                 |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                                          |
| Test Cases                     | 04,23,47                                                                                                                                                                                                   |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10 (Evidence PAY-07/08/09 trong PAYMENT_TEST_PLAN.md): poller đọc due ngoài TX, event lock → row SKIP LOCKED → clock_timestamp(); success trễ giữ PENDING chờ PAY-14 |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                                                |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                                           |

## PAY-08 — Xử lý thanh toán thành công

| Trường                         | Nội dung                                                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-08 / EP-03                                                                                                                                                                      |
| Loại                           | User Story                                                                                                                                                                          |
| Title                          | Xử lý thanh toán thành công                                                                                                                                                         |
| User Story nguồn               | Là Người mua vé, tôi muốn nhận kết quả để Registration xác nhận vé.                                                                                                                 |
| Business Value                 | nhận kết quả để Registration xác nhận vé.                                                                                                                                           |
| Priority / Scope / Story Point | P0 / MUST / 3                                                                                                                                                                       |
| Sprint gốc / Stage đóng        | 2 / 3                                                                                                                                                                               |
| Dependencies nguồn             | 06,07,10                                                                                                                                                                            |
| Dependencies tinh chỉnh        | 06,07,10                                                                                                                                                                            |
| Business Rules / Source        | BR-PAY-03,04; BR-ASY-01; BR-PAY-03,04; BR-ASY-01                                                                                                                                    |
| Acceptance Criteria nguồn      | PENDING và còn hạn; SUCCEEDED, lưu provider_reference nếu có; ghi PaymentSucceeded cùng transaction; publish qua broker; không trực tiếp confirm hoặc xuất vé; không kết quả trùng. |
| Acceptance Criteria tinh chỉnh | Given PENDING còn hạn; When success thắng lock; Then SUCCEEDED+PaymentSucceeded outbox cùng TX; không tự confirm/ticket.                                                            |
| Related Files                  | src/application/settle-payment.ts; src/infrastructure/payment.repository.ts                                                                                                         |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                   |
| Test Cases                     | 04,24,37                                                                                                                                                                            |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10: SUCCEEDED + outbox PaymentSucceeded cùng TX, chỉ khi APPLIED; publish qua relay PAY-10                                                    |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                         |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                    |

## PAY-09 — Xử lý thanh toán thất bại

| Trường                         | Nội dung                                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-09 / EP-03                                                                                                                                                 |
| Loại                           | User Story                                                                                                                                                     |
| Title                          | Xử lý thanh toán thất bại                                                                                                                                      |
| User Story nguồn               | Là Người mua vé, tôi muốn giải phóng chỗ và có thể đặt lại.                                                                                                    |
| Business Value                 | giải phóng chỗ và có thể đặt lại.                                                                                                                              |
| Priority / Scope / Story Point | P0 / MUST / 3                                                                                                                                                  |
| Sprint gốc / Stage đóng        | 2 / 3                                                                                                                                                          |
| Dependencies nguồn             | 06,10                                                                                                                                                          |
| Dependencies tinh chỉnh        | 06,10                                                                                                                                                          |
| Business Rules / Source        | BR-PAY-03; BR-RSV-01; BR-ASY-01; BR-PAY-03; BR-RSV-01                                                                                                          |
| Acceptance Criteria nguồn      | PENDING → FAILED; ghi PaymentFailed cùng transaction, có failure_reason; Registration giải phóng quota; không phát PaymentSucceeded hoặc tự tạo giao dịch mới. |
| Acceptance Criteria tinh chỉnh | Given PENDING; When failure thắng lock; Then FAILED+PaymentFailed có reason hợp lệ cùng TX; không success event.                                               |
| Related Files                  | src/application/settle-payment.ts; src/infrastructure/payment.repository.ts                                                                                    |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                              |
| Test Cases                     | 05,25,43                                                                                                                                                       |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10: FAILED + outbox PaymentFailed có reason cùng TX; trigger thật qua PAY-11, publish qua relay PAY-10                   |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                    |
| Definition of Done             | Kế thừa baseline                                                                                                                                               |

## PAY-10 — Transactional Outbox Publisher

| Trường                         | Nội dung                                                                                                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-10 / EP-05                                                                                                                                                                                                         |
| Loại                           | Technical Enabler                                                                                                                                                                                                      |
| Title                          | Transactional Outbox Publisher                                                                                                                                                                                         |
| User Story nguồn               | Là Architect, tôi muốn không mất sự kiện khi commit thành công.                                                                                                                                                        |
| Business Value                 | không mất sự kiện khi commit thành công.                                                                                                                                                                               |
| Priority / Scope / Story Point | P0 / MUST / 8                                                                                                                                                                                                          |
| Sprint gốc / Stage đóng        | 2 / 2                                                                                                                                                                                                                  |
| Dependencies nguồn             | 03,04                                                                                                                                                                                                                  |
| Dependencies tinh chỉnh        | 03,04; messaging/dedupe tối thiểu trước consumer                                                                                                                                                                       |
| Business Rules / Source        | BR-ASY-01; BR-ASY-01; Messaging §6,10                                                                                                                                                                                  |
| Acceptance Criteria nguồn      | Mutation và outbox nguyên tử; publish sau commit theo thứ tự ID, publisher confirm; đánh dấu published_at theo contract; retry cùng event_id; không giữ lock chờ broker; RefundCompleted vẫn phát dù chưa có consumer. |
| Acceptance Criteria tinh chỉnh | Given domain đã commit và broker outage; When broker phục hồi hoặc confirm bị mất; Then retry cùng event_id, không mark trước confirm/routing outcome phù hợp.                                                         |
| Related Files                  | src/messaging/outbox.worker.ts; src/messaging/confirm-publisher.ts; src/infrastructure/outbox.repository.ts; src/messaging/checkout-worker.ts                                                                          |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                                                      |
| Test Cases                     | 19,20,37,39,42,48                                                                                                                                                                                                      |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10: relay single-active trong checkout worker, publish theo id sau commit, confirm + mandatory return rồi mới mark; retry cùng event_id; RefundCompleted mandatory=false         |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                                                            |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                                                       |

## PAY-11 — API mô phỏng kết quả thanh toán

| Trường                         | Nội dung                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PBI ID / Epic                  | PAY-11 / EP-03/06                                                                                                                                                              |
| Loại                           | User Story                                                                                                                                                                     |
| Title                          | API mô phỏng kết quả thanh toán                                                                                                                                                |
| User Story nguồn               | Là Tester, tôi muốn chủ động kiểm tra SUCCESS/FAILURE.                                                                                                                         |
| Business Value                 | chủ động kiểm tra SUCCESS/FAILURE.                                                                                                                                             |
| Priority / Scope / Story Point | P1 / MUST / 5                                                                                                                                                                  |
| Sprint gốc / Stage đóng        | 2 / 3                                                                                                                                                                          |
| Dependencies nguồn             | 06,07,08,09                                                                                                                                                                    |
| Dependencies tinh chỉnh        | 06,07,08,09                                                                                                                                                                    |
| Business Rules / Source        | BR-PAY-03; DEC-05; Catalog §4; BR-PAY-03                                                                                                                                       |
| Acceptance Criteria nguồn      | POST simulate; validate outcome và HMAC; sai chữ ký 401; không tồn tại theo contract duyệt; đã chốt 409; dùng chung settlement; race với worker chỉ một kết quả; không public. |
| Acceptance Criteria tinh chỉnh | Given valid HMAC; When simulate cạnh tranh worker; Then một winner; missing/bad HMAC401, missing404, terminal409.                                                              |
| Related Files                  | src/api/simulate.controller.ts; src/application/simulate-payment.ts; src/domain/simulate-signature.ts                                                                          |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                            |
| Test Cases                     | 05,06,07,08,34                                                                                                                                                                 |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10: HMAC DEC-05, dùng chung settle (trigger MANUAL chờ row lock), 401/400/404/409, một winner với worker; late success 409 chờ PAY-14    |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                    |
| Definition of Done             | Kế thừa baseline                                                                                                                                                               |

## PAY-12 — Tra cứu thông tin giao dịch

| Trường                         | Nội dung                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-12 / EP-02                                                                                                              |
| Loại                           | User Story                                                                                                                  |
| Title                          | Tra cứu thông tin giao dịch                                                                                                 |
| User Story nguồn               | Là Người vận hành, tôi muốn tra cứu theo payment hoặc reservation ID.                                                       |
| Business Value                 | tra cứu theo payment hoặc reservation ID.                                                                                   |
| Priority / Scope / Story Point | P1 / MUST / 3                                                                                                               |
| Sprint gốc / Stage đóng        | 2 / 3                                                                                                                       |
| Dependencies nguồn             | 05                                                                                                                          |
| Dependencies tinh chỉnh        | 05                                                                                                                          |
| Business Rules / Source        | BR-PAY-08; Catalog §4; BR-PAY-08                                                                                            |
| Acceptance Criteria nguồn      | Hai GET nội bộ đúng response contract; 404 nếu không tồn tại; read-only; không route qua Gateway.                           |
| Acceptance Criteria tinh chỉnh | Given UUID hợp lệ; When lookup; Then canonical DTO hoặc404; malformed UUID400; không mutation.                              |
| Related Files                  | src/api/payments.controller.ts; src/infrastructure/payment.repository.ts                                                    |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                         |
| Test Cases                     | 29                                                                                                                          |
| Current Status                 | IMPLEMENTED / SCOPED VERIFIED 2026-12-10: hai GET nội bộ đúng PaymentDetail/PaymentSummary, 400/404, read-only, Gateway 404 |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                 |
| Definition of Done             | Kế thừa baseline                                                                                                            |

## PAY-13 — Nghiệp vụ hoàn tiền

| Trường                         | Nội dung                                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-13 / EP-04                                                                                                                                                                        |
| Loại                           | User Story                                                                                                                                                                            |
| Title                          | Nghiệp vụ hoàn tiền                                                                                                                                                                   |
| User Story nguồn               | Là Người vận hành, tôi muốn hoàn toàn phần hoặc một phần chính xác.                                                                                                                   |
| Business Value                 | hoàn toàn phần hoặc một phần chính xác.                                                                                                                                               |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                         |
| Sprint gốc / Stage đóng        | 3 / 4                                                                                                                                                                                 |
| Dependencies nguồn             | 03,06,10                                                                                                                                                                              |
| Dependencies tinh chỉnh        | 03,06,10                                                                                                                                                                              |
| Business Rules / Source        | BR-PAY-07; BR-ASY-01; BR-PAY-07; BR-ASY-01                                                                                                                                            |
| Acceptance Criteria nguồn      | Chỉ SUCCEEDED; amount dương và không vượt số còn lại; tổng refund thành công ≤ amount; khóa/transaction chống race; ghi refunds và RefundCompleted nguyên tử; giữ trạng thái payment. |
| Acceptance Criteria tinh chỉnh | Given SUCCEEDED100.00; When refund30.00 rồi full remaining; Then tổng100.00; concurrent operations không vượt tiền thu và payment giữ SUCCEEDED.                                      |
| Related Files                  | src/application/refund-payment.ts; src/infrastructure/payment.repository.ts                                                                                                           |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                     |
| Test Cases                     | 13,14,16,40,44,48                                                                                                                                                                     |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                                                                  |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                           |
| Definition of Done             | Kế thừa baseline; full/partial refund phải chứng minh invariant bằng DB thật                                                                                                          |

## PAY-14 — Tự hoàn tiền khi thanh toán quá hạn

| Trường                         | Nội dung                                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-14 / EP-04                                                                                                                                                                        |
| Loại                           | User Story                                                                                                                                                                            |
| Title                          | Tự hoàn tiền khi thanh toán quá hạn                                                                                                                                                   |
| User Story nguồn               | Là Người mua vé, tôi muốn không mất tiền khi giữ chỗ hết hạn.                                                                                                                         |
| Business Value                 | không mất tiền khi giữ chỗ hết hạn.                                                                                                                                                   |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                         |
| Sprint gốc / Stage đóng        | 3 / 4                                                                                                                                                                                 |
| Dependencies nguồn             | 07,08,13                                                                                                                                                                              |
| Dependencies tinh chỉnh        | 07,08,13                                                                                                                                                                              |
| Business Rules / Source        | BR-PAY-04; BR-PAY-04                                                                                                                                                                  |
| Acceptance Criteria nguồn      | Đọc expires_at; nếu now > expires_at khi thành công, ghi SUCCEEDED và refund toàn phần, phát RefundCompleted; không PaymentSucceeded; retry không hoàn trùng; không gọi Registration. |
| Acceptance Criteria tinh chỉnh | Given decision_time > expires_at; When success settlement; Then SUCCEEDED+full refund+RefundCompleted cùng TX và không PaymentSucceeded; exactly expiry giữ strict >.                 |
| Related Files                  | src/application/settle-payment.ts; src/application/refund-payment.ts                                                                                                                  |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                     |
| Test Cases                     | 09,32,36                                                                                                                                                                              |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                                                                  |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                           |
| Definition of Done             | Kế thừa baseline; full/partial refund phải chứng minh invariant bằng DB thật                                                                                                          |

## PAY-15 — Xử lý thanh toán khi sự kiện bị hủy

| Trường                         | Nội dung                                                                                                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-15 / EP-04                                                                                                                                                                                                                            |
| Loại                           | User Story                                                                                                                                                                                                                                |
| Title                          | Xử lý thanh toán khi sự kiện bị hủy                                                                                                                                                                                                       |
| User Story nguồn               | Là Người tham dự, tôi muốn nhận lại toàn bộ tiền khi sự kiện bị hủy.                                                                                                                                                                      |
| Business Value                 | nhận lại toàn bộ tiền khi sự kiện bị hủy.                                                                                                                                                                                                 |
| Priority / Scope / Story Point | P0 / MUST / 8                                                                                                                                                                                                                             |
| Sprint gốc / Stage đóng        | 3 / 4                                                                                                                                                                                                                                     |
| Dependencies nguồn             | 04,06,13                                                                                                                                                                                                                                  |
| Dependencies tinh chỉnh        | 04,06,13                                                                                                                                                                                                                                  |
| Business Rules / Source        | BR-PAY-05,06; BR-ASY-02,05; BR-PAY-05,06; BR-ASY-05                                                                                                                                                                                       |
| Acceptance Criteria nguồn      | Consume EventCancelled; đúng event_id; SUCCEEDED hoàn đến 100% tổng tiền, PENDING chuyển FAILED, FAILED bỏ qua; không PaymentSucceeded cho giao dịch đã chặn; không ảnh hưởng event khác; dedupe và test race; chốt event đến đảo thứ tự. |
| Acceptance Criteria tinh chỉnh | Given EventCancelled; When consume/replay/race create/settle; Then pendingFAILED không PaymentFailed, succeeded refund remaining, không ảnh hưởng event khác.                                                                             |
| Related Files                  | src/application/cancel-event-payments.ts; src/infrastructure/payment.repository.ts                                                                                                                                                        |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                                                                         |
| Test Cases                     | 10,11,12,27,31,35,43,44                                                                                                                                                                                                                   |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                                                                                                                      |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                                                                               |
| Definition of Done             | Kế thừa baseline; full/partial refund phải chứng minh invariant bằng DB thật                                                                                                                                                              |

## PAY-16 — API hoàn tiền nội bộ và RBAC

| Trường                         | Nội dung                                                                                                                                                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-16 / EP-04/06                                                                                                                                                                                                                                    |
| Loại                           | User Story                                                                                                                                                                                                                                           |
| Title                          | API hoàn tiền nội bộ và RBAC                                                                                                                                                                                                                         |
| User Story nguồn               | Là Quản trị viên có quyền, tôi muốn hoàn tiền thủ công cho ngoại lệ.                                                                                                                                                                                 |
| Business Value                 | hoàn tiền thủ công cho ngoại lệ.                                                                                                                                                                                                                     |
| Priority / Scope / Story Point | P1 / MUST / 5                                                                                                                                                                                                                                        |
| Sprint gốc / Stage đóng        | 3 / 4                                                                                                                                                                                                                                                |
| Dependencies nguồn             | 13; Identity/Event                                                                                                                                                                                                                                   |
| Dependencies tinh chỉnh        | Identity authorization; không Event resolver (DEC-06); PAY-13                                                                                                                                                                                        |
| Business Rules / Source        | BR-PAY-07; BR-RBAC-01,02,04,07; Catalog §4; ADR 0003; BR-PAY-07                                                                                                                                                                                      |
| Acceptance Criteria nguồn      | POST refund, amount tùy chọn; xác thực context đáng tin; check payment.refund scope EVENT bằng user/org/event ID; deny hoặc lỗi Identity không mutation; 404 không tồn tại, 409 chưa thành công/vượt mức; không public; resolver thật để nghiệm thu. |
| Acceptance Criteria tinh chỉnh | Given trusted valid actor; When Identity allow đúng EVENT scope; Then refund; deny403/upstream502/missing actor401 không mutation; bỏ resolver dependency theo DEC-06.                                                                               |
| Related Files                  | src/api/payments.controller.ts; src/infrastructure/identity.client.ts                                                                                                                                                                                |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                                                                                    |
| Test Cases                     | 14,15,17,18,30,40                                                                                                                                                                                                                                    |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                                                                                                                                 |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                                                                                          |
| Definition of Done             | Kế thừa baseline; full/partial refund phải chứng minh invariant bằng DB thật                                                                                                                                                                         |

## PAY-17 — Retry, DLQ và idempotency

| Trường                         | Nội dung                                                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-17 / EP-07                                                                                                                                                                               |
| Loại                           | Technical Enabler                                                                                                                                                                            |
| Title                          | Retry, DLQ và idempotency                                                                                                                                                                    |
| User Story nguồn               | Là Người vận hành, tôi muốn phục hồi lỗi message mà không nhân đôi tiền.                                                                                                                     |
| Business Value                 | phục hồi lỗi message mà không nhân đôi tiền.                                                                                                                                                 |
| Priority / Scope / Story Point | P0 / MUST / 5                                                                                                                                                                                |
| Sprint gốc / Stage đóng        | 3 / 2                                                                                                                                                                                        |
| Dependencies nguồn             | 04,05,10                                                                                                                                                                                     |
| Dependencies tinh chỉnh        | 04,05,10                                                                                                                                                                                     |
| Business Rules / Source        | BR-ASY-02..04; BR-ASY-02–04                                                                                                                                                                  |
| Acceptance Criteria nguồn      | message_id=event_id; dedupe trước xử lý; mutation và processed_messages cùng transaction; ACK sau commit; retry 1s/5s/25s; NACK requeue=false; DLQ; replay thủ công cùng ID; không hot loop. |
| Acceptance Criteria tinh chỉnh | Given handler lỗi; When initial attempt và retry theo policy; Then1s/5s/25s rồi NACKfalse/DLQ; ACK chỉ sau commit; replay giữ ID.                                                            |
| Related Files                  | src/messaging/consumer.ts; src/infrastructure/payment.repository.ts                                                                                                                          |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                            |
| Test Cases                     | 02,12,21,22,38,41,48                                                                                                                                                                         |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                                                                         |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                                  |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                             |

## PAY-18 — Logging, Docker và cấu hình vận hành

| Trường                         | Nội dung                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PBI ID / Epic                  | PAY-18 / EP-09                                                                                                                                                                 |
| Loại                           | Technical Enabler                                                                                                                                                              |
| Title                          | Logging, Docker và cấu hình vận hành                                                                                                                                           |
| User Story nguồn               | Là Developer, tôi muốn chạy service ổn định trong môi trường local.                                                                                                            |
| Business Value                 | chạy service ổn định trong môi trường local.                                                                                                                                   |
| Priority / Scope / Story Point | P1 / MUST / 5                                                                                                                                                                  |
| Sprint gốc / Stage đóng        | 4 / 5                                                                                                                                                                          |
| Dependencies nguồn             | 02,03,04                                                                                                                                                                       |
| Dependencies tinh chỉnh        | 02,03,04                                                                                                                                                                       |
| Business Rules / Source        | BR-PAY-08; Architecture §5                                                                                                                                                     |
| Acceptance Criteria nguồn      | Dockerfile, compose service/migration/worker theo thiết kế; healthcheck, env mẫu không secret; structured log và request/correlation ID; không expose port nội bộ; smoke test. |
| Acceptance Criteria tinh chỉnh | Given isolated test config/image; When start/shutdown; Then internal ports không public, probes/logging đúng và recovery không mất pending work.                               |
| Related Files                  | Dockerfile; src/config.ts; src/messaging/worker.main.ts; root docker-compose.yml                                                                                               |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                            |
| Test Cases                     | 28,46                                                                                                                                                                          |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                                                           |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                    |
| Definition of Done             | Kế thừa baseline                                                                                                                                                               |

## PAY-19 — Unit Test, Integration Test và kiểm thử lỗi

| Trường                         | Nội dung                                                                                                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-19 / EP-08                                                                                                                                                                                  |
| Loại                           | Technical Enabler                                                                                                                                                                               |
| Title                          | Unit Test, Integration Test và kiểm thử lỗi                                                                                                                                                     |
| User Story nguồn               | Là Tester, tôi muốn kiểm chứng nghiệp vụ và độ tin cậy.                                                                                                                                         |
| Business Value                 | kiểm chứng nghiệp vụ và độ tin cậy.                                                                                                                                                             |
| Priority / Scope / Story Point | P0 / MUST / 8                                                                                                                                                                                   |
| Sprint gốc / Stage đóng        | 4 / 5                                                                                                                                                                                           |
| Dependencies nguồn             | 05–18                                                                                                                                                                                           |
| Dependencies tinh chỉnh        | 05–18                                                                                                                                                                                           |
| Business Rules / Source        | Toàn bộ MUST; Business rules §9; Messaging §6–9                                                                                                                                                 |
| Acceptance Criteria nguồn      | Test state, HMAC, idempotency, concurrency, refund, rollback, restart, outbox, retry/DLQ; dùng PostgreSQL và RabbitMQ thật cho integration; lưu kết quả; không coi mock frontend là bằng chứng. |
| Acceptance Criteria tinh chỉnh | Given real PostgreSQL/RabbitMQ harness; When chạy approved suite; Then giữ versions/report/assertions, Payment có trong coverage>=80%; không mock thay integration.                             |
| Related Files                  | root tests/payment-\*.spec.ts; jest.config.cjs; tsconfig.tests.json                                                                                                                             |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                                               |
| Test Cases                     | 01..48                                                                                                                                                                                          |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                                                                            |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                                     |
| Definition of Done             | Kế thừa baseline                                                                                                                                                                                |

## PAY-20 — Tích hợp Payment Saga liên Microservice

| Trường                         | Nội dung                                                                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-20 / EP-08                                                                                                                                                               |
| Loại                           | User Story                                                                                                                                                                   |
| Title                          | Tích hợp Payment Saga liên Microservice                                                                                                                                      |
| User Story nguồn               | Là Người mua vé, tôi muốn nhận vé hoặc giải phóng chỗ đúng kết quả.                                                                                                          |
| Business Value                 | nhận vé hoặc giải phóng chỗ đúng kết quả.                                                                                                                                    |
| Priority / Scope / Story Point | P0 / MUST / 8                                                                                                                                                                |
| Sprint gốc / Stage đóng        | 4 / 6                                                                                                                                                                        |
| Dependencies nguồn             | 19; Registration/Event/Identity                                                                                                                                              |
| Dependencies tinh chỉnh        | 19; Registration/Event/Identity                                                                                                                                              |
| Business Rules / Source        | BR-RSV-01..04; BR-PAY-01..08; Architecture §4.2, §7; Saga                                                                                                                    |
| Acceptance Criteria nguồn      | E2E vé miễn phí, paid success/failure, timeout, cancel event; Registration tự confirm/release; không vượt quota; kiểm tra quyền và Gateway; evidence producer/consumer thật. |
| Acceptance Criteria tinh chỉnh | Given producer/consumer thật; When free/paid/failure/expiry/cancel; Then Registration confirm/release đúng, không oversell, public boundary giữ đúng.                        |
| Related Files                  | root tests/payment-\*.spec.ts; future isolated integration harness                                                                                                           |
| Risks                          | HIGH; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                            |
| Test Cases                     | 24..28,30,37                                                                                                                                                                 |
| Current Status                 | BLOCKED cho nghiệm thu end-to-end                                                                                                                                            |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                                                                  |
| Definition of Done             | Kế thừa baseline                                                                                                                                                             |

## PAY-21 — Tài liệu và kịch bản nghiệm thu

| Trường                         | Nội dung                                                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| PBI ID / Epic                  | PAY-21 / EP-09                                                                                                                       |
| Loại                           | Technical Enabler                                                                                                                    |
| Title                          | Tài liệu và kịch bản nghiệm thu                                                                                                      |
| User Story nguồn               | Là Developer, tôi muốn bàn giao và demo có thể tái lập.                                                                              |
| Business Value                 | bàn giao và demo có thể tái lập.                                                                                                     |
| Priority / Scope / Story Point | P1 / MUST / 3                                                                                                                        |
| Sprint gốc / Stage đóng        | 4 / 6                                                                                                                                |
| Dependencies nguồn             | 18–20                                                                                                                                |
| Dependencies tinh chỉnh        | 18–20                                                                                                                                |
| Business Rules / Source        | DoD; toàn bộ MUST; Architecture §7                                                                                                   |
| Acceptance Criteria nguồn      | README, env, lệnh build/migrate/test, API/event contracts, runbook, demo và evidence; ghi rõ hạn chế còn mở; review nhóm.            |
| Acceptance Criteria tinh chỉnh | Given release candidate; When người khác theo runbook/demo; Then tái lập được, thấy evidence, limitations, compensation và rollback. |
| Related Files                  | README.md; docs/PAYMENT\_\*.md                                                                                                       |
| Risks                          | LOW; xem findings trong requirements và DEC-12..21 khi liên quan                                                                     |
| Test Cases                     | Handoff checklist; 30,37                                                                                                             |
| Current Status                 | SPECIFICATION ONLY / NOT IMPLEMENTED                                                                                                 |
| Definition of Ready            | Kế thừa baseline; DEC-12..21 ACCEPTED theo ADR-0010, vẫn chờ implementation approval và dependency evidence                          |
| Definition of Done             | Kế thừa baseline                                                                                                                     |

## PAY-22 — Tự hoàn tiền khi người dùng hủy giữ chỗ

| Trường                         | Nội dung                                                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-22 / EP-04                                                                                                                                                      |
| Loại                           | User Story                                                                                                                                                          |
| Title                          | Tự hoàn tiền khi người dùng hủy giữ chỗ                                                                                                                             |
| User Story nguồn               | Là Người mua vé, tôi muốn tự nhận hoàn tiền trong race hủy trước hạn.                                                                                               |
| Business Value                 | tự nhận hoàn tiền trong race hủy trước hạn.                                                                                                                         |
| Priority / Scope / Story Point | P2 / STRETCH / 8                                                                                                                                                    |
| Sprint gốc / Stage đóng        | Không xếp / DEFERRED                                                                                                                                                |
| Dependencies nguồn             | 01; nhóm duyệt                                                                                                                                                      |
| Dependencies tinh chỉnh        | 01; nhóm duyệt                                                                                                                                                      |
| Business Rules / Source        | ADR-0008; DEC-02; Messaging §13.4                                                                                                                                   |
| Acceptance Criteria nguồn      | Chỉ triển khai sau phê duyệt queue payment.refund / reservation.released.v1; dedupe, scope đúng reservation, không over-refund, kiểm thử race và cập nhật contract. |
| Acceptance Criteria tinh chỉnh | Given approval riêng; When duplicate/reordered ReservationReleased; Then đúng reservation, không over-refund; chưa triển khai trong MUST.                           |
| Related Files                  | Chưa cho phép tạo file; cần contract decision riêng                                                                                                                 |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                                 |
| Test Cases                     | PROPOSED release compensation cases                                                                                                                                 |
| Current Status                 | NOT IMPLEMENTED — STRETCH/DEFERRED                                                                                                                                  |
| Definition of Ready            | Kế thừa baseline; STRETCH cần approval feature/contract riêng                                                                                                       |
| Definition of Done             | Kế thừa baseline                                                                                                                                                    |

## PAY-23 — Tích hợp cổng thanh toán thực tế

| Trường                         | Nội dung                                                                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-23 / EP-03                                                                                                                                                    |
| Loại                           | User Story                                                                                                                                                        |
| Title                          | Tích hợp cổng thanh toán thực tế                                                                                                                                  |
| User Story nguồn               | Là Người mua vé, tôi muốn thanh toán qua provider thật.                                                                                                           |
| Business Value                 | thanh toán qua provider thật.                                                                                                                                     |
| Priority / Scope / Story Point | P2 / STRETCH / 13                                                                                                                                                 |
| Sprint gốc / Stage đóng        | Không xếp / DEFERRED                                                                                                                                              |
| Dependencies nguồn             | 07,13; nhóm duyệt                                                                                                                                                 |
| Dependencies tinh chỉnh        | 07,13; nhóm duyệt                                                                                                                                                 |
| Business Rules / Source        | STRETCH; chưa freeze provider contract; Architecture §3.4 STRETCH                                                                                                 |
| Acceptance Criteria nguồn      | Chọn provider sau duyệt; sandbox, webhook xác thực, idempotency, đối chiếu kết quả, không lưu dữ liệu thẻ; test refund và lỗi; không thay MUST.                   |
| Acceptance Criteria tinh chỉnh | Given provider approval; When webhook/refund sandbox; Then auth/idempotency đúng contract mới; không lưu card data.                                               |
| Related Files                  | Chưa cho phép tạo file; cần provider decision riêng                                                                                                               |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                                               |
| Test Cases                     | PROPOSED provider cases                                                                                                                                           |
| Current Status                 | NOT IMPLEMENTED — STRETCH/DEFERRED; provider đề xuất SePay sandbox theo ADR-0012 (PROPOSED 2026-12-10, thay ADR-0011 VNPAY); chờ duyệt, PAY-10 và PAY-13/14 trước |
| Definition of Ready            | Kế thừa baseline; STRETCH cần approval feature/contract riêng                                                                                                     |
| Definition of Done             | Kế thừa baseline                                                                                                                                                  |

## PAY-24 — Khởi tạo giao dịch qua REST nội bộ

| Trường                         | Nội dung                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-24 / EP-02                                                                                                                            |
| Loại                           | User Story                                                                                                                                |
| Title                          | Khởi tạo giao dịch qua REST nội bộ                                                                                                        |
| User Story nguồn               | Là Người vận hành, tôi muốn khởi tạo thủ công khi có nhu cầu.                                                                             |
| Business Value                 | khởi tạo thủ công khi có nhu cầu.                                                                                                         |
| Priority / Scope / Story Point | P2 / STRETCH / 5                                                                                                                          |
| Sprint gốc / Stage đóng        | Không xếp / DEFERRED                                                                                                                      |
| Dependencies nguồn             | 05; nhóm duyệt                                                                                                                            |
| Dependencies tinh chỉnh        | 05; nhóm duyệt                                                                                                                            |
| Business Rules / Source        | STRETCH; chưa freeze create contract; Catalog §4 STRETCH                                                                                  |
| Acceptance Criteria nguồn      | POST /internal/payments theo contract được duyệt; xác thực, validate, chống trùng reservation; không public; không phá luồng event chính. |
| Acceptance Criteria tinh chỉnh | Given REST contract approval; When create lặp; Then unique reservation, internal-only, không phá event flow.                              |
| Related Files                  | Chưa cho phép tạo file; cần REST contract riêng                                                                                           |
| Risks                          | MEDIUM; xem findings trong requirements và DEC-12..21 khi liên quan                                                                       |
| Test Cases                     | PROPOSED REST creation cases                                                                                                              |
| Current Status                 | NOT IMPLEMENTED — STRETCH/DEFERRED                                                                                                        |
| Definition of Ready            | Kế thừa baseline; STRETCH cần approval feature/contract riêng                                                                             |
| Definition of Done             | Kế thừa baseline                                                                                                                          |

## PAY-25 — Báo cáo đối soát giao dịch

| Trường                         | Nội dung                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| PBI ID / Epic                  | PAY-25 / EP-09                                                                                                        |
| Loại                           | User Story                                                                                                            |
| Title                          | Báo cáo đối soát giao dịch                                                                                            |
| User Story nguồn               | Là Người vận hành, tôi muốn đối chiếu tiền thu và tiền hoàn.                                                          |
| Business Value                 | đối chiếu tiền thu và tiền hoàn.                                                                                      |
| Priority / Scope / Story Point | P2 / STRETCH / 8                                                                                                      |
| Sprint gốc / Stage đóng        | Không xếp / DEFERRED                                                                                                  |
| Dependencies nguồn             | 12,13; nhóm duyệt                                                                                                     |
| Dependencies tinh chỉnh        | 12,13; nhóm duyệt                                                                                                     |
| Business Rules / Source        | STRETCH; BR-PAY-07; Architecture §3.4 STRETCH                                                                         |
| Acceptance Criteria nguồn      | Định nghĩa phạm vi, nguồn và kỳ báo cáo; tổng thu/hoàn chính xác; quyền truy cập và kiểm thử; không truy cập DB chéo. |
| Acceptance Criteria tinh chỉnh | Given report scope approval; When đối soát theo kỳ; Then totals chính xác, access đúng, không query cross-service DB. |
| Related Files                  | Chưa cho phép tạo file; cần scope/report contract riêng                                                               |
| Risks                          | LOW; xem findings trong requirements và DEC-12..21 khi liên quan                                                      |
| Test Cases                     | PROPOSED reconciliation cases                                                                                         |
| Current Status                 | NOT IMPLEMENTED — STRETCH/DEFERRED                                                                                    |
| Definition of Ready            | Kế thừa baseline; STRETCH cần approval feature/contract riêng                                                         |
| Definition of Done             | Kế thừa baseline                                                                                                      |

## Các ràng buộc cross-PBI

PAY-08 success chưa được nghiệm thu đầy đủ trước PAY-14 late branch. PAY-17 dedupe/retry làm cùng PAY-05/10; PAY-18 logging/config từ foundation; PAY-19 tests xuyên suốt. PAY-15 lock protocol theo DEC-13 đã ACCEPTED nhưng cần concurrency evidence trước khi coi checkout an toàn. Không biến các thay đổi thứ tự này thành dependency cycle giữa toàn bộ PBI: dùng engineering subtask và acceptance gate trong plan.

PAY-22 automatic compensation, PAY-23 real provider, PAY-24 REST create và PAY-25 reconciliation vẫn STRETCH; không Ops UI MUST, không circuit-breaker framework bắt buộc, không seed production mới.

## Định danh bổ sung đã tồn tại — không xóa hoặc gán lại

| ID     | Ý nghĩa lịch sử được giữ                     | Trạng thái / quan hệ với ID gốc                                                                               | Estimate                        |
| ------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| PAY-26 | Đồng bộ feature/payment với baseline d538e33 | Historical IMPLEMENTED theo commit033ec12; không tự fetch/merge lại; liên kết PAY-01                          | 3 SP lịch sử, không cộng vào105 |
| PAY-27 | Sinh/xác thực Payment HTTP/event artifacts   | PARTIALLY IMPLEMENTED; positive contract check từng PASS; overlap PAY-01/04/19                                | 3 SP lịch sử, không cộng vào105 |
| PAY-28 | Domain race guards                           | SPECIFICATION ONLY; track trong PAY-05/13/15 và DEC-13; references cũ phải đọc theo mapping gốc mới khôi phục | 3 SP lịch sử, không cộng vào105 |
| PAY-29 | Verification gates                           | NOT IMPLEMENTED cho Payment runtime; liên kết PAY-19/20/21                                                    | 3 SP lịch sử, không cộng vào105 |

Chưa thêm PBI MUST mới: các khoảng trống được bổ sung vào AC/tasks hiện hữu. Không lấy20ý nghĩa ID sai trong Markdown trước đây làm baseline; Excel/Word giữ nguyên. Approval lần này cho phép sửa tài liệu, chưa cho triển khai code hoặc đổi contracts.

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
