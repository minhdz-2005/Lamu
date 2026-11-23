# Event Service

Sở hữu event, lịch trình, địa điểm, diễn giả và trạng thái xuất bản. `organization_id` và `user_id` là ID tham chiếu, không có FK sang service khác. Database: `event_db`.

## Hợp đồng

| Loại | File | Kiểm tra |
| --- | --- | --- |
| HTTP (canonical, 0.1.0-draft) | [`shared/contracts/http/event.openapi.json`](../../shared/contracts/http/event.openapi.json) | `npm run contracts:check` |
| HTTP qua Gateway (projection, thêm `/api`, bỏ `X-User-Id`) | [`shared/contracts/http/gateway.openapi.json`](../../shared/contracts/http/gateway.openapi.json) | sinh bằng `node scripts/contract-projection.cjs` |
| TypeScript types | [`shared/contracts/http/generated/event.d.ts`](../../shared/contracts/http/generated/event.d.ts) | sinh bằng `npm run generate:contracts` |
| Message v1 | [`event-published`](../../shared/contracts/events/event-published.v1.schema.json), [`event-updated`](../../shared/contracts/events/event-updated.v1.schema.json), [`event-cancelled`](../../shared/contracts/events/event-cancelled.v1.schema.json) | `npm run contracts:events` |

