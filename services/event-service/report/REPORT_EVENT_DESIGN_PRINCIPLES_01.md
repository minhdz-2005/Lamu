# Event Service — đối chiếu thiết kế với lý thuyết học phần

Ngày 23/11/2026. Phạm vi: `services/event-service` (API, worker outbox), phần Gateway và frontend liên quan. Nguồn đối chiếu:

- **LN**: *Lecture Notes SOA* của học phần (số trang theo file PDF).
- **SOLID**: tài liệu Lab 13 *Nguyên lý SOLID* (ví dụ OrderService, mục 2–8).

Nguyên lý được chọn làm trục chính: **SOLID trong kiến trúc Hexagonal/Clean (SOLID §8)**, áp lên các đặc trưng Microservices ở **LN chương Microservices (tr. 81–111)**. Mỗi dòng dưới đây chỉ ra chỗ trong code để kiểm tra lại được, kèm mức độ: **Đạt**, **Một phần**, **Chưa**.

## 1. Kiến trúc trong service: Hexagonal + SOLID

Repo đã có sẵn khung `src/api | application | domain | infrastructure | messaging` (README mỗi thư mục). Bản trước gom mọi thứ vào `modules/events/events.service.ts`; bản này tách theo đúng khung đó.

```text
api/  (inbound adapter: HTTP)        ──► application/ (use case, port) ──► domain/ (luật nghiệp vụ thuần)
infrastructure/ (outbound adapter)   ──implements──► application/authorization.port.ts
messaging/ (outbound adapter: outbox → RabbitMQ)
events.module.ts = composition root (chọn adapter cụ thể)
```

Chiều phụ thuộc đã kiểm bằng import: `domain/event.ts` không import gì; `application` không import `api`; adapter phụ thuộc vào port chứ không ngược lại.

| Nguyên lý | Áp dụng | Ở đâu | Mức |
|---|---|---|---|
| **SRP** (SOLID §2) | Mỗi module một lý do thay đổi: luật nghiệp vụ, điều phối use case, dựng message, định dạng HTTP, validate input, đọc header là các file riêng. Đổi shape response chỉ sửa `presenters.ts`; đổi luật sửa event chỉ sửa `domain/event.ts`. | `domain/event.ts`, `application/events.service.ts`, `messaging/event-messages.ts`, `api/presenters.ts`, `api/queries.ts`, `api/headers.ts` | Đạt |
| **OCP** (§3) | Thêm cách kiểm quyền mới (adapter Identity) là thêm một class implement `Authorizer` và đổi một dòng ở `events.module.ts`, không sửa use case. Thêm loại message mới là thêm builder và route, worker không đổi. | `application/authorization.port.ts`, `events.module.ts`, `messaging/event-messages.ts` | Đạt |
| **LSP** (§4) | `LocalAuthorizer` và adapter Identity tương lai cùng một hợp đồng: resolve khi được phép, ném 403/503 khi không. Use case không phân biệt adapter nào. | `infrastructure/local-authorizer.ts` | Đạt (mới có một adapter) |
| **ISP** (§5) | Port nhỏ, chuyên biệt: `Authorizer` chỉ có `require()`; worker chỉ cần `Publisher {ready, ensure, publish, close}`; API không phụ thuộc gì của worker. | `authorization.port.ts`, `messaging/outbox.worker.ts` | Đạt |
| **DIP** (§6) | `EventsService` nhận `Authorizer` qua token `AUTHORIZER`, không `new` adapter. Luật nghiệp vụ không biết Nest hay Prisma. | `application/events.service.ts`, `domain/event.ts` | **Một phần**: use case vẫn dùng trực tiếp Prisma client (`infrastructure/database.ts`) thay vì một `EventRepository` port. Đây là đánh đổi có chủ ý: transaction gộp event + outbox + idempotency dễ đọc hơn, Prisma đã là lớp trừu tượng trên SQL. Nếu cần đổi DB, tách repository port là bước tiếp theo. |

Kiểm chứng SRP/DIP bằng test: `tests/event-domain.spec.ts` chạy luật nghiệp vụ không cần DB hay Nest; `tests/event-http.spec.ts` dựng app với DB giả **ném lỗi nếu bị chạm**, chứng minh validate và kiểm quyền xảy ra trước mọi truy vấn.

