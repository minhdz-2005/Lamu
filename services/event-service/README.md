# Event Service

Một câu: quản lý **một chương trình** từ lúc còn nháp tới lúc mở bán hoặc bị hủy. Database: `event_db`.

`organization_id` và `user_id` ở đây là ID tham chiếu, không có FK sang database của service khác.

## Phần này lo gì

- Hồ sơ sự kiện: tên, mô tả, thời gian bắt đầu/kết thúc, múi giờ, địa điểm, hình ảnh.
- Vòng đời ba trạng thái: nháp (chỉ nội bộ thấy) → đã công bố (mọi người thấy, bán được) → đã hủy.
- Trang chương trình công khai: danh sách sự kiện, tìm theo từ khóa, lọc theo ngày, phân trang — người chưa đăng nhập vẫn xem được.
- Báo cho toàn hệ thống biết một sự kiện vừa mở bán, vừa bị sửa, hoặc vừa bị hủy.

## Nguyên tắc cứng

- Trước **mọi** thay đổi, phần này hỏi điểm chốt quyền của service hồ sơ & quyền hạn; không tự suy ra quyền.
- Sau khi công bố và đã có chỗ bán hoặc chỗ đang giữ: được sửa tên, mô tả, địa điểm; **không được dời giờ** — vé đã in giờ cũ. Trường hợp này trả về mã lỗi `TIME_LOCKED`.
- Bản nháp không phát tin nào cả, vì chưa có ai cần biết.
- Thông báo phát đi phải tự chứa đủ tên và thời gian sự kiện, để bên nhận không phải gọi ngược lại phần này.
- Không có dữ liệu dùng chung. `events` chỉ phần này ghi.

Chưa làm trong 4 tuần (STRETCH): diễn giả, lịch nhiều phiên, thư viện ảnh của sự kiện.

## Báo tin đi

| Thông báo | Khi nào | Nội dung bắt buộc | Ai nghe trong bản MUST |
|---|---|---|---|
| `EventPublished` | Vừa công bố | `event_id`, `organization_id`, `slug`, `title`, `status`, `starts_at`, `ends_at` | Vé & chỗ ngồi |
| `EventUpdated` | Vừa sửa sau công bố | `event_id`, `slug`, `title`, `status`, `starts_at`, `ends_at` | Vé & chỗ ngồi |
| `EventCancelled` | Vừa hủy | như trên + `cancelled_reason` | Vé & chỗ ngồi, Tiền |

Phần này không nhận thông báo từ service nào; nó là nguồn của sự thật về chương trình.

## Cấu trúc mã nguồn

Theo khung có sẵn `src/api | application | domain | infrastructure | messaging` (Hexagonal + SOLID, xem [báo cáo nguyên lý](report/REPORT_EVENT_DESIGN_PRINCIPLES_01.md)):

| Thư mục | Vai trò | File chính |
| --- | --- | --- |
| `domain/` | Luật nghiệp vụ thuần, không phụ thuộc framework | `event.ts` (`planUpdate`, `assertPublishable`, `cancellation`, …) |
| `application/` | Use case, transaction, port | `events.service.ts`, `idempotency.ts`, `authorization.port.ts` |
| `api/` | HTTP vào/ra: guard, DTO, query, header, presenter | `events.controller.ts`, `presenters.ts`, `queries.ts`, `headers.ts` |
| `infrastructure/` | Adapter ra ngoài | `database.ts` (Prisma, chỉ `event_db`), `local-authorizer.ts` |
| `messaging/` | Message contract và worker outbox → RabbitMQ | `event-messages.ts`, `outbox.worker.ts`, `confirm.publisher.ts` |
| `events.module.ts` | Composition root: chọn adapter cho port | |

## Hợp đồng

| Loại | File | Kiểm tra |
| --- | --- | --- |
| HTTP (canonical, 0.2.0-draft) | [`shared/contracts/http/event.openapi.json`](../../shared/contracts/http/event.openapi.json) | `npm run contracts:check` |
| HTTP qua Gateway (projection, thêm `/api`, bỏ `X-User-Id`) | [`shared/contracts/http/gateway.openapi.json`](../../shared/contracts/http/gateway.openapi.json) | sinh bằng `node scripts/contract-projection.cjs` |
| TypeScript types | [`shared/contracts/http/generated/event.d.ts`](../../shared/contracts/http/generated/event.d.ts) | sinh bằng `npm run generate:contracts` |
| Message v1 | [`event-published`](../../shared/contracts/events/event-published.v1.schema.json), [`event-updated`](../../shared/contracts/events/event-updated.v1.schema.json), [`event-cancelled`](../../shared/contracts/events/event-cancelled.v1.schema.json) | `npm run contracts:events` |

