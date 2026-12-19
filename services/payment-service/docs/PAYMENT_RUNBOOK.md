# Payment Service — Runbook vận hành, demo và bàn giao

Cập nhật: 2026-12-12 (PAY-23 sandbox; PAY-21 runbook). Tài liệu này dành cho người nhận bàn giao: dựng, chạy, kiểm thử, demo, vận hành và rollback Payment Service mà không cần đọc lịch sử phát triển. Lịch sử từng task nằm ở [README](../README.md) và các mục Evidence trong [PAYMENT_TEST_PLAN.md](PAYMENT_TEST_PLAN.md).

Mọi lệnh chạy từ gốc repo (`E:\SEM7\02_KTHDV\Lamu` hoặc bản clone của bạn), trên Windows PowerShell hoặc Git Bash, với Docker Desktop đang chạy. Runbook này **được kiểm bằng test**: `tests/payment-runbook.spec.ts` kiểm rằng mọi biến môi trường, lệnh npm, route HTTP, exchange, routing key, queue và link trong file này khớp với code.

## 1. Tổng quan

- Package `@lamu/payment` (`services/payment-service`): NestJS + Prisma 7.10.1 + PostgreSQL 16 (`payment_db` riêng, ADR-0001) + RabbitMQ 4.4. Tiền là chuỗi decimal 2 chữ số, wire `snake_case`.
- Hai process từ **một image**:
  - **HTTP service** (`dist/main.js`, cổng 8080 trong network `backend`): `/healthz`, `/readyz` và các route `/internal/...`. Không publish port ra host; Gateway chỉ route checkout/hủy checkout có JWT, không route lookup/refund/simulate (BR-PAY-08, ADR-0012).
  - **Worker** (`dist/messaging/worker.main.js`): consumer `payment.checkout` (tạo payment từ `ReservationCreated`), consumer `payment.event-cancelled` (hủy sự kiện → FAILED/refund), mock poller (chốt payment tới hạn), outbox relay (một relay duy nhất, DEC-14) phát `PaymentSucceeded`, `PaymentFailed`, `RefundCompleted` ra exchange `luma.payment`.
- Bảo đảm chính: outbox ghi cùng transaction với thay đổi nghiệp vụ; consumer chống trùng theo `message_id` trong cùng transaction rồi mới ACK; retry 1s/5s/25s rồi `nack(requeue=false)` vào DLQ; không gọi HTTP/AMQP khi giữ lock; event lock trước row lock (DEC-13); `clock_timestamp()` đọc một lần sau lock (DEC-21).
- Quyết định: [ADR-0009](../../../docs/adr/0009-payment-service-decisions.md) (DEC-01..11), [ADR-0010](../../../docs/adr/0010-payment-reliability-and-data-decisions.md) (DEC-12..21), [ADR-0008](../../../docs/adr/0008-messaging-dlq-and-late-refund.md) (DLQ, refund trễ). Kiến trúc chi tiết: [PAYMENT_ARCHITECTURE_DESIGN.md](PAYMENT_ARCHITECTURE_DESIGN.md).

## 2. Cấu hình

Đọc tại `src/config.ts`; giá trị sai thì service **từ chối khởi động** (log `startup_failed` / `worker_startup_failed`, không in giá trị). File mẫu: [.env.example](../../../.env.example) (không chứa secret). `.env` thật không bao giờ commit.