## 2. Đặc trưng Microservices (LN tr. 81)

| Đặc trưng | Hiện thực | Mức |
|---|---|---|
| Tổ chức theo năng lực nghiệp vụ / Bounded Context (tr. 81, 86) | Event Service chỉ sở hữu vòng đời sự kiện (DRAFT → PUBLISHED → CANCELLED). Loại vé, giữ chỗ, thanh toán thuộc Registration/Payment; frontend tab "Bán vé" vẫn gọi các service đó. | Đạt |
| Database per Service (tr. 88) | Chỉ kết nối `event_db`; `organization_id`, `created_by` là ID tham chiếu, không FK sang Identity (`prisma/schema.prisma`). Không service nào khác đọc `event_db`. | Đạt |
| Smart endpoints, dumb pipes (tr. 81) | Luật nằm trong service; RabbitMQ chỉ định tuyến topic `lamu.events`, không biến đổi message. Worker gửi nguyên envelope đã lưu. | Đạt |
| Triển khai độc lập (tr. 81–82) | Image và profile Compose riêng (`event-migrate`, `event-service`, `event-worker`). Gateway vẫn chạy khi Event tắt (route event trả 502/503, Identity không ảnh hưởng). Migration forward-only. | Đạt |

## 3. Thách thức và mẫu xử lý (LN tr. 84–111)

| Vấn đề | Mẫu trong LN | Hiện thực | Mức |
|---|---|---|---|
| Nhất quán dữ liệu giữa service (tr. 86) | Eventual consistency, event-driven (tr. 103) | Đổi trạng thái và ghi `outbox_events` trong **một transaction cục bộ** (Transactional Outbox); `event-worker` đẩy lên RabbitMQ sau. Registration/Payment nhận `EventPublished`/`EventCancelled` để tự cập nhật, không có transaction phân tán. | Đạt |
| Saga, giao dịch bù trừ (tr. 92) | Choreography | Hủy event phát `EventCancelled`; theo catalog, Registration void vé, Payment hoàn tiền (phía consumer, ngoài phạm vi service này). | Đạt phía producer |
| Đặt tên sự kiện ở thì quá khứ (tr. 103) | `OrderCreated`, … | `EventPublished`, `EventUpdated`, `EventCancelled`. | Đạt |
| Pub/Sub qua broker (tr. 104) | Topic/exchange | Exchange topic `lamu.events`, routing key nháp `event.event.<action>.v1`, publisher confirm + `mandatory`. | Đạt (routing key chờ duyệt) |
| Lỗi khi phát message, DLQ (tr. 107) | Retry rồi DLQ | Worker retry có backoff + jitter, tối đa 20 lần rồi `PARKED` (đóng vai DLQ ở phía producer); envelope sai schema bị `PARKED` ngay, không gửi. | Đạt |
| Idempotency (tr. 46, 56) | POST không lũy đẳng → cần key | `Idempotency-Key` bắt buộc cho `POST /events`, `/publish`, `/cancel`: key và kết quả commit cùng transaction, gửi lại trả kết quả cũ, cùng key khác body → 409. `PATCH` dùng `If-Match` (optimistic concurrency). | Đạt |
| Truy vết phân tán (tr. 85) | Correlation ID | `X-Request-Id` sinh ở Gateway, chuyển xuống service, trả trong mọi lỗi (`request_id`). | Đạt |
| Retry/Timeout/Circuit Breaker (tr. 45–46) | | Gateway có timeout upstream (`UPSTREAM_TIMEOUT_MS`), trả 502/504 rõ ràng. Chưa có circuit breaker. | Một phần |
| API Gateway: routing, auth (tr. 107) | Single entry point | Gateway verify JWT, gắn `X-User-Id`, chặn header danh tính giả; route public không cần JWT. | Đạt |
| API Gateway: composition (tr. 108) | Gom nhiều service | `GET /api/public/events/{slug}/details` chưa làm (cần Registration). | Chưa |
| Container/CI (tr. 112) | Docker | Dockerfile multi-stage, healthcheck `/readyz`, Compose profile. Chưa có pipeline CI cho event. | Một phần |

## 4. Nguyên lý SOA (LN tr. 11–14)

