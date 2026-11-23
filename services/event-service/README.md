# Event Service

Sở hữu event, lịch trình, địa điểm, diễn giả và trạng thái xuất bản. `organization_id` và `user_id` là ID tham chiếu, không có FK sang service khác. Database: `event_db`.


## Chạy và kiểm thử (local)

Trạng thái hiện tại: khung service, migration `events` + `outbox_events`, `POST /events`, `GET /events/{eventId}`. Kiểm tra quyền qua Identity **chưa nối** — `AuthorizationService` chỉ cho qua khi `APP_ENV=local`, môi trường khác trả `503`.

```powershell
# 1. Bật event-db -> chạy migration -> bật service (cần .env ở gốc repo)
docker compose --profile event up --build -d --wait event-service
docker compose --profile event ps -a
```

`event-service` chỉ nằm trong network `backend`. Để gọi thẳng từ máy, tạo `docker-compose.override.yml` **không commit**:

```yaml
services:
  event-service:
    ports: ["127.0.0.1:8091:8080"]
```

```powershell
# 2. Smoke test: 28 ca (201/400/401/404/409, UTC, UTF-8, envelope lỗi)
bash services/event-service/scripts/smoke.sh
```

Request mẫu để gọi tay: [requests/event.http](requests/event.http). Khi chưa có Gateway, tự gửi header `X-User-Id` (UUID).

| Lỗi | Nơi sinh | Ghi chú |
| --- | --- | --- |
| `400 VALIDATION_FAILED` | `dto/create-event.dto.ts`, `events.service.ts` | thời gian phải có offset (`+07:00`/`Z`); venue chỉ `{name, address}` |
| `401 UNAUTHENTICATED` | `common/identity.guard.ts` | thiếu/sai `X-User-Id`; guard chạy trước validate |
| `404 NOT_FOUND` | controller/service | id sai định dạng cũng trả 404 |
| `409 SLUG_TAKEN` | unique `(organization_id, slug)` | slug chỉ unique trong một tổ chức |
| `503 SERVICE_UNAVAILABLE` | `/readyz`, `authorization.service.ts` | DB chưa sẵn sàng, hoặc `APP_ENV` khác `local` |

Xem dữ liệu không cần mật khẩu:

```powershell
docker compose --profile event exec event-db sh -c 'psql -U "$POSTGRES_USER" -d event_db -c "SELECT id, slug, status, starts_at FROM events ORDER BY created_at DESC LIMIT 10;"'
```

Điểm còn mở cần nhóm chốt: giới hạn độ dài `venue` (tạm `name` ≤ 200, `address` ≤ 500); `GET /public/events/{slug}` nhập nhằng khi hai tổ chức trùng slug; NestJS đang tắt logger nên lỗi 500 chưa có stack trace trong log.
