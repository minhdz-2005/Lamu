# Kế Hoạch Triển Khai — Payment Service (Stage 0 → Stage 6)

## Tổng quan các giai đoạn

| Giai đoạn | Hạng mục Backlog | Mục tiêu chính | Điều kiện qua cổng (Gate) |
|---|---|---|---|
| **Stage 0** *(Hiện tại)* | `PAY-26`, `PAY-27`, `PAY-01` | Đồng bộ `feature/payment` với `origin/main` (`d538e33`), đánh số ADR `0007..0009`, đóng băng OpenAPI & 5 Event Schema, ghi bộ tài liệu thiết kế | `npm run contracts:check`, `npm run typecheck`, `npm test`, frontend typecheck/test PASS |
| **Stage 1** | `PAY-02`, `PAY-03`, `PAY-04`, `PAY-17`, `PAY-20` | Dựng `@lamu/payment`, `schema.prisma`, migration đầu, domain logic thuần & unit tests | Unit tests domain đạt coverage cao, build workspace & Prisma client generate sạch |
| **Stage 2** | `PAY-05`, `PAY-06`, `PAY-07`, `PAY-13`, `PAY-14` | Topology RabbitMQ (`luma.payment`, `luma.dead`, queues), Consumer `ReservationCreated`, Mock Settler (`FOR UPDATE SKIP LOCKED`), nhánh auto-refund khi quá `expires_at`, Outbox Publisher & `1s->5s->25s` DLQ | Unit + broker/DB integration tests chứng minh idempotency, hết hạn giữ chỗ & DLQ |
| **Stage 3** | `PAY-08`, `PAY-09` | API nội bộ: `GET /internal/payments/{id}`, `GET /internal/payments/by-reservation/{id}`, `POST /internal/payments/{id}/simulate` kèm HMAC-SHA256 | HTTP controller tests (`400`, `401` HMAC, `404`, `409`, `200`) |
| **Stage 4** | `PAY-10`, `PAY-11`, `PAY-12`, `PAY-19`, `PAY-28` | `POST /internal/payments/{id}/refund` + Identity RBAC (`payment.refund` `EVENT`), consumer `EventCancelled` (hủy & hoàn 100% phần còn lại), `cancelled_events` race guard | Integration tests partial/full refund, RBAC `403`/`502`, out-of-order `EventCancelled` |
| **Stage 5** | `PAY-15`, `PAY-18` | Multi-stage `services/payment-service/Dockerfile`, tích hợp `payment-migrate`, `payment-service`, `payment-worker` vào `docker-compose.yml` | Container khởi động sạch, `/healthz` & `/readyz` trả `200 OK` |
| **Stage 6** | `PAY-16`, `PAY-29` | E2E Compose smoke test (checkout -> mock settle -> refund -> `EventCancelled` -> DLQ) và chạy toàn bộ verification gates | Toàn bộ CI/workspace gates PASS không có warning/skip |

## Lưu ý triển khai an toàn
- Mỗi stage thực hiện theo quy trình TDD: viết test cho domain/contract trước khi hoàn thiện code hạ tầng.
- Không sửa ngoài phạm vi `payment-service` trừ các bổ sung workspace trong `package.json`, `docker-compose.yml` và `scripts/check-contracts.cjs`.