| Nguyên lý | Hiện thực | Mức |
|---|---|---|
| Standardized Service Contract | OpenAPI `shared/contracts/http/event.openapi.json` (0.2.0-draft) + JSON Schema message; Gateway projection sinh tự động và được kiểm (`npm run contracts:check`, `contracts:events`). | Đạt (chưa freeze) |
| Loose Coupling | Consumer chỉ phụ thuộc contract và message; payload đủ dữ liệu để không phải gọi ngược lại Event. | Đạt |
| Abstraction | Response public không lộ `created_by`, `version`, thời điểm nội bộ (`api/presenters.ts`). | Đạt |
| Autonomy | Có DB, migration, worker, vòng đời riêng. Ngoại lệ: kiểm quyền thật sẽ phụ thuộc Identity (đang là stub fail-closed). | Một phần |
| Statelessness | Không giữ phiên trong service; mọi trạng thái ở DB, có thể chạy nhiều instance (worker dùng `FOR UPDATE SKIP LOCKED` + lease). | Đạt |
| Discoverability | Swagger Gateway `/docs` có route event; README + catalog. | Đạt |
| Composability | Event dùng được cho composition Gateway và saga hủy vé. | Đạt về thiết kế |

## 5. Bảo mật API (LN tr. 77, OWASP API Top 10)

- **Kiểm quyền theo đối tượng (BOLA)**: mọi use case gọi `Authorizer` với resource cụ thể (ORG hoặc EVENT, sau khi load event). Stub **fail-closed**: ngoài `APP_ENV=local` trả 503, có test. **Chưa đạt thật** cho tới khi nối Identity.
- **Mass assignment**: DTO whitelist + `forbidNonWhitelisted`; `status` không thể gán qua body (có test).
- **Giới hạn tài nguyên**: phân trang `limit` ≤ 100; rate limit per IP (event-service đặt 300/phút trong Compose vì mọi request qua Gateway chung một IP; Gateway đã giới hạn từng client).
- **Injection**: Prisma tham số hóa; tìm kiếm escape ký tự `%`, `_` (lỗi thật đã phát hiện bằng smoke test và sửa).

## 6. Kiểm chứng

| Lệnh | Kết quả 23/11/2026 |
|---|---|
| `npm run test:event` (Jest: domain, message, idempotency, HTTP, worker) | 31/31 |
| `Git Bash: services/event-service/scripts/smoke.sh` (Docker, có `event-worker`) | 112/112: CRUD, PATCH, public, idempotency, outbox khớp schema, worker đưa outbox về `SENT` |
| `npm run contracts:check`, `npm run contracts:events` | PASS |
| `npm --prefix frontend test`, `test:coverage` | 47/47, độ phủ lib 89% |

## 7. Còn thiếu và lý do

| Việc | Vì sao chưa làm ở đây |
|---|---|
| Kiểm quyền qua Identity (`POST /internal/authorization/check`) | Phụ thuộc Identity và resolver EVENT (D09) cần Hào duyệt. Port đã sẵn: chỉ thêm adapter. |
| API nội bộ D09 `/internal/events/{id}/authorization-context` | Contract còn DRAFT, ghi rõ "cần Event/Identity owner review trước khi hiện thực". |
| `TIME_LOCKED` theo `sold + reserved` | Cần số liệu từ Registration; hiện fail-closed (luôn khóa giờ sau publish). |
| Composition `/api/public/events/{slug}/details`, `organization_slug` ở danh sách công khai | Cần Registration (availability) và Identity (slug tổ chức theo id). |
| Giao diện sửa event | `docs/ui/05-organizer.md` xếp vào STRETCH và cấm gọi `PATCH /api/events` ở MUST; giữ đúng thiết kế frontend hiện tại. |
| Circuit breaker, CI pipeline cho event | Ngoài phạm vi service; nên làm chung toàn hệ thống. |

Mâu thuẫn tài liệu cần nhóm chốt: `docs/ui/00-conventions.md §6` ghi timezone cố định `Asia/Ho_Chi_Minh`, còn `docs/ui/05-organizer.md §3.2` cho chọn thêm `UTC`. Backend theo §6 và catalog (UTC bị từ chối 400); form vẫn hiển thị lựa chọn UTC như thiết kế.