Contract đã hiện thực và chạy thử local, **chưa freeze**: các quyết định cần duyệt nằm ở [catalog §2](../../docs/api/catalog.md#2-event-service-event_db). Đổi hình dạng request/response là đổi contract: sửa `event.openapi.json`, chạy lại projection và generate, rồi review.

## Endpoint

| Endpoint | Xác thực | Kết quả chính | Lỗi riêng | Outbox |
| --- | --- | --- | --- | --- |
| `POST /events` | `X-User-Id`, `event.create` trên org | 201 `{event_id, version}`, `DRAFT` | 400, 409 `SLUG_TAKEN` | không |
| `GET /events/{eventId}` | `X-User-Id`, `event.read` | 200 toàn bộ cột + `version` | 404 | — |
| `PATCH /events/{eventId}` + `If-Match: <version>` | `X-User-Id`, `event.update` | 200 `{event_id, version}` | 400, 409 `CONFLICT`/`SLUG_TAKEN`/`TIME_LOCKED` | `EventUpdated` khi PUBLISHED |
| `POST /events/{eventId}/publish` | `X-User-Id`, `event.publish` | 200 `{status:"PUBLISHED"}` | 409 khi không phải DRAFT | `EventPublished` |
| `POST /events/{eventId}/cancel` `{reason}` | `X-User-Id`, `event.cancel` | 200 `{status:"CANCELLED"}` | 400, 409 khi đã hủy | `EventCancelled` khi từng PUBLISHED |
| `GET /organizations/{orgId}/events?status=&from=&to=&limit=&offset=` | `X-User-Id`, `event.read` trên org | 200 `{items, total, limit, offset}` | 400 | — |
| `GET /public/events?q=&from=&limit=&offset=` | công khai | 200 `{items:[{id,slug,title,starts_at,organization_id}], total, limit, offset}` | 400 | — |
| `GET /public/events/{slug}` | công khai | 200 field công khai + `id`, `slug` | 404 khi chưa từng publish | — |
| `GET /healthz`, `GET /readyz` | — | `{status:"OK"}` | 503 khi DB lỗi | — |

Quy tắc `PATCH`: DRAFT sửa được mọi field; PUBLISHED chỉ `title`/`description`/`venue` (đổi slug → `CONFLICT`, đổi giờ → `TIME_LOCKED` cho tới khi Registration cung cấp `sold + reserved`); CANCELLED chỉ đọc; không đổi gì thì giữ nguyên version. Mọi thay đổi trạng thái dùng update có điều kiện (`status` hoặc `version`) nên hai request đồng thời không ghi đè nhau. Outbox ghi cùng transaction và nằm ở `PENDING` vì chưa có worker gửi RabbitMQ. Kiểm tra quyền qua Identity **chưa nối**: `AuthorizationService` chỉ cho qua khi `APP_ENV=local`, môi trường khác trả `503`.

## Chạy và kiểm thử (local)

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
# 2. Smoke test: 100 ca (CRUD, publish/cancel, PATCH, public, outbox khớp JSON Schema)
#    PowerShell gọi `bash` sẽ vào WSL, nên dùng Git Bash:
& "C:\Program Files\Git\bin\bash.exe" services/event-service/scripts/smoke.sh
```

```powershell
# 3. Kiểm tra contract
npm run contracts:check
npm run contracts:events
```

Request mẫu để gọi tay: [requests/event.http](requests/event.http). Khi gọi thẳng service, tự gửi header `X-User-Id` (UUID).

| Lỗi | Nơi sinh | Ghi chú |
| --- | --- | --- |
| `400 VALIDATION_FAILED` | `dto/*.dto.ts`, `list-query.ts`, controller, service | thời gian phải có offset (`+07:00`/`Z`); venue chỉ `{name, address}`; `reason` 1–300; query lạ; `limit` ngoài 1–100; thiếu/sai `If-Match`; PATCH body rỗng |
| `401 UNAUTHENTICATED` | `common/identity.guard.ts` | thiếu/sai `X-User-Id`; guard chạy trước validate |
| `404 NOT_FOUND` | controller/service | id/slug sai định dạng cũng trả 404 |
| `409 SLUG_TAKEN` | unique `(organization_id, slug)` | slug chỉ unique trong một tổ chức |
| `409 CONFLICT` | `events.service.ts` | sai trạng thái, version lệch, hoặc trạng thái đổi đồng thời |
| `409 TIME_LOCKED` | `events.service.ts` update | đổi giờ sau khi publish |
| `503 SERVICE_UNAVAILABLE` | `/readyz`, `authorization.service.ts` | DB chưa sẵn sàng, hoặc `APP_ENV` khác `local` |

Xem dữ liệu không cần mật khẩu:

```powershell
docker compose --profile event exec event-db sh -c 'psql -U "$POSTGRES_USER" -d event_db -c "SELECT id, slug, status, version, starts_at FROM events ORDER BY created_at DESC LIMIT 10;"'
docker compose --profile event exec event-db sh -c 'psql -U "$POSTGRES_USER" -d event_db -c "SELECT event_type, status, payload->>''slug'' AS slug FROM outbox_events ORDER BY occurred_at DESC LIMIT 10;"'
```

## Nối với frontend qua Gateway

Gateway chuyển các route trên (thêm tiền tố `/api`, trừ health) sang `EVENT_URL` (mặc định `http://event-service:8080`). Route có xác thực: Gateway verify JWT, tự gắn `X-User-Id`, chuyển tiếp `If-Match` cho `PATCH`. Route `/api/public/events…` không cần JWT. Swagger `/docs` của Gateway đã có các route này.

```powershell
docker compose --profile m1 --profile event up --build -d --wait gateway event-service
```

Frontend ở `NEXT_PUBLIC_AUTH_MODE=real` gọi tạo/xem/publish/hủy và danh sách của trang `/organizer` qua Gateway; ở `mock` vẫn dùng dữ liệu giả. Trang công khai `/events` và `/events/[slug]` vẫn dùng mock vì cần `organization_slug` và composition `/api/public/events/{slug}/details` (chưa có). Loại vé, giữ chỗ, check-in vẫn là mock (Registration chưa có).

## Điểm còn mở cần nhóm chốt

- Giới hạn độ dài `venue` (tạm `name` ≤ 200, `address` ≤ 500).
- Public: `organization_slug` lấy ở đâu; slug trùng giữa các tổ chức chọn event nào.
- `TIME_LOCKED` hiện luôn chặn đổi giờ sau publish; cần API/projection `sold + reserved` từ Registration.
- Chưa có `Idempotency-Key` cho endpoint ghi; chưa có worker outbox và routing key RabbitMQ.
- Có cho publish event đã qua giờ kết thúc không.
- NestJS đang tắt logger nên lỗi 500 chưa có stack trace trong log.