| Biến                                    | Bắt buộc | Mặc định        | Ý nghĩa                                                                                                            |
| --------------------------------------- | -------- | --------------- | ------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                          | có       | —               | `postgresql://...` tới `payment_db`.                                                                               |
| `RABBITMQ_URL`                          | có       | —               | `amqp://...` hoặc `amqps://...`.                                                                                   |
| `IDENTITY_URL`                          | có       | —               | Identity nội bộ cho RBAC refund, không chứa user/password/query. Compose: `http://identity-service:8080`.          |
| `PAYMENT_SIMULATE_HMAC_SECRET`          | có       | —               | Secret HMAC cho `/simulate` (DEC-05), ≥ 32 byte ngẫu nhiên, không chứa `local_dev_only`/`change_me`/`placeholder`. |
| `PAYMENT_PROVIDER_MODE`                 | không    | `mock`          | `mock` (poller tự chốt khi tới hạn), `manual` (chỉ chốt qua `/simulate`) hoặc `sepay_sandbox` (PAY-23, ADR-0012).  |
| `PAYMENT_MOCK_DELAY_SECONDS`            | không    | `5`             | Thời gian từ lúc tạo tới hạn chốt mock; phải nhỏ hơn TTL giữ chỗ.                                                  |
| `RESERVATION_HOLD_TTL_SECONDS`          | không    | `120`           | TTL giữ chỗ (khớp Registration); đặt 900 cho SePay sandbox.                                                        |
| `PAYMENT_PROBE_TIMEOUT_MS`              | không    | `3000`          | Timeout kiểm DB/broker của `/readyz`.                                                                              |
| `PAYMENT_IDENTITY_TIMEOUT_MS`           | không    | `3000`          | Timeout gọi Identity; quá hạn → 502.                                                                               |
| `PORT`                                  | không    | `8080`          | Cổng HTTP trong container.                                                                                         |
| `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX` | không    | `100`, `20`     | Giới hạn tần suất request HTTP.                                                                                    |
| `HTTP_LOG`                              | không    | tắt             | `1` bật request log JSON (có `request_id`); Compose bật cho `payment-service`.                                     |
| `SEPAY_MERCHANT_ID`                     | sepay    | —               | MERCHANT ID sandbox (`[A-Za-z0-9_-]`, ≤ 64). Chỉ đọc khi `sepay_sandbox`.                                          |
| `SEPAY_SECRET_KEY`                      | sepay    | —               | SECRET KEY sandbox, bắt buộc tiền tố `spsk_test_` (key `spsk_live_` bị từ chối). Chỉ nằm trong `.env`.             |
| `SEPAY_CHECKOUT_URL`                    | không    | sandbox         | Chỉ nhận `https://pay-sandbox.sepay.vn/v1/checkout/init`.                                                          |
| `SEPAY_API_URL`                         | không    | sandbox         | Chỉ nhận `https://pgapi-sandbox.sepay.vn`.                                                                         |
| `SEPAY_RETURN_URL`                      | sepay    | —               | Trang frontend người mua quay về sau SePay; Compose: `http://localhost:3000/payments/return`.                      |
| `SEPAY_PAYMENT_METHOD`                  | không    | `BANK_TRANSFER` | `BANK_TRANSFER` (QR VietQR) hoặc `NAPAS_BANK_TRANSFER`.                                                            |
| `SEPAY_POLL_INTERVAL_SECONDS`           | không    | `5`             | Khoảng tối thiểu giữa lần hỏi lại (1–60); backlog/network có thể làm lâu hơn.                                      |
| `SEPAY_TIMEOUT_MS`                      | không    | `5000`          | Timeout mỗi lần gọi API SePay.                                                                                     |

Tạo secret HMAC (in ra một lần trên máy bạn, dán vào `.env`, không gửi đi đâu):