Contract đã hiện thực và chạy thử local, **chưa freeze**: các quyết định cần duyệt nằm ở [catalog §2](../../docs/api/catalog.md#2-event-service-event_db). Đổi hình dạng request/response là đổi contract: sửa `event.openapi.json`, chạy lại projection và generate, rồi review.

## Endpoint

| Endpoint | Xác thực | Kết quả chính | Lỗi riêng | Outbox |
| --- | --- | --- | --- | --- |
| `POST /events` + `Idempotency-Key` | `X-User-Id`, `event.create` trên org | 201 `{event_id, version}`, `DRAFT` | 400, 409 `SLUG_TAKEN` | không |
| `GET /events/{eventId}` | `X-User-Id`, `event.read` | 200 toàn bộ cột + `version` | 404 | — |
| `PATCH /events/{eventId}` + `If-Match: <version>` | `X-User-Id`, `event.update` | 200 `{event_id, version}` | 400, 409 `CONFLICT`/`SLUG_TAKEN`/`TIME_LOCKED` | `EventUpdated` khi PUBLISHED |
| `POST /events/{eventId}/publish` + `Idempotency-Key` | `X-User-Id`, `event.publish` | 200 `{status:"PUBLISHED"}` | 409 khi không phải DRAFT | `EventPublished` |
| `POST /events/{eventId}/cancel` `{reason}` + `Idempotency-Key` | `X-User-Id`, `event.cancel` | 200 `{status:"CANCELLED"}` | 400, 409 khi đã hủy | `EventCancelled` khi từng PUBLISHED |
| `GET /organizations/{orgId}/events?status=&from=&to=&limit=&offset=` | `X-User-Id`, `event.read` trên org | 200 `{items, total, limit, offset}` | 400 | — |
| `GET /public/events?q=&from=&limit=&offset=` | công khai | 200 `{items:[{id,slug,title,starts_at,organization_id}], total, limit, offset}` | 400 | — |
| `GET /public/events/{slug}` | công khai | 200 field công khai + `id`, `slug` | 404 khi chưa từng publish | — |
| `GET /healthz`, `GET /readyz` | — | `{status:"OK"}` | 503 khi DB lỗi | — |

Quy tắc `PATCH`: DRAFT sửa được mọi field; PUBLISHED chỉ `title`/`description`/`venue` (đổi slug → `CONFLICT`, đổi giờ → `TIME_LOCKED` cho tới khi Registration cung cấp `sold + reserved`); CANCELLED chỉ đọc; không đổi gì thì giữ nguyên version. Mọi thay đổi trạng thái dùng update có điều kiện (`status` hoặc `version`) nên hai request đồng thời không ghi đè nhau. Ba POST bắt buộc `Idempotency-Key` (`[A-Za-z0-9._:-]{1,128}`, giữ 24 giờ theo từng user): gửi lại cùng key và cùng body trả kết quả lần đầu, không chạy lại; cùng key khác body → 409 `CONFLICT`; request lỗi không lưu key. Outbox ghi cùng transaction; `event-worker` đẩy lên RabbitMQ (exchange `lamu.events`, routing key nháp `event.event.<action>.v1`, queue local `event.delivery.v1`), lỗi thì retry có backoff, quá 20 lần hoặc sai schema thì `PARKED`. Kiểm tra quyền qua Identity **chưa nối**: `AuthorizationService` chỉ cho qua khi `APP_ENV=local`, môi trường khác trả `503`.

## Chạy và kiểm thử (local)

```powershell
# 1. Bật event-db -> migration -> service + worker (RabbitMQ tự bật theo) (cần .env ở gốc repo)
docker compose --profile event up --build -d --wait event-service event-worker
docker compose --profile event ps -a
docker compose logs event-worker --tail 20
```

`event-service` chỉ nằm trong network `backend`. Để gọi thẳng từ máy, tạo `docker-compose.override.yml` **không commit**:

```yaml
services:
  event-service:
    ports: ["127.0.0.1:8091:8080"]
```

```powershell
# 2. Smoke test: 112 ca (CRUD, PATCH, public, Idempotency-Key, outbox khớp JSON Schema, worker -> SENT)
#    PowerShell gọi `bash` sẽ vào WSL, nên dùng Git Bash:
& "C:\Program Files\Git\bin\bash.exe" services/event-service/scripts/smoke.sh
```

```powershell
# 3. Test tự động (Jest, không cần Docker) và kiểm tra contract
npm run test:event
npm run contracts:check
npm run contracts:events
```

Smoke test gửi khoảng 170 request; chạy lại liên tiếp trong cùng một phút có thể gặp `429` (rate limit 300/phút/IP, đặt bằng `EVENT_RATE_LIMIT_MAX`).

Request mẫu để gọi tay: [requests/event.http](requests/event.http). Khi gọi thẳng service, tự gửi header `X-User-Id` (UUID).

| Lỗi | Nơi sinh | Ghi chú |
| --- | --- | --- |
| `400 VALIDATION_FAILED` | `api/dto/*.dto.ts`, `api/queries.ts`, `api/headers.ts`, `domain/event.ts` | thời gian phải có offset (`+07:00`/`Z`); venue chỉ `{name, address}`; `reason` 1–300; query lạ; `limit` ngoài 1–100; thiếu/sai `If-Match`; PATCH body rỗng |
| `400 IDEMPOTENCY_KEY_REQUIRED` | `api/headers.ts` | POST thiếu `Idempotency-Key` |
| `401 UNAUTHENTICATED` | `api/identity.guard.ts` | thiếu/sai `X-User-Id`; guard chạy trước validate |
| `404 NOT_FOUND` | controller/service | id/slug sai định dạng cũng trả 404 |
| `409 SLUG_TAKEN` | unique `(organization_id, slug)` | slug chỉ unique trong một tổ chức |
| `409 CONFLICT` | `domain/event.ts`, `application/*.ts` | sai trạng thái, version lệch, trạng thái đổi đồng thời, hoặc key dùng cho request khác |
| `409 IDEMPOTENCY_IN_PROGRESS` | `application/idempotency.ts` | hiếm: request cùng key đang chạy |
| `409 TIME_LOCKED` | `domain/event.ts` `planUpdate` | đổi giờ sau khi publish |
| `503 SERVICE_UNAVAILABLE` | `/readyz`, `infrastructure/local-authorizer.ts` | DB chưa sẵn sàng, hoặc `APP_ENV` khác `local` |

Xem dữ liệu không cần mật khẩu:

```powershell
docker compose --profile event exec event-db sh -c 'psql -U "$POSTGRES_USER" -d event_db -c "SELECT id, slug, status, version, starts_at FROM events ORDER BY created_at DESC LIMIT 10;"'
docker compose --profile event exec event-db sh -c 'psql -U "$POSTGRES_USER" -d event_db -c "SELECT event_type, status, payload->>''slug'' AS slug FROM outbox_events ORDER BY occurred_at DESC LIMIT 10;"'
```

## Nối với frontend qua Gateway

Gateway chuyển các route trên (thêm tiền tố `/api`, trừ health) sang `EVENT_URL` (mặc định `http://event-service:8080`). Route có xác thực: Gateway verify JWT, tự gắn `X-User-Id`, chuyển tiếp `If-Match` và `Idempotency-Key`. Route `/api/public/events…` không cần JWT. Swagger `/docs` của Gateway đã có các route này.

```powershell
docker compose --profile m1 --profile event up --build -d --wait gateway event-service
```

Frontend ở `NEXT_PUBLIC_AUTH_MODE=real` gọi tạo/xem/publish/hủy và danh sách của trang `/organizer` qua Gateway, mỗi ý định một `Idempotency-Key` (retry dùng lại key, đổi form thì key mới; `docs/ui/00-conventions.md §5`); ở `mock` API giả cũng đòi key và replay y như service. Giao diện sửa event không làm vì `docs/ui/05-organizer.md` xếp vào STRETCH. Trang công khai `/events` và `/events/[slug]` vẫn dùng mock vì cần `organization_slug` và composition `/api/public/events/{slug}/details` (chưa có). Loại vé, giữ chỗ, check-in vẫn là mock (Registration chưa có).

## Điểm còn mở cần nhóm chốt

- Giới hạn độ dài `venue` (tạm `name` ≤ 200, `address` ≤ 500).
- Public: `organization_slug` lấy ở đâu; slug trùng giữa các tổ chức chọn event nào.
- `TIME_LOCKED` hiện luôn chặn đổi giờ sau publish; cần API/projection `sold + reserved` từ Registration.
- Routing key RabbitMQ và tên queue mới là bản nháp; chưa có consumer.
- Có cho publish event đã qua giờ kết thúc không.
- NestJS đang tắt logger nên lỗi 500 chưa có stack trace trong log.
- `docs/ui/00 §6` (timezone cố định) và `docs/ui/05 §3.2` (cho chọn UTC) mâu thuẫn; backend theo §6.
