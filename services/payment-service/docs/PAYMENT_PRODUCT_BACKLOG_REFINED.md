# Product Backlog Đã Tinh Chỉnh — Payment Service (`PAY-01` – `PAY-29`)

Danh sách hạng mục sau khi hợp nhất `Lamu_Payment_Product_Backlog` với kiểm toán mã nguồn (`DEC-01..DEC-11`). Các hạng mục **MUST** bắt buộc hoàn thành trước nghiệm thu; **STRETCH** chỉ thực hiện khi được yêu cầu thêm.

## 1. Bảng Backlog chính thức

| ID | Epic | Tiêu đề | Phạm vi | Stage | SP | Phụ thuộc |
|---|---|---|---|---|---|---|
| `PAY-01` | Nền tảng & Hợp đồng | Đóng băng đặc tả HTTP OpenAPI, 5 Event Schema & ADR | MUST | Stage 0 | 3 | `PAY-26` |
| `PAY-02` | Nền tảng & Hợp đồng | Khởi tạo package `@lamu/payment`, NestJS app, Config & Probes (`/healthz`, `/readyz`) | MUST | Stage 1 | 3 | `PAY-01` |
| `PAY-03` | CSDL & Outbox | Thiết kế `schema.prisma`, migration SQL (`payments`, `refunds`, `cancelled_events`, `processed_messages`, `outbox_events`) | MUST | Stage 1 | 5 | `PAY-02` |
| `PAY-04` | Domain Logic | Pure TypeScript Payment & Money/State-machine domain logic (không ORM) + unit tests | MUST | Stage 1 | 5 | `PAY-03` |
| `PAY-05` | Tiêu Event & Checkout | Worker/Consumer `payment.checkout` xử lý `ReservationCreated` idempotent + kiểm `cancelled_events` | MUST | Stage 2 | 5 | `PAY-03`, `PAY-04` |
| `PAY-06` | Thanh toán Mock | Worker quét `PENDING` quá `settlement_due_at` (`FOR UPDATE SKIP LOCKED`) ở mode `mock` | MUST | Stage 2 | 5 | `PAY-05` |
| `PAY-07` | Chống hết hạn giữ chỗ | Nhánh `now > expires_at` khi settle: ghi `SUCCEEDED` + auto refund 100% + `RefundCompleted` | MUST | Stage 2 | 5 | `PAY-06` |
| `PAY-08` | API Mô phỏng | `POST /internal/payments/{id}/simulate` + xác thực HMAC (`DEC-05`) | MUST | Stage 3 | 5 | `PAY-04`, `PAY-05` |
| `PAY-09` | API Truy vấn | `GET /internal/payments/{id}` và `GET /internal/payments/by-reservation/{reservationId}` | MUST | Stage 3 | 3 | `PAY-03` |
| `PAY-10` | Hoàn tiền Thủ công | `POST /internal/payments/{id}/refund` (`remaining`, `amount` rỗng = hết phần còn lại) | MUST | Stage 4 | 5 | `PAY-04`, `PAY-09` |
| `PAY-11` | Bảo mật & RBAC | Identity HTTP client `POST /internal/authorization/check` (`payment.refund` scope `EVENT`, timeout 3s) | MUST | Stage 4 | 3 | `PAY-10` |
| `PAY-12` | Hủy Sự kiện | Consumer `payment.event-cancelled` xử lý `EventCancelled` (lưu `cancelled_events`, refund 100%, `PENDING->FAILED`) | MUST | Stage 4 | 5 | `PAY-03`, `PAY-04` |
| `PAY-13` | Outbox & RabbitMQ | RabbitMQ topology assert (`luma.payment`, `luma.dead`, queues, DLQs) & Outbox publisher confirm (`mandatory: false` cho `RefundCompleted`) | MUST | Stage 2 | 5 | `PAY-03` |
| `PAY-14` | Phục hồi lỗi Broker | Wrapper retry in-process `1s -> 5s -> 25s` và `basic.nack(requeue = false)` sang DLQ | MUST | Stage 2 | 3 | `PAY-13` |
| `PAY-15` | Hạ tầng & Docker | Dockerfile multi-stage + tích hợp `payment-service` & `payment-worker` vào `docker-compose.yml` | MUST | Stage 5 | 5 | `PAY-02..14` |
| `PAY-16` | Kiểm thử & Tích hợp | Testcontainers / Postgres + RabbitMQ integration tests & E2E smoke test | MUST | Stage 6 | 8 | `PAY-15` |
| `PAY-17` | Quan sát & Logging | Structured JSON logging chuẩn `correlation_id`, `request_id`, không lộ secret | MUST | Stage 1 | 2 | `PAY-02` |
| `PAY-18` | Dữ liệu Seed | Script/seed hoặc helper dữ liệu demo an toàn cho kiểm thử | SHOULD | Stage 5 | 2 | `PAY-03` |
| `PAY-19` | Bảo vệ lỗi Mạng | Circuit / error mapping `502 UPSTREAM_UNAVAILABLE` khi Identity lỗi khi refund | MUST | Stage 4 | 2 | `PAY-11` |
| `PAY-20` | Bảo mật Input | Global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`) & `UUID` param guard | MUST | Stage 1 | 2 | `PAY-02` |
| `PAY-21` | STRETCH API | `POST /internal/payments` tạo giao dịch thủ công qua REST | STRETCH | — | 3 | — |
| `PAY-22` | STRETCH Saga | Queue tự động `payment.refund` bind `reservation.released.v1` | STRETCH | — | 5 | `ADR-0008` |
| `PAY-23` | STRETCH Đối soát | Bảng/báo cáo đối soát định kỳ giao dịch với Gateway thanh toán ngoài | STRETCH | — | 5 | — |
| `PAY-24` | STRETCH Gateway | Cổng thanh toán thật (VNPay / Momo / Stripe webhook adapter) | STRETCH | — | 8 | — |
| `PAY-25` | STRETCH Ops UI | Màn hình nội bộ quản lý hoàn tiền thủ công trên Frontend | STRETCH | — | 5 | — |
| `PAY-26` | Đồng bộ Repo (Bổ sung) | Đồng bộ `feature/payment` với `origin/main` (`d538e33`), giải quyết ADR & đóng băng contracts (`DEC-11`) | MUST | Stage 0 | 3 | — |
| `PAY-27` | Hợp đồng & Tài liệu (Bổ sung) | Sinh/xác thực `payment.openapi.json`, 5 JSON Schema v1 (`draft-07`) & cập nhật `scripts/check-contracts.cjs` | MUST | Stage 0 | 3 | `PAY-26` |
| `PAY-28` | Domain Race Guards (Bổ sung) | Xử lý race `ReservationCreated` tới sau `EventCancelled` (`cancelled_events`, `DEC-03`) & khóa row payment khi refund | MUST | Stage 4 | 3 | `PAY-10`, `PAY-12` |
| `PAY-29` | Verification Gates (Bổ sung) | Chạy full workspace gates (`contracts:check`, `typecheck`, `test`, `format:check`, `docker compose` smoke) | MUST | Stage 6 | 3 | `PAY-16` |
