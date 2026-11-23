# Event Service

Sở hữu event, lịch trình, địa điểm, diễn giả và trạng thái xuất bản. `organization_id` và `user_id` là ID tham chiếu, không có FK sang service khác. Database: `event_db`.


## Chạy và kiểm thử (local)

Trạng thái hiện tại: khung service, migration `events` + `outbox_events` và các endpoint:

| Endpoint | Kết quả | Outbox |
| --- | --- | --- |
| `POST /events` | 201 `{event_id, version}`, trạng thái `DRAFT` | không |
| `GET /events/{eventId}` | 200 toàn bộ cột + `version` | — |
| `GET /organizations/{orgId}/events?status=&from=&to=&limit=&offset=` | 200 `{items:[{id,title,slug,status,starts_at,ends_at}],total,limit,offset}`, sắp theo `starts_at`; `from`/`to` lọc `starts_at` trong `[from, to)` | — |
| `POST /events/{eventId}/publish` | 200 `{status:"PUBLISHED"}`; chỉ từ `DRAFT`, ngược lại 409 `CONFLICT` | `EventPublished` |
| `POST /events/{eventId}/cancel` `{reason}` | 200 `{status:"CANCELLED"}`; từ `DRAFT`/`PUBLISHED`, đã hủy thì 409 | `EventCancelled` chỉ khi trước đó `PUBLISHED` |

Outbox được ghi cùng transaction với thay đổi trạng thái và nằm ở `PENDING` vì chưa có worker gửi RabbitMQ. Kiểm tra quyền qua Identity **chưa nối** — `AuthorizationService` chỉ cho qua khi `APP_ENV=local`, môi trường khác trả `503`.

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
# 2. Smoke test: 64 ca (create/get/list/publish/cancel + kiểm tra outbox qua psql)
#    PowerShell gọi `bash` sẽ vào WSL, nên dùng Git Bash:
& "C:\Program Files\Git\bin\bash.exe" services/event-service/scripts/smoke.sh
```

Request mẫu để gọi tay: [requests/event.http](requests/event.http). Khi chưa có Gateway, tự gửi header `X-User-Id` (UUID).

| Lỗi | Nơi sinh | Ghi chú |
| --- | --- | --- |
| `400 VALIDATION_FAILED` | `dto/*.dto.ts`, `list-query.ts`, `events.service.ts` | thời gian phải có offset (`+07:00`/`Z`); venue chỉ `{name, address}`; `reason` 1–300 ký tự; query lạ hoặc `limit` ngoài 1–100 |
| `401 UNAUTHENTICATED` | `common/identity.guard.ts` | thiếu/sai `X-User-Id`; guard chạy trước validate |
| `404 NOT_FOUND` | controller/service | id sai định dạng cũng trả 404 |
| `409 SLUG_TAKEN` | unique `(organization_id, slug)` | slug chỉ unique trong một tổ chức |
| `409 CONFLICT` | `events.service.ts` publish/cancel | sai trạng thái, hoặc trạng thái đổi đồng thời (update có điều kiện trả 0 dòng) |
| `503 SERVICE_UNAVAILABLE` | `/readyz`, `authorization.service.ts` | DB chưa sẵn sàng, hoặc `APP_ENV` khác `local` |

Xem dữ liệu không cần mật khẩu:

```powershell
docker compose --profile event exec event-db sh -c 'psql -U "$POSTGRES_USER" -d event_db -c "SELECT id, slug, status, starts_at FROM events ORDER BY created_at DESC LIMIT 10;"'
```

Điểm còn mở cần nhóm chốt: giới hạn độ dài `venue` (tạm `name` ≤ 200, `address` ≤ 500); `GET /public/events/{slug}` nhập nhằng khi hai tổ chức trùng slug; NestJS đang tắt logger nên lỗi 500 chưa có stack trace trong log; publish/cancel chưa nhận `Idempotency-Key` (catalog yêu cầu cho endpoint ghi); có cho publish event đã qua giờ kết thúc không; hủy event `DRAFT` hiện không phát `EventCancelled`; `PATCH /events/{eventId}` chờ Registration cung cấp số chỗ đã bán/giữ cho `TIME_LOCKED`.

## Nối với frontend qua Gateway

Gateway chuyển `POST /api/events`, `GET /api/events/{id}`, `POST /api/events/{id}/publish|cancel`, `GET /api/organizations/{orgId}/events` sang `EVENT_URL` (mặc định `http://event-service:8080`), sau khi verify JWT và tự gắn `X-User-Id`. Frontend ở `NEXT_PUBLIC_AUTH_MODE=real` gọi các path này qua Gateway; ở `mock` vẫn dùng dữ liệu giả. Loại vé, giữ chỗ, check-in vẫn là mock (Registration chưa có), nên tab "Bán vé" của event thật báo không tìm thấy dữ liệu.

```powershell
docker compose --profile m1 --profile event up --build -d --wait gateway event-service
```

Swagger `/docs` của Gateway đọc `shared/contracts/http/gateway.openapi.json`, chưa có các route event này.
