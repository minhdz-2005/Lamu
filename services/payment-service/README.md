# Payment Service

## Bắt đầu nhanh

Người nhận bàn giao đọc [Runbook vận hành, demo và bàn giao](docs/PAYMENT_RUNBOOK.md): cấu hình, build/migrate/test, chạy Compose, hợp đồng API/event, vận hành (log, DLQ, refund), demo nghiệm thu `npm run demo:payment`, bù trừ, rollback, giới hạn còn mở và checklist bàn giao. Các mục bên dưới là lịch sử theo task.

## Chờ checkout và thử lại — 13/12/2026

Giao diện thông báo đang chuẩn bị thanh toán, chỉ tự thử lại HTTP 404 với tối đa 6 lần gửi và cho phép người dùng thử lại với cùng giữ chỗ. Ngân sách 12 giây bao gồm các lệnh POST checkout và khoảng chờ; GET của nút Thử lại sau khi hết lượt/ngân sách và của đường khôi phục chuyển trang nằm ngoài ngân sách này; giai đoạn chuyển trang cũng được tính riêng. Khóa ký được giữ phía server; giao diện chỉ xác nhận kết quả tiền và vé theo trạng thái do server trả về. Helper có 24 kiểm thử PASS, 8/8 mutation bị bắt bằng assertion và 7/7 kịch bản trình duyệt với phản hồi điều khiển PASS. Các gate đều PASS: checkout 748, DB 712, m1 989 và frontend 107 kiểm thử. [Báo cáo bằng chứng, ưu nhược điểm và cải thiện](docs/PAYMENT_CHECKOUT_READINESS_EVALUATION.md). Lượt bị gián đoạn và lượt thanh toán QR thành công dùng hai giữ chỗ riêng; không suy rộng thành hoàn tất toàn bộ PAY-20, PAY-22 hoặc production.

## Hủy giữ chỗ thống nhất — 13/12/2026

Trong mode SePay, nút Hủy giữ chỗ tại sự kiện dùng cùng backend với trang return, có xác nhận và chặn đồng thời checkout/hủy. Chưa có checkout: failure, closure và outbox cùng transaction; checkout đã bắt đầu: xác minh provider, không fallback DELETE. Quay lại/reload khôi phục ID giữ chỗ theo phiên và sự kiện, lấy trạng thái/tiền từ server. Sandbox ba đơn đã xác minh hủy trước checkout, hủy sau QR và giữ vé khi tiền đã về; tồn kho cuối 3/1/0/2. Gates checkout 748, DB 712, m1 989 và frontend 83 PASS; 9/9 mutations bị bắt. [Đánh giá và giới hạn](docs/PAYMENT_SEPAY_CANCELLATION_EVALUATION.md). PAY-20 vẫn PARTIAL, PAY-22 và production chưa đóng.

## Hủy checkout qua backend — checkpoint trước hợp nhất (13/12/2026)

Trang return có nút hủy và bước xác nhận; Gateway JWT chuyển POST /api/payments/cancel tới Payment, kiểm chủ reservation và đối soát SePay trước/sau. Sandbox đã xác nhận PENDING → CANCELLED → RELEASED; hủy sau khi trả tiền bị trả 409 và vé giữ nguyên. 202 chưa chắc đã hủy, không phải durable cancellation job. [Báo cáo, giới hạn và phương án cải thiện](docs/PAYMENT_SEPAY_CANCELLATION_EVALUATION.md). Các gate736/700/977 và frontend66 PASS; chưa đóng toàn bộ PAY-20/PAY-22.

## PAY-23 — baseline SePay sandbox (12/12/2026, trước bổ sung hủy)

Hosted QR → API CAPTURED/APPROVED → receipt → CONFIRMED → vé ISSUED đã chạy trên stack thật với key sandbox, không tiền production. Đơn thử thứ hai hủy qua API đã RELEASED. [Báo cáo đánh giá và phương án cải thiện](docs/PAYMENT_SEPAY_SANDBOX_EVALUATION.md); [ADR-0012](../../docs/adr/0012-sepay-sandbox-provider.md).