```powershell
node scripts/init-local-env.cjs
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## 3. Build, migrate, test

```powershell
npm install
npm run build -w @lamu/payment
npm run db:validate -w @lamu/payment
npm run db:deploy -w @lamu/payment
```

`db:deploy` chạy `prisma migrate deploy` trên `DATABASE_URL` (các migration trong `prisma/migrations`, chỉ tiến, không có migration ngược). Trong Compose, việc này do job `payment-migrate` làm.

Gates (chạy **tuần tự**, cần Docker; test tự tạo PostgreSQL/RabbitMQ riêng, không đụng `.env` hay stack demo):

| Lệnh                                                                 | Nội dung                                                  | Thời gian (máy dev) |
| -------------------------------------------------------------------- | --------------------------------------------------------- | ------------------- |
| `npm run test:payment:checkout`                                      | Toàn bộ spec Payment, broker thật, coverage Payment ≥ 80% | ~7 phút             |
| `npm run test:payment:db`                                            | Spec Payment không cần RabbitMQ, PostgreSQL thật          | ~3 phút             |
| `npm run contracts:check`                                            | OpenAPI + JSON Schema hợp lệ                              | giây                |
| `npm run typecheck`                                                  | TypeScript toàn workspace                                 | ~35 giây            |
| `npm run format:check`                                               | Prettier                                                  | giây                |
| `git diff --check`                                                   | Khoảng trắng                                              | giây                |
| `npm --prefix frontend run build` (với `NEXT_PUBLIC_AUTH_MODE=real`) | Build frontend                                            | ~10 giây            |
| `npm run test:m1`                                                    | Hồi quy toàn repo + coverage global ≥ 80%                 | ~11 phút            |

Bằng chứng một lần (không thuộc gate): `npm run test:payment:compose` (smoke image + Compose, PAY-18) và `npm run demo:payment` (demo nghiệm thu, mục 7). Chạy lẻ: `npm run test:payment:messaging`, `npm run test:payment:integration`.

Spec mới `tests/payment-*.spec.*` phải được thêm vào runner; `tests/payment-test-discovery.spec.ts` fail nếu quên (PAY-19).

## 4. Chạy service

**Compose (khuyến nghị).** Profile `payment` gồm `payment-migrate` → `payment-service` (healthcheck `/readyz`) → `payment-worker` (`stop_grace_period: 40s`). Cần `.env` (mục 2). `payment-db` và `rabbitmq` không có profile nên luôn được dựng cùng.

```powershell
docker compose --profile payment up --build -d --wait payment-service payment-worker
docker compose --profile payment ps
docker compose --profile payment logs -f payment-worker
```

Refund cần Identity: thêm profile `m1` (`docker compose --profile m1 --profile payment up -d --wait`). Không có Identity thì refund trả 502, đúng thiết kế.

**SePay sandbox (PAY-23 đã duyệt).** Chủ dự án tự ghi merchant/key test trong .env; không in file hoặc gửi key qua chat. Đặt PAYMENT_PROVIDER_MODE=sepay_sandbox, RESERVATION_HOLD_TTL_SECONDS=900 cho cả Registration và Payment, SEPAY_RETURN_URL=http://localhost:3000/payments/return. Dựng cả profile m1/event/payment để có producer, consumer và Identity. Frontend cần NEXT_PUBLIC_AUTH_MODE=real, NEXT_PUBLIC_PAYMENT_PROVIDER=sepay, trỏ proxy về Gateway. Không IPN/tunnel. Xác nhận tiền chỉ từ API provider; link quay về không chốt trạng thái. Không dùng QR thử với app ngân hàng production.

**Queue cũ:** Event đã bỏ x-message-ttl riêng của payment.event-cancelled để khớp declaration của Payment. Broker cũ còn queue có TTL sẽ báo precondition_failed. Không tự xóa queue chứa dữ liệu: dừng producer/consumer, kiểm backlog, thống nhất drain/replay và kế hoạch recreate trước. Chỉ queue rỗng của project spike riêng đã được recreate trong lần thử; không coi thao tác đó là migration an toàn cho production.

**Local (không Docker cho app).** Cần PostgreSQL và RabbitMQ có sẵn, các biến ở mục 2 trong môi trường shell:

```powershell
npm run build -w @lamu/payment
npm run start -w @lamu/payment
npm run worker -w @lamu/payment
```

Không bao giờ chạy hai worker cùng lúc trên một `payment_db` (DEC-14: một relay).

## 5. Hợp đồng API và event

- HTTP: [payment.openapi.json](../../../shared/contracts/http/payment.openapi.json). Lỗi theo `ErrorResponse {error:{code,message,request_id}}`. Bảng tổng: [catalog.md](../../../docs/api/catalog.md).

| Route                                                   | Dùng cho                              | Ghi chú                                                                                                                                                                                                               |
| ------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                          | Liveness                              | Không kiểm phụ thuộc.                                                                                                                                                                                                 |
| `GET /readyz`                                           | Readiness                             | 503 `SERVICE_UNAVAILABLE` khi DB hoặc broker lỗi.                                                                                                                                                                     |
| `GET /internal/payments/{paymentId}`                    | Tra cứu, đối soát                     | Có `refunded_amount` (chỉ tính refund `SUCCEEDED`).                                                                                                                                                                   |
| `GET /internal/payments/by-reservation/{reservationId}` | Registration/ops tra theo reservation | 404 nếu chưa có.                                                                                                                                                                                                      |
| `POST /internal/payments/cancel`                        | Người mua hủy checkout SePay đã mở    | Gateway `POST /api/payments/cancel`, JWT + owner; 200 CANCELLED hoặc 202 PROCESSING (chưa chắc đã hủy), 400/401/404/409/502. Tiếp tục đọc reservation để biết nhả chỗ.                                                |
| `POST /internal/payments/checkout`                      | Người mua mở SePay (PAY-23)           | Chỉ có ở `sepay_sandbox`; Gateway `POST /api/payments/checkout`. Header `X-User-Id`; body `{reservation_id}`; trả form đã ký; 401/400/404/409.                                                                        |
| `POST /internal/payments/{paymentId}/simulate`          | Demo/QA chốt kết quả                  | Header `X-Lamu-Timestamp` + `X-Lamu-Signature: sha256=<hex>` = HMAC-SHA256 của `<timestamp>.<paymentId>.<outcome>`, cửa sổ ±300 s; body `{"outcome":"SUCCESS" \| "FAILURE"}`; 401/400/404/409; không đăng ký ở SePay. |
| `POST /internal/payments/{paymentId}/refund`            | Ops hoàn tiền                         | Header `X-User-Id`; body `{amount?, reason?}`; thứ tự 401 → 400 → 404 → Identity `payment.refund` scope EVENT → 403/502 → 409. Không Idempotency-Key (DEC-15).                                                        |
| `POST /internal/payments/refunds/{refundId}/confirm`    | Ops xác nhận refund thủ công (PAY-23) | Refund SePay ở `PENDING_MANUAL`: ops chuyển trả ngoài hệ thống rồi gọi với body `{bank_reference}` → `SUCCEEDED` + `RefundCompleted` cùng TX. Cùng quyền `payment.refund`; 401/400/404/403/502/409.                   |

- Event: [payment.catalog.v1.json](../../../shared/contracts/events/payment.catalog.v1.json), schema cùng thư mục, quy ước ở [messaging.md](../../../docs/api/messaging.md).

| Hướng | Event                | Exchange            | Routing key              | Queue Payment                                                 |
| ----- | -------------------- | ------------------- | ------------------------ | ------------------------------------------------------------- |
| Vào   | `ReservationCreated` | `luma.registration` | `reservation.created.v1` | `payment.checkout` (DLQ `payment.checkout.dlq`)               |
| Vào   | `EventCancelled`     | `luma.event`        | `event.cancelled.v1`     | `payment.event-cancelled` (DLQ `payment.event-cancelled.dlq`) |
| Ra    | `PaymentSucceeded`   | `luma.payment`      | `payment.succeeded.v1`   | — (Registration `registration.saga`)                          |
| Ra    | `PaymentFailed`      | `luma.payment`      | `payment.failed.v1`      | — (Registration `registration.saga`)                          |
| Ra    | `RefundCompleted`    | `luma.payment`      | `refund.completed.v1`    | — (chưa có consumer trong MUST, `mandatory=false`)            |

DLX: `luma.dead`. `PaymentSucceeded`/`PaymentFailed` gửi `mandatory=true`: khi chưa có queue nào bind (Registration chưa chạy) relay log `unroutable` và giữ row chưa publish, gửi lại cùng `event_id` khi có queue.

## 6. Vận hành

**Gọi route nội bộ.** Không có port trên host; chạy trong container:

```powershell
docker compose --profile payment exec -T payment-service node -e "fetch('http://localhost:8080/readyz').then(async r=>console.log(r.status, await r.text()))"
```

**Probe.** `/healthz` 200 = process sống. `/readyz` 503 = DB hoặc broker không trả lời trong `PAYMENT_PROBE_TIMEOUT_MS`; Compose đánh dấu `payment-service` unhealthy. Worker không có HTTP: theo dõi log và trạng thái container.

**Log.** Mỗi dòng là một JSON: `time`, `level`, `service` (`payment-service`/`payment-worker`), `event`. Sự kiện worker: `worker_ready`, `worker_startup_failed`, `worker_transport_failed`, `worker_shutdown_failed`, `consumer_failure` (`kind`: `transport`/`cancelled`/`rejected`; khi `rejected` có `message_id`, `correlation_id`), `outbox_relay_failure` (vd. `unroutable`, `publish-failed`, `mark-failed`), `mock_settlement_failure`. HTTP: `startup_failed` và request log (`request_id`, `method`, `status`, `duration_ms`). Log không chứa URL, secret, nội dung message.

**Message vào DLQ.** Dấu hiệu: log `consumer_failure` `rejected` với `message_id`. Xem số message ở RabbitMQ Management (`127.0.0.1:${RABBITMQ_MANAGEMENT_PORT}`, mặc định 15672) cho `payment.checkout.dlq`, `payment.event-cancelled.dlq`. Quy trình:

1. Tìm nguyên nhân (DB tắt, payload mâu thuẫn, schema sai…). **Sửa nguyên nhân trước.** Payload mâu thuẫn bất biến (cùng reservation, dữ liệu khác) là cách ly có chủ đích: không replay, báo bên phát.
2. Replay từng message, cùng `message_id` (consumer tự chống trùng):

```powershell
docker compose --profile payment exec -T payment-worker node services/payment-service/dist/messaging/dlq-replay.main.js --queue payment.checkout --count 1
npm run dlq:replay -w @lamu/payment -- --queue payment.checkout --count 1
```

Dòng đầu chạy trong container; dòng hai chạy từ máy có `RABBITMQ_URL` (sau `npm run build -w @lamu/payment`). Báo cáo JSON: `stopped` = `DONE` / `EMPTY` (thành công), `UNREPLAYABLE` (không phải event của queue), `UNROUTABLE`, `NOT_CONFIRMED` (để nguyên message trong DLQ, exit 1). Tối đa 100 message mỗi lần. 3. Kiểm lại bằng route tra cứu.

**Dừng worker.** `docker compose --profile payment stop payment-worker` gửi SIGTERM: worker ngừng nhận, chờ message đang xử lý (kể cả đang chờ retry, tối đa ~31 s) và confirm đang bay, rồi exit 0. Message chưa ACK quay lại queue, không mất (smoke PAY-18).

**Người mua hủy giữ chỗ trong mode SePay.** Tại trang sự kiện chọn Hủy giữ chỗ → Xác nhận hủy; trang return dùng cùng Gateway POST /api/payments/cancel, yêu cầu JWT và owner. Trước checkout, backend khóa event rồi payment, kiểm lại cả invoice lẫn checkout_started_at và capture: chưa từng mở checkout thì failure/closure/outbox cùng transaction, không gọi SePay. Nếu checkout đã thắng cuộc đua, đọc lại và dùng provider detail→cancel→reread ngoài lock. 200 CANCELLED chỉ xác nhận closure an toàn, vẫn đợi GET reservation cho RELEASED; không tự nhả quota từ command response. 202 PROCESSING là unknown, không durable job; không fallback DELETE. 409 PAYMENT_NOT_PENDING: đọc lại reservation/vé, không tự refund. Provider/mismatch →502; timeout không phải đã hủy. Deadline provider2s, Gateway8s, frontend proxy8s/browser10s.

Quay lại/reload cùng tab khôi phục con trỏ ID gắn với generation phiên, slug và event; server xác nhận owner, trạng thái, tiền và loại vé trước khi hiển thị. Không tạo hold mới khi restore chưa chắc chắn. Mock/manual giữ DELETE Registration. Riêng lệnh hủy SePay retry404 có giới hạn ba lần, tổng thời gian chờ retry 900 ms chưa tính thời gian request; có thể cần bấm thử lại nếu event đến chậm. PAY-22 và toàn PAY-20 vẫn chưa đóng. [Báo cáo, bằng chứng và cải thiện](PAYMENT_SEPAY_CANCELLATION_EVALUATION.md).

**Chuẩn bị checkout và thử lại.** Luồng chuẩn bị checkout chỉ tự thử lại khi nhận HTTP 404, với tối đa 6 lần gửi. Các khoảng chờ lần lượt là 500, 1000, 2000, 3000 và 4000 ms, tổng cộng 10,5 giây. Ngân sách 12 giây bao gồm các lệnh POST và khoảng chờ, nên mạng chậm có thể khiến luồng dừng trước lần gửi thứ 6. Khi hết lượt hoặc hết thời gian, người dùng có thể thử lại với cùng giữ chỗ; không tạo giữ chỗ mới hoặc chuyển sang DELETE.

Nút Thử lại sau khi hết lượt hoặc hết ngân sách và đường khôi phục chuyển trang đều đọc GET mới của cùng giữ chỗ trước khi cho phép chuẩn bị checkout tiếp. GET này dùng timeout 10 giây hiện có của API client và nằm ngoài ngân sách 12 giây của helper. Lỗi mạng hoặc form không hợp lệ chỉ hiển thị BookingError; nút thanh toán thông thường có thể bắt đầu lượt chuẩn bị mới mà không qua bước GET dành riêng cho nút Thử lại. Với HTTP 409, luồng đọc lại giữ chỗ bằng GET trong cùng khóa thao tác. Mỗi POST vẫn được backend kiểm tra trạng thái `PENDING` và xử lý invoice theo cơ chế idempotent. Cơ chế làm mới phiên đăng nhập của API client được giữ nguyên và xử lý riêng; giới hạn readiness không có nghĩa là mọi HTTP 401 chỉ dẫn đến một request.

Sau khi gửi form, luồng giữ khóa chặn thao tác đồng thời và hiển thị “Đang mở SePay”. Sau 5 giây, nếu trang vẫn mở, người dùng có thể chọn khôi phục bằng GET mới trước khi thử lại; khi quay về từ BFCache, sự kiện `pageshow` cũng kích hoạt GET để khôi phục. Khi GET xác nhận trạng thái cuối (`CONFIRMED` hoặc `RELEASED`), checkout bị vô hiệu hóa trước khi chờ tải vé. Đồng hồ hết hạn phía client chỉ dừng checkout, không tự chuyển giữ chỗ sang `RELEASED` hoặc xóa con trỏ phục hồi. Luồng hủy vẫn giữ cơ chế thử lại 3 lần, với tổng khoảng chờ 900 ms.

Có thể bấm mở SePay khi giữ chỗ ở trạng thái `HELD` và `payment_status` là `PENDING` hoặc `null`. Theo dõi thông báo chuẩn bị; khi hết lượt, dùng nút thử lại cho cùng giữ chỗ. Với HTTP 409, giao diện đọc lại trạng thái giữ chỗ trước khi cho người dùng tiếp tục. HTTP 502, HTTP 429 và lỗi mạng không kích hoạt cơ chế tự thử lại readiness. Không suy ra `CAPTURED` từ form đã ký hoặc đường dẫn quay về. Để chạy kịch bản trình duyệt điều khiển riêng, dùng frontend ở chế độ `real` + `sepay` tại `127.0.0.1:3001`, rồi chạy từ thư mục gốc repo: `node frontend/tests/checkout-readiness.browser.cjs --label GREEN`. Các phản hồi API và thao tác gửi form trong fixture này đều được điều khiển; đây không phải giao dịch với nhà cung cấp. [Đánh giá readiness](PAYMENT_CHECKOUT_READINESS_EVALUATION.md).

## 7. Demo nghiệm thu

Một lệnh, project Compose riêng `lamu-pay21-demo-<timestamp>`, secret tổng hợp chỉ trong RAM, không đọc `.env`, không đụng stack demo, cuối cùng chỉ xóa container/network/volume của chính nó:

```powershell
npm run demo:payment
```

Kịch bản (mock delay 20 s, TTL 120 s):

| Bước | Hành động                                      | Kỳ vọng                                                                                                                                      |
| ---- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| A    | Publish `ReservationCreated` hợp lệ            | Payment `PENDING`, sau ~20 s mock chốt `SUCCEEDED`; relay phát `PaymentSucceeded` (queue quan sát tạm `pay21.demo.observer` nhận được).      |
| B    | Reservation thứ hai, gọi `/simulate` `FAILURE` | Chữ ký sai → 401 và vẫn `PENDING`; chữ ký đúng → 200 `FAILED` + `PaymentFailed`; gọi lại → 409.                                              |
| C    | Refund payment A khi không có Identity         | 502 `UPSTREAM_UNAVAILABLE`, `refunded_amount` vẫn `0.00` (không mutation).                                                                   |
| D    | Publish `EventCancelled` cho sự kiện của A     | Refund 100%: `refunded_amount` = `amount`, `RefundCompleted` được phát.                                                                      |
| E    | Tắt `payment-db`, publish reservation thứ ba   | `/readyz` 503; sau 4 lần thử (~31 s) message vào `payment.checkout.dlq`, log `consumer_failure` `rejected` có `message_id`/`correlation_id`. |
| F    | Bật lại DB, replay DLQ                         | Báo cáo `DONE` với đúng `message_id`; payment xuất hiện; DLQ rỗng.                                                                           |
| G    | Kiểm log                                       | Mọi dòng là JSON; 0 secret trong log.                                                                                                        |

Kết quả in ra là một JSON `result: "PASS"` (hoặc `FAIL` kèm bước lỗi). Bằng chứng lần chạy: [Evidence PAY-21](PAYMENT_TEST_PLAN.md#evidence-pay-21--2026-12-11). Nếu FAIL: JSON có `step` (bước lỗi) và `step_error` (dòng lỗi Docker, secret đã che). Kiểm Docker Desktop, chạy lại một lần; vẫn FAIL thì báo kèm JSON đó.

SePay sandbox browser E2E ngày 12/12/2026: checkout → QR → nút giả lập của provider → polling → vé; API cancel đơn thứ hai → giải phóng chỗ. [Báo cáo và giới hạn](PAYMENT_SEPAY_SANDBOX_EVALUATION.md). Các nhánh còn lại của PAY-20 chưa nghiệm thu đầy đủ.

## 8. Bù trừ và đối soát

Tự động (không cần người):

- **Mock: thanh toán trễ** (quyết định sau `expires_at`, so sánh `>` nghiêm ngặt, DEC-21): payment thành `SUCCEEDED` kèm refund 100% `LATE_SUCCESS` trong cùng transaction; không phát `PaymentSucceeded` (PAY-14).
- **Mock: hủy sự kiện**: payment `PENDING` → `FAILED` `EVENT_CANCELLED` (không phát `PaymentFailed`); payment đã thu → refund phần còn lại + `RefundCompleted` (PAY-15). Reservation tới sau khi hủy → `FAILED` ngay.

SePay: tiền đến muộn hoặc sau EventCancelled được ghi provider_captures và PENDING_MANUAL trong cùng transaction; không phát PaymentSucceeded. Local FAILED không đảo trạng thái. Chỉ phát RefundCompleted sau khi ops xác nhận đã hoàn. Tổng SUCCEEDED + PENDING_MANUAL không vượt amount.

Thủ công (ops, TC-PAY-30, TC-PAY-37, DEC-20). Áp dụng khi Registration đã giải phóng/hết hạn reservation nhưng Payment đã thu tiền (ví dụ `PaymentSucceeded` tới muộn sau khi broker hồi phục). Không có hoàn tiền tự động theo `ReservationReleased` (PAY-22 là STRETCH).

1. Tra `GET /internal/payments/by-reservation/{reservationId}` (hoặc `GET /internal/payments/{paymentId}`): ghi lại `status`, `amount`, `refunded_amount`.
2. Xác nhận với Registration rằng không có vé hợp lệ cho reservation đó.
3. Gọi `POST /internal/payments/{paymentId}/refund` với `X-User-Id` của người có quyền `payment.refund` trên sự kiện, body `{}` (hoàn phần còn lại, reason `OPS_REFUND`) hoặc `{"amount":"..."}`.
4. **Với SePay:** refund trả PENDING_MANUAL, chưa chuyển trả tiền; ops tra cả refund đang chờ (lookup refunded_amount chỉ cộng SUCCEEDED), thực hiện hoàn ngoài hệ thống rồi xác nhận qua route confirm ở bảng mục 5. Xác nhận lưu bank_reference, chưa lưu audit actor/time bền vững. **Mất response hoặc timeout: không gọi lại ngay.** Không có Idempotency-Key (DEC-15), gọi lại là một refund mới. Mock: tra lại `refunded_amount` và kết quả yêu cầu cũ trước. SePay: phải đối chiếu cả bản ghi SUCCEEDED/PENDING_MANUAL và kết quả yêu cầu cũ; riêng `refunded_amount` chưa đủ không cho phép gửi lại. Khi chưa rõ kết quả thì dừng retry và đối soát, không tạo yêu cầu hoàn mới. Tổng refund không bao giờ vượt `amount` (409 khi vượt).
5. 403: người gọi không có quyền. 502: Identity lỗi/timeout, không có gì bị ghi, thử lại sau. 409: payment chưa `SUCCEEDED` hoặc đã hoàn đủ.

Đối soát định kỳ: so `payments`/`refunds` với outbox đã publish; row outbox chưa publish lâu (log `unroutable`/`publish-failed` lặp lại) là dấu hiệu broker hoặc consumer phía nhận có vấn đề.

## 9. Triển khai và rollback

Thứ tự triển khai phiên bản mới:

1. Gates (mục 3) PASS trên commit cần triển khai; `npm run test:payment:compose` PASS.
2. Build image: `docker compose --profile payment build payment-migrate payment-service payment-worker`.
3. Migrate: `docker compose --profile payment run --rm payment-migrate`.
4. Dừng worker cũ **trước** (`docker compose --profile payment stop payment-worker`, grace 40 s), rồi mới chạy bản mới: `docker compose --profile payment up -d --wait payment-service payment-worker`. Không để hai worker cùng chạy (DEC-14).
5. Kiểm: `/readyz` 200, log `worker_ready`, không có `consumer_failure` mới.

Rollback:

- **Code/image**: checkout tag/commit phát hành trước, build lại image và lặp bước 4–5. An toàn khi schema hiện tại tương thích với code cũ (các migration tiến hiện có; kiểm tương thích cả mode provider trước rollback).
- **Schema**: migration chỉ tiến, không có lệnh lùi. Không xóa migration đã áp dụng. Cần lùi schema thì khôi phục `payment_db` từ bản sao lưu trước khi migrate và chấp nhận mất dữ liệu sau thời điểm đó; message chưa xử lý vẫn nằm trong queue/DLQ và được xử lý lại nhờ chống trùng.
- **Không** dùng `docker compose down -v` trên stack thật: xóa volume `payment_db`.

## 10. Giới hạn còn mở

SePay sandbox đã kiểm luồng QR thành công và cancel qua API; không có tiền production, danh tính người gửi hoặc hoàn tiền ngân hàng E2E. Nút hủy hosted chỉ quay về, còn provider có thể vẫn PENDING. Polling chưa backoff/jitter/metric đầy đủ, timeout đã ngắt body chậm trong probe cục bộ (100 ms → khoảng 107 ms), chưa có regression test tự động cho nhánh body chậm; audit xác nhận hoàn còn thiếu. PAY-20 vẫn PARTIAL (không nhận toàn bộ free/expiry/event cancel/outage/no-oversell là PASS).

- **PAY-20 (PARTIAL):** QR paid success và API cancel đã chạy với Registration/Event/Identity thật; chưa nghiệm thu đủ các điều kiện TC-24..28/30/37 (free/expiry/event cancel/outage/no-oversell/full compensation).
- **Khoảng trống test:** TC-37 chỉ có phần Payment (phần Registration/ops chờ PAY-20). TC-39 chưa kill thật giữa confirm và mark. TC-46: rollout không chồng relay là quy tắc vận hành (DEC-14), không có cơ chế khóa.
- **DEC-15:** không Idempotency-Key cho refund; phải đối soát trước khi gọi lại.
- **Relay:** polling 500 ms, không backoff, chưa có metric tuổi outbox; log `unroutable` lặp lại khi Registration chưa chạy.
- **Refund trong Compose** cần Identity (profile `m1`); demo chỉ chứng minh nhánh 502.
- **SePay sandbox:** ADR-0012 ACCEPTED phạm vi đã duyệt, evidence QR và API thật có ở báo cáo; production không được mở. PAY-22/24/25 ngoài lát cắt đã duyệt vẫn STRETCH, chưa làm.
- **Bảo mật:** `npm audit` còn finding HIGH bắc cầu từ Prisma; một flake hiếm ở `payment-create-db.spec.ts` (P2010) chưa tái hiện.
- **Review nhóm:** tài liệu cần thành viên khác chạy lại theo runbook và xác nhận (checklist mục 11).

## 11. Checklist bàn giao

- [ ] Clone repo, `npm install`, Docker Desktop chạy.
- [ ] Đọc mục 1–2; tạo `.env` theo mục 2 (không commit).
- [ ] Chạy 8 gate ở mục 3, tất cả PASS; coverage Payment ≥ 80%.
- [ ] `npm run test:payment:compose` PASS.
- [ ] `npm run demo:payment` PASS; đối chiếu với [Evidence PAY-21](PAYMENT_TEST_PLAN.md#evidence-pay-21--2026-12-11).
- [ ] Dựng bằng Compose (mục 4), gọi `/readyz` trong container (mục 6) được 200.
- [ ] Thử dừng/chạy lại worker (mục 6) và quy trình replay DLQ trên project thử, không trên dữ liệu thật.
- [ ] Đọc mục 8 (bù trừ thủ công) và mục 10 (giới hạn); ký nhận người review: **\_\_\_\_** ngày **\_\_\_\_**.
- [ ] Ma trận bằng chứng: [PAYMENT_TRACEABILITY_MATRIX.md](PAYMENT_TRACEABILITY_MATRIX.md), [Evidence PAY-19](PAYMENT_TEST_PLAN.md#evidence-pay-19--2026-12-11).

**Kiểm thử trình duyệt cho phản hồi vé đến muộn.** Bộ kiểm thử local này dùng phản hồi API điều khiển, không gọi SePay hoặc service thật. Mở frontend trên 127.0.0.1:3001 với NEXT_PUBLIC_AUTH_MODE=mock và NEXT_PUBLIC_PAYMENT_PROVIDER=none, rồi chạy từ repo: `node frontend/tests/booking-race.browser.cjs --label GREEN`. Cần Microsoft Edge đã cài; không cần key. Script tự đóng browser và ghi kết quả vào Temp/lamu-unified-cancel/synthetic-booking-race. Không nằm trong lệnh frontend unit test hoặc 8 gate backend; phải chạy riêng khi sửa điều phối booking. Lượt RED đã bắt được phản hồi vé cũ ghi đè vé miễn phí mới; bản sửa đồng bộ activeReservation/phaseRef đã GREEN.
