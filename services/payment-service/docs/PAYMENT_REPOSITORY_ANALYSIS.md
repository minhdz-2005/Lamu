# Báo Cáo Phân Tích Hiện Trạng Repository & Tác Động Đến Payment Service

- **Phạm vi:** Repository Lamu sau khi đồng bộ nhánh `feature/payment` với `origin/main` (`d538e3361ceff1f71af49a22b1e907383ba02f5b`).
- **Tài liệu gốc:** [architecture.md](../../../docs/architecture.md), [business-rules.md](../../../docs/business-rules.md), [catalog.md](../../../docs/api/catalog.md), [messaging.md](../../../docs/api/messaging.md).

## 1. Bức tranh toàn hệ thống hiện tại

| Thành phần | Trạng thái trên `main` (`d538e33`) | Ghi chú tích hợp cho Payment Service |
|---|---|---|
| `@lamu/gateway` (`gateway/`) | Đã triển khai NestJS + JWT HS256 + proxy Identity | Không mở route public tới `/internal/payments/*`; Payment chỉ chạy mạng `backend`. |
| `@lamu/identity` (`services/identity-service/`) | Đã triển khai hoàn chỉnh M1–M3, media, recovery, RBAC, Outbox worker | Cung cấp `POST /internal/authorization/check`; `payment.refund` thuộc ma trận `EVENT` (`OWNER`, `ADMIN`). |
| `@lamu/runtime` (`shared/libraries/runtime/`) | NestJS CommonJS utilities (`validateConfig`, `ErrorFilter`, `setupHttp`) | Bổ sung `contracts.ts` & `identity-headers.ts` chuẩn hóa header/UUID/error envelope. |
| `event-service` | Phát triển ở nhánh riêng (`feat/event-service`), chưa merge `main` | Payment nhận `EventCancelled` qua `luma.event` (`event.cancelled.v1`). |
| `registration-service` | Mới có tài liệu & DDL tham chiếu (`service/registration`), chưa hoàn thiện trên `main` | Payment tương tác bất đồng bộ hoàn toàn via `ReservationCreated` và `PaymentSucceeded`/`PaymentFailed`. |
| `payment-service` | Chưa có source code trước Stage 1 (`README.md` + docs) | Cần dựng trọn `@lamu/payment` (NestJS + Prisma 7 + PostgreSQL `payment-db` + RabbitMQ). |
| `frontend/` | Next.js 16 App Router (Live Identity + Mock Business API) | Không gọi endpoint Payment trực tiếp; polling `GET /reservations/{id}`. |

## 2. Phát hiện xung đột & sai lệch đã xử lý (`PAY-26`, `DEC-01..DEC-11`)

1. **Va chạm số hiệu ADR:** Nhánh cũ `feature/payment` có `0002/0003`, trong khi `origin/main` đã có `0002..0006` của Identity -> **Đã đánh số lại** thành [ADR-0007](../../../docs/adr/0007-backend-tech-stack-nestjs-prisma.md), [ADR-0008](../../../docs/adr/0008-messaging-dlq-and-late-refund.md), [ADR-0009](../../../docs/adr/0009-payment-service-decisions.md).
2. **Scope `payment.refund` trong Identity (`d538e33`):** `AuthorizationService` chỉ khai báo `payment.refund` trong `matrix.EVENT` (không có trong `matrix.ORG`), vì vậy Payment bắt buộc gửi `resource_type: "EVENT"`, `resource_id: payment.event_id`, `organization_id: payment.organization_id` (`DEC-09`).
3. **JSON Schema version (`ajv` v8):** Identity dùng `draft-07` với `pattern: "Z$"` cho RFC3339 UTC. Toàn bộ 5 event schema của Payment được chuẩn hóa theo `draft-07` và kiểm định tự động qua `npm run contracts:check`.
4. **Module format `@lamu/runtime`:** Monorepo `d538e33` cấu hình CommonJS + `Node16` + Jest `ts-jest`. Module `@lamu/runtime` phải giữ CommonJS & `tsconfig.base.json`.

## 3. Ranh giới kiến trúc bất biến

- **Database-per-Service ([ADR-0001](../../../docs/adr/0001-database-per-service.md)):** Chỉ đọc/ghi `payment_db` (Postgres port nội bộ `5432`, host map tại `docker-compose.yml`). Mọi `event_id`, `reservation_id`, `organization_id`, `user_id` chỉ là UUID tham chiếu.
- **Không lộ cổng/dữ liệu nội bộ:** Gateway không proxy `/internal/payments/*`; Payment chỉ lắng nghe nội bộ Docker network `backend`.
- **Khóa ngắn, không giữ lock qua I/O:** Tuyệt đối không gọi Identity HTTP hoặc RabbitMQ publish trong DB transaction hay lúc giữ row lock (`FOR UPDATE SKIP LOCKED`).