Bật PAYMENT_PROVIDER_MODE=sepay_sandbox, tự ghi merchant/key vào .env; không gửi key trong chat. TTL 900 ở Registration/Payment; frontend NEXT_PUBLIC_AUTH_MODE=real và NEXT_PUBLIC_PAYMENT_PROVIDER=sepay. Gateway chỉ mở POST /api/payments/checkout, không public lookup/refund/simulate. Polling là nguồn xác nhận, return URL không phải bằng chứng tiền. PENDING_MANUAL phải được ops hoàn bên ngoài rồi xác nhận; chưa có audit người/thời điểm xác nhận lưu bền vững. Các mục dưới là lịch sử trước PAY-23.

## Stage 2 PAY-05 hiện tại — 2026-12-10

**PAY-05 IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** `ReservationCreated` có phí tạo đúng một payment PENDING (mock: due = thời điểm xử lý + delay; manual: due NULL), vé miễn phí không tạo payment, tombstone có sẵn tạo FAILED `EVENT_CANCELLED`; marker `processed_messages` và payment cùng một transaction dưới event advisory lock; ACK chỉ sau commit; payload immutable mâu thuẫn → DLQ sau 4 attempts. [Evidence](docs/PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10).

```powershell
npm run test:payment:checkout
```

Gate comprehensive (cũng là `npm run test:payment`): build runtime/Payment, cấp PostgreSQL disposable qua `scripts/test-db.cjs`, các broker specs tự cấp RabbitMQ disposable; **cần Docker**. Gồm kill/restart compiled worker process. `test:payment:db` và `test:payment:messaging` vẫn chạy riêng với source mới. Spec mới `tests/payment-*.spec.*` phải được thêm vào `scripts/test-payment-checkout.cjs` (và `test-payment-db.cjs` nếu không cần RabbitMQ): `tests/payment-test-discovery.spec.ts` (PAY-19) sẽ fail nếu quên, kể cả khi ai đó hạ ngưỡng coverage 80% hoặc thu hẹp phạm vi coverage. Ma trận bằng chứng TC-PAY-01..48: [Evidence PAY-19](docs/PAYMENT_TEST_PLAN.md#evidence-pay-19--2026-12-11).

Worker opt-in (không tự start trong HTTP `main.ts`), subscribe `payment.checkout` và `payment.event-cancelled` (PAY-15, channel riêng), dùng chung `paymentConfig` (DATABASE_URL, RABBITMQ_URL, IDENTITY_URL, PAYMENT_SIMULATE_HMAC_SECRET, scheduling):

```powershell
npm run build -w @lamu/payment
npm run worker -w @lamu/payment
```

Worker còn chạy mock poller (PAY-07) và outbox relay (PAY-10). Mục PAY-04 bên dưới là lịch sử.

Docker/Compose (PAY-18): một image (`services/payment-service/Dockerfile`, chạy bằng user `node`) cho hai process: HTTP service và worker. Profile Compose `payment` gồm `payment-migrate` (chạy `db:deploy` một lần), `payment-service` (healthcheck `/readyz`, `HTTP_LOG=1`) và `payment-worker` (`stop_grace_period: 40s` để SIGTERM drain message đang retry). Không service nào publish port ra host (BR-PAY-08); Gateway không route Payment. Cần `.env` có `PAYMENT_SIMULATE_HMAC_SECRET` ngẫu nhiên ≥ 32 byte (tạo bằng `scripts/init-local-env.cjs`, không commit). Refund cần Identity (profile `m1`), không có thì trả 502.

```powershell
docker compose --profile payment up --build -d --wait payment-service payment-worker
```

Log của worker là JSON một dòng (`time`, `level`, `service`, `event`, ví dụ `worker_ready`, `consumer_failure`); message vào DLQ được báo kèm `message_id`, `correlation_id`. Không in URL, secret hay nội dung message. Smoke Compose thật (project tạm riêng, tự dọn, không chạm stack demo; build image nên mất vài phút):

```powershell
npm run test:payment:compose
```

Refund thủ công (PAY-16): `POST /internal/payments/{paymentId}/refund` với header `X-User-Id` (UUID) và body tùy chọn `{amount?, reason?}`. Thứ tự: thiếu/sai `X-User-Id` → 401; path/body sai → 400; payment không có → 404; hỏi Identity `payment.refund` trên scope `EVENT` (`event_id`, `organization_id` lấy từ chính payment, không gọi Event) **trước khi** khóa gì; deny → 403, Identity lỗi/timeout (`PAYMENT_IDENTITY_TIMEOUT_MS`, mặc định 3000) → 502; payment chưa `SUCCEEDED`, vượt phần còn lại hoặc đã hoàn hết → 409. Deny/lỗi không ghi gì. Không có Idempotency-Key (DEC-15): nếu mất response, đọc `GET /internal/payments/{paymentId}` (`refunded_amount`) trước khi gọi lại, vì gọi lại là một refund mới (tổng không bao giờ vượt `amount`).

Replay DLQ thủ công (PAY-17, BR-ASY-04), chỉ cần `RABBITMQ_URL`, mỗi lần tối đa 100 message, mặc định 1:

```powershell
npm run build -w @lamu/payment
npm run dlq:replay -w @lamu/payment -- --queue payment.checkout --count 1
```

Script lấy từng message trong `<queue>.dlq`, publish lại đúng exchange/routing key gốc theo catalog với **cùng** `message_id` và properties (bỏ header `x-death*`), chỉ ACK khỏi DLQ sau khi broker confirm và route được. Dừng và để nguyên message nếu không phải event của queue đó (`UNREPLAYABLE`), không route được (`UNROUTABLE`) hoặc không có confirm (`NOT_CONFIRMED`); in báo cáo JSON, exit 1 khi dừng vì lỗi. Publish qua exchange gốc nên consumer khác cùng binding (ví dụ Registration với `event.cancelled.v1`) cũng nhận lại và tự chống trùng theo `message_id`. Chỉ replay sau khi đã sửa nguyên nhân.

## Stage 2 PAY-04 — 2026-12-02 (lịch sử)

**PAY-04 technical messaging foundation IMPLEMENTED / VERIFIED.** Catalog/schema validation, metadata/properties, durable topology và manual-ACK injected-handler consumer đã qua scoped gates. Base cb01f2b đã merge main@19d8530 (PR #12); EventCancelled giữ canonical producer event-service, schema vẫn strict. Người dùng đã cho phép commit/push PAY-04, chưa triển khai PAY-05. Snapshot trước push: final pre-push/push outcome PENDING; actual hook và remote outcome báo trong chat; [checkpoint hiện hành](docs/PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02) và [evidence lịch sử](docs/PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01) tách rõ phạm vi. Audit 25 findings (4 HIGH inherited, 19 MODERATE, 2 LOW, 0 CRITICAL), không vulnerability-free claim.

```powershell
npm run test:payment:messaging
```

Runner build rồi chạy units và 8 actual disposable RabbitMQ cases; gồm actual 31s malformed DLQ, restart persistence và 255 ASCII wire boundary. Correlation wire <=255 UTF-8 bytes, DB TEXT không đổi; multibyte boundaries là unit-only. Command test không start production worker hoặc tạo payment/refund. Canonical JSON/schema artifacts cần được giữ tại module-relative runtime path khi packaging sau này.

## Stage 1 — snapshot trước PAY-04

**PAY-03 schema/migrations IMPLEMENTED / VERIFIED.** Stage 1 technical foundation có evidence gates PASS; user đã cho phép commit/push. Snapshot trước commit/push sau lockfile-only cross-spawn 7.1.2 security patch: actual pre-push hook chặn remote nếu full tests/build chưa PASS; kết quả vận hành cuối được báo trong chat. Current audit còn 3 HIGH / 0 CRITICAL effect/Prisma inherited; không security-clean claim. PAY-04 Stage 2 NOT STARTED. [Pre-commit security evidence](docs/PAYMENT_TEST_PLAN.md#pre-commit-security-review-và-lockfile-patch--2026-12-01).

```powershell
npm run test:payment:db
```

Command tự tạo PostgreSQL 16 tmpfs riêng, credentials chỉ trong memory, validate/build, chạy DB/migration + foundation suites và cleanup; không đọc .env, không cần RabbitMQ hoặc migrate DB demo. Populated upgrade test harden chính initial schema đã có đủ columns, không giả định legacy backfill.

Hardening từ chối invalid financial rows và rollback schema, nhưng Prisma failed migration history vẫn cần reviewed repair/resolve workflow trước deploy retry. Không tự sửa/reset/backfill dữ liệu hoặc mutate migration history.

## PAY-02 — evidence foundation 2026-11-30

**VERIFIED foundation; mandatory CONSTRAINTS gates PASS.** Full root regression: 36 suites / 226 tests PASS, 0 fail; baseline optional provider skips còn 1 suite / 3 tests. Real dependency readiness/outage/recovery PASS. Audit bổ sung vẫn FAIL 4 HIGH kế thừa effect/Prisma; [evidence và giới hạn](docs/PAYMENT_TEST_PLAN.md#kết-quả-nghiệm-thu-cuối-pay-02-foundation--2026-11-30). Đây là evidence PAY-02 trước khi mở riêng PAY-03; không suy thành toàn Stage 1 Done.

Đã có NestJS HTTP bootstrap, validated config, `/healthz` liveness và `/readyz` kiểm PostgreSQL + RabbitMQ. PAY-03 schema/migrations hiện IMPLEMENTED và focused verified; business endpoints, consumer/topology, mock settlement hoặc refund chưa có. Phần nghiệp vụ bên dưới mô tả target, chưa triển khai.

Từ repository root:

```powershell
npm run build -w @lamu/runtime
npm run build -w @lamu/payment
npm run start -w @lamu/payment
npm run test:payment
npm run test:payment:integration
```

Nghiệm thu real dependency: `npm run test:payment:integration` tự tạo PostgreSQL/RabbitMQ disposable, kiểm healthy/outage/recovery/sai credentials và dọn tài nguyên. Cần Docker Desktop/Linux engine. Credentials chỉ trong bộ nhớ, không đọc `.env`, không tạo bảng Payment. [Evidence hiện hành](docs/PAYMENT_TEST_PLAN.md#tái-kiểm-tra-pay-02-trên-hạ-tầng-biệt-lập--2026-11-30).

Full root regression có browser tests qua Next → Gateway → Identity. Build frontend với auth mode thật trước khi chạy disposable runner; Next thay giá trị public env ở build time, đặt env chỉ lúc start không đủ:

```powershell
$env:NEXT_PUBLIC_AUTH_MODE = "real"
npm --prefix frontend run build
npm run test:m1
```

Trước start, cung cấp environment riêng cho Payment; không dùng nhầm Identity DATABASE_URL. Không tự đọc file `.env` hoặc có credential fallback. Liveness vẫn200 khi dependency down; readiness503 sanitized. Chưa tích hợp Payment container vào Compose trong PAY-02.

| Environment                          | Quy định                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| DATABASE_URL                         | Bắt buộc postgres/postgresql URL tới payment_db, có database path             |
| RABBITMQ_URL                         | Bắt buộc amqp/amqps URL, credentials lấy từ môi trường                        |
| IDENTITY_URL                         | Bắt buộc HTTP(S) base URL, không credentials/query/hash                       |
| PAYMENT_SIMULATE_HMAC_SECRET         | Bắt buộc >=32bytes, không placeholder; chỉ validate config, chưa simulate API |
| PORT                                 | Default8080;1..65535                                                          |
| PAYMENT_PROBE_TIMEOUT_MS             | Default3000;1..60000ms; timeout và abort transport                            |
| RATE_LIMIT_MAX / AUTH_RATE_LIMIT_MAX | Default100/20;1..100000                                                       |
| PAYMENT_PROVIDER_MODE                | mock hoặc manual; defaultmock, chưa có provider runtime                       |
| PAYMENT_MOCK_DELAY_SECONDS           | Default5; positive integer, nhỏ hơn TTL                                       |
| RESERVATION_HOLD_TTL_SECONDS         | Default120; positive integer                                                  |

Readiness chỉ SELECT1 qua pg và handshake/close AMQP, không domain writes/assert queue/exchange. Shared runtime setup cung cấp request ID, Helmet, rate limiting, validation/error filter và shutdown hooks. Unit/HTTP/transport-failure/built-startup tests PASS; healthy real DB+broker và full regression PAY-02 đã có evidence; thay đổi PAY-03 vẫn cần các gate cuối riêng. Xem [evidence](docs/PAYMENT_TEST_PLAN.md#evidence-pay-02--2026-11-30).

Một câu: ghi nhận **một lượt giữ chỗ có phí đã trả hay chưa**, và hoàn tiền khi sự kiện bị hủy. Database: `payment_db`.

`reservation_id`, `user_id`, `event_id`, `organization_id` ở đây là ID tham chiếu, không có FK chéo.

## Phần này lo gì

- Giao dịch: mỗi lượt giữ chỗ có phí tạo đúng một giao dịch, kèm số tiền, loại tiền, trạng thái chờ/thành công/thất bại.
- Cổng thanh toán: ở bản này là đồ giả lập cho demo. Sau một khoảng thời gian cấu hình được, giao dịch tự chốt thành công; cũng có một endpoint nội bộ cho phép bấm ra kết quả thành công hoặc thất bại khi trình bày.
- Hoàn tiền: hoàn toàn phần hoặc một phần theo yêu cầu, và **tự động hoàn 100%** cho mọi giao dịch thành công của một sự kiện vừa bị hủy — không có màn hình hoàn tiền thủ công.
- Tra cứu: cho phép hỏi trạng thái tiền của một lượt giữ chỗ, phục vụ demo và báo cáo.

## Nguyên tắc cứng

- Phần này **không** sửa chỗ ngồi và **không** xuất vé. Nó chỉ nói kết quả trả tiền; vé là việc của service vé.
- Phần này khởi động bằng tin "có người vừa giữ chỗ" từ hàng đợi, **không** bằng lệnh gọi từ frontend. Frontend không có màn hình nào chạm tới tiền.
- Một lượt giữ chỗ chỉ tạo đúng một giao dịch, kể cả khi tin tới hai lần.
- Tin tới không được xử lý hai lần; mỗi tin đã xử lý được ghi lại để lần sau bỏ qua.
- Kết quả trả tiền chỉ đi tới service vé qua thông báo, không qua gọi ngược.

## API phải cung cấp

Nguồn hợp đồng là [docs/api/catalog.md](../../docs/api/catalog.md). Bảng này không định nghĩa API mới.

| API                                                     | Dùng để làm gì                                                                                                                 | Ai gọi                                                   | Quyền              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | ------------------ |
| `GET /internal/payments/{paymentId}`                    | Trạng thái một giao dịch                                                                                                       | Service khác trong network nội bộ, hoặc cổng vào khi cần | Nội bộ             |
| `GET /internal/payments/by-reservation/{reservationId}` | Giao dịch của một lượt giữ chỗ, dùng cho demo và đối soát                                                                      | Lời gọi trong network nội bộ                             | Nội bộ             |
| `POST /internal/payments/{paymentId}/simulate`          | Bấm kết quả thành công/thất bại khi trình diễn; có chữ ký chặn bên ngoài bấm                                                   | Người vận hành demo                                      | Nội bộ             |
| `POST /internal/payments/{paymentId}/refund`            | Hoàn tiền thủ công toàn phần hoặc một phần cho ngoại lệ (PAY-16); hủy sự kiện thì refund tự động qua `EventCancelled` (PAY-15) | Người vận hành, lời gọi trong network nội bộ             | `payment.refund`   |
| `GET /healthz`                                          | Liveness: process còn sống; không kiểm dependency                                                                              | Docker Compose                                           | Không qua cổng vào |

Bốn API trên là toàn bộ phần cổng của service này; frontend không gọi bất kỳ API nào trong số đó trực tiếp.

Chưa làm trong 4 tuần (STRETCH): tạo giao dịch bằng lệnh gọi trực tiếp, cổng thanh toán thật, báo cáo đối soát.

## Nhận tin đến

| Thông báo            | Từ ai         | Phần này làm gì                                                                                                     |
| -------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ReservationCreated` | Vé & chỗ ngồi | Tạo giao dịch ở trạng thái chờ, nhớ cả `event_id` và `organization_id` từ tin, rồi cho cổng giả lập trả kết quả     |
| `EventCancelled`     | Sự kiện       | Hoàn 100% mọi giao dịch thành công của sự kiện đó; giao dịch còn chờ thì chuyển sang thất bại và không thu tiền nữa |

## Báo tin đi

| Thông báo          | Khi nào                                                                                                     | Ai nghe trong bản MUST |
| ------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------- |
| `PaymentSucceeded` | Giao dịch thành công **và lượt giữ chỗ còn hạn**. Hết hạn thì không phát tin này, mà phát `RefundCompleted` | Vé & chỗ ngồi          |
| `PaymentFailed`    | Giao dịch thất bại                                                                                          | Vé & chỗ ngồi          |
| `RefundCompleted`  | Đã hoàn tiền: tự hoàn khi sự kiện bị hủy, hoặc hoàn theo lệnh ops ở endpoint nội bộ                         | chưa có                |

`ReservationCreated` mang `expires_at`, nên phần này biết hạn giữ chỗ mà không phải hỏi lại. Hai quy tắc chốt ở [docs/architecture.md §4.2](../../docs/architecture.md):

- Chuẩn bị chốt thành công mà `now > expires_at` → ghi `SUCCEEDED`, tự tạo một `refunds` toàn phần, phát `RefundCompleted`, **không** phát `PaymentSucceeded`.
- Nhận `EventCancelled` mà giao dịch còn `PENDING` → chuyển thẳng `FAILED`, **không** phát `PaymentSucceeded` hay `PaymentFailed` (`DEC-08`). Đang hủy thì đừng thu tiền nữa.

## Bộ tài liệu thiết kế & triển khai (`Stage 0`)

- [Phân tích hiện trạng Repository](docs/PAYMENT_REPOSITORY_ANALYSIS.md)
- [Phân tích Yêu cầu Nghiệp vụ & Phi nghiệp vụ](docs/PAYMENT_REQUIREMENTS_ANALYSIS.md)
- [Product Backlog đã tinh chỉnh (`PAY-01` – `PAY-29`)](docs/PAYMENT_PRODUCT_BACKLOG_REFINED.md)
- [Thiết kế Kiến trúc](docs/PAYMENT_ARCHITECTURE_DESIGN.md)
- [Đặc tả Kỹ thuật Chi tiết](docs/PAYMENT_TECHNICAL_SPECIFICATION.md)
- [Kế hoạch Triển khai (`Stage 0` – `Stage 6`)](docs/PAYMENT_IMPLEMENTATION_PLAN.md)
- [Kế hoạch Kiểm thử](docs/PAYMENT_TEST_PLAN.md)
- [Sổ Quyết định Kỹ thuật (`DEC-01` – `DEC-11`)](docs/PAYMENT_DECISION_REGISTER.md)
- [Tiêu chuẩn Kỹ thuật & Clean Code](docs/PAYMENT_ENGINEERING_STANDARDS.md)
- [Ma trận Truy vết Yêu cầu](docs/PAYMENT_TRACEABILITY_MATRIX.md)
