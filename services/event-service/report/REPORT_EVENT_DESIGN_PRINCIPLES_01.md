# Event Service — đối chiếu thiết kế với lý thuyết học phần

Ngày 23/11/2026, cập nhật 25/11/2026 (nối Identity, D09, composition, topology messaging). Phạm vi: `services/event-service` (API, worker outbox), phần Gateway và frontend liên quan. Nguồn đối chiếu:

- **LN**: *Lecture Notes SOA* của học phần (số trang theo file PDF).
- **SOLID**: tài liệu Lab 13 *Nguyên lý SOLID* (ví dụ OrderService, mục 2–8).

Nguyên lý được chọn làm trục chính: **SOLID trong kiến trúc Hexagonal/Clean (SOLID §8)**, áp lên các đặc trưng Microservices ở **LN chương Microservices (tr. 81–111)**. Mỗi dòng dưới đây chỉ ra chỗ trong code để kiểm tra lại được, kèm mức độ: **Đạt**, **Một phần**, **Chưa**.

## 1. Kiến trúc trong service: Hexagonal + SOLID

Repo đã có sẵn khung `src/api | application | domain | infrastructure | messaging` (README mỗi thư mục). Bản trước gom mọi thứ vào `modules/events/events.service.ts`; bản này tách theo đúng khung đó.

```text
api/  (inbound adapter: HTTP)        ──► application/ (use case, port) ──► domain/ (luật nghiệp vụ thuần)
infrastructure/ (outbound adapter)   ──implements──► application/authorization.port.ts
                                       (IdentityAuthorizer | LocalAuthorizer)
messaging/ (outbound adapter: outbox → RabbitMQ)
events.module.ts = composition root (chọn adapter cụ thể)
```

Chiều phụ thuộc đã kiểm bằng import: `domain/event.ts` không import gì; `application` không import `api`; adapter phụ thuộc vào port chứ không ngược lại.

| Nguyên lý | Áp dụng | Ở đâu | Mức |
|---|---|---|---|
| **SRP** (SOLID §2) | Mỗi module một lý do thay đổi: luật nghiệp vụ, điều phối use case, dựng message, định dạng HTTP, validate input, đọc header là các file riêng. Đổi shape response chỉ sửa `presenters.ts`; đổi luật sửa event chỉ sửa `domain/event.ts`. | `domain/event.ts`, `application/events.service.ts`, `messaging/event-messages.ts`, `api/presenters.ts`, `api/queries.ts`, `api/headers.ts` | Đạt |
| **OCP** (§3) | Kiểm quyền qua Identity được thêm đúng theo cách đã dự tính: một class mới `IdentityAuthorizer` implement `Authorizer`, `events.module.ts` chọn adapter theo `EVENT_AUTHORIZER`; `EventsService` chỉ đổi cách dựng `ResourceRef` (thêm `organizationId`), không đổi luồng use case. Thêm loại message mới là thêm builder và route, worker không đổi. | `infrastructure/identity-authorizer.ts`, `events.module.ts`, `messaging/event-messages.ts` | Đạt |
| **LSP** (§4) | `IdentityAuthorizer` và `LocalAuthorizer` cùng một hợp đồng: resolve khi được phép, ném lỗi HTTP (403/502/503/504) khi không. Use case và test HTTP chạy y hệt với adapter nào. | `infrastructure/identity-authorizer.ts`, `infrastructure/local-authorizer.ts` | Đạt |
| **ISP** (§5) | Port nhỏ, chuyên biệt: `Authorizer` chỉ có `require()`; worker chỉ cần `Publisher {ready, ensure, publish, close}`; API không phụ thuộc gì của worker. | `authorization.port.ts`, `messaging/outbox.worker.ts` | Đạt |
| **DIP** (§6) | `EventsService` nhận `Authorizer` qua token `AUTHORIZER`, không `new` adapter; `IdentityAuthorizer` nhận `fetch` qua constructor nên test thay bằng fetch giả. Luật nghiệp vụ không biết Nest hay Prisma. | `application/events.service.ts`, `domain/event.ts` | **Một phần**: use case vẫn dùng trực tiếp Prisma client (`infrastructure/database.ts`) thay vì một `EventRepository` port. Đây là đánh đổi có chủ ý: transaction gộp event + outbox dễ đọc hơn, Prisma đã là lớp trừu tượng trên SQL. Nếu cần đổi DB, tách repository port là bước tiếp theo. |

Kiểm chứng SRP/DIP bằng test: `tests/event-domain.spec.ts` chạy luật nghiệp vụ không cần DB hay Nest; `tests/event-http.spec.ts` dựng app với DB giả **ném lỗi nếu bị chạm**, chứng minh validate và kiểm quyền xảy ra trước mọi truy vấn.

## 2. Đặc trưng Microservices (LN tr. 81)

| Đặc trưng | Hiện thực | Mức |
|---|---|---|
| Tổ chức theo năng lực nghiệp vụ / Bounded Context (tr. 81, 86) | Event Service chỉ sở hữu vòng đời sự kiện (DRAFT → PUBLISHED → CANCELLED). Loại vé, giữ chỗ, thanh toán thuộc Registration/Payment; frontend tab "Bán vé" vẫn gọi các service đó. | Đạt |
| Database per Service (tr. 88) | Chỉ kết nối `event_db`; `organization_id`, `created_by` là ID tham chiếu, không FK sang Identity (`prisma/schema.prisma`). Không service nào khác đọc `event_db`. | Đạt |
| Smart endpoints, dumb pipes (tr. 81) | Luật nằm trong service; RabbitMQ chỉ định tuyến topic `luma.event`, không biến đổi message. Worker gửi nguyên envelope đã lưu. | Đạt |
| Triển khai độc lập (tr. 81–82) | Image và profile Compose riêng (`event-migrate`, `event-service`, `event-worker`). Gateway vẫn chạy khi Event tắt (route event trả 502/503, Identity không ảnh hưởng). Identity tắt thì thao tác quản trị event trả 502, còn trang công khai vẫn 200 (đã thử). Migration forward-only, thêm cột (`correlation_id`) kiểu nullable. | Đạt |

## 3. Thách thức và mẫu xử lý (LN tr. 84–111)

| Vấn đề | Mẫu trong LN | Hiện thực | Mức |
|---|---|---|---|
| Nhất quán dữ liệu giữa service (tr. 86) | Eventual consistency, event-driven (tr. 103) | Đổi trạng thái và ghi `outbox_events` trong **một transaction cục bộ** (Transactional Outbox); `event-worker` đẩy lên RabbitMQ sau. Registration/Payment nhận `EventPublished`/`EventCancelled` để tự cập nhật, không có transaction phân tán. | Đạt |
| Saga, giao dịch bù trừ (tr. 92) | Choreography | Hủy event phát `EventCancelled`; theo catalog, Registration void vé, Payment hoàn tiền (phía consumer, ngoài phạm vi service này). | Đạt phía producer |
| Đặt tên sự kiện ở thì quá khứ (tr. 103) | `OrderCreated`, … | `EventPublished`, `EventUpdated`, `EventCancelled`. | Đạt |
| Pub/Sub qua broker (tr. 104) | Topic/exchange | Theo `docs/api/messaging.md`: exchange topic `luma.event`, routing key `event.<action>.v1`, queue `registration.event-snapshot` và `payment.event-cancelled` (DLX `luma.dead`), publisher confirm + `mandatory`, message persistent. | Đạt (topology chờ nhóm duyệt) |
| Lỗi khi phát message, DLQ (tr. 107) | Retry rồi DLQ | Worker retry có backoff + jitter, tối đa 20 lần rồi `PARKED` (đóng vai DLQ ở phía producer); envelope sai schema bị `PARKED` ngay, không gửi. | Đạt |
| Idempotency (tr. 46, 56) | POST không lũy đẳng → phải chống gửi trùng | Theo catalog §0 chỉ giữ chỗ vé dùng `Idempotency-Key`. Event chống trùng bằng ràng buộc tự nhiên: slug unique trong tổ chức (`409 SLUG_TAKEN`), publish/hủy là update có điều kiện theo trạng thái (lặp lại → `409`, không thêm outbox). `PATCH` dùng `If-Match` (optimistic concurrency). | Đạt |
| Truy vết phân tán (tr. 85) | Correlation ID | `X-Request-Id` sinh ở Gateway, chuyển xuống service, sang Identity khi kiểm quyền, sang các nguồn của composition, trả trong mọi lỗi (`request_id`); lưu vào `outbox_events.correlation_id` rồi thành `correlation_id` của message AMQP. | Đạt |
| Retry/Timeout/Circuit Breaker (tr. 45–46) | | Gateway và lời gọi Event → Identity đều có timeout (`UPSTREAM_TIMEOUT_MS`), trả 502/504 rõ ràng; kiểm quyền không retry (fail closed). Chưa có circuit breaker. | Một phần |
| API Gateway: routing, auth (tr. 107) | Single entry point | Gateway verify JWT, gắn `X-User-Id`, chặn header danh tính giả; route public không cần JWT. | Đạt |
| API Gateway: composition (tr. 108) | Gom nhiều service | `GET /api/public/events/{slug}/details` gọi Event rồi song song các nguồn còn lại, mỗi nguồn timeout riêng; nguồn lỗi thành `null` + `degraded_sources`, trang chi tiết vẫn hiện. `organization` chưa có nguồn (Identity thiếu API tra theo id), `availability` chờ Registration. | Một phần |
| Container/CI (tr. 112) | Docker | Dockerfile multi-stage, healthcheck `/readyz`, Compose profile. Chưa có pipeline CI cho event. | Một phần |

## 4. Nguyên lý SOA (LN tr. 11–14)

| Nguyên lý | Hiện thực | Mức |
|---|---|---|
| Standardized Service Contract | OpenAPI `shared/contracts/http/event.openapi.json` (0.3.0-draft), contract composition Gateway + JSON Schema message; Gateway projection sinh tự động và được kiểm (`npm run contracts:check`, `contracts:events`). | Đạt (chưa freeze) |
| Loose Coupling | Consumer chỉ phụ thuộc contract và message; payload đủ dữ liệu để không phải gọi ngược lại Event. | Đạt |
| Abstraction | Response public không lộ `created_by`, `version`, thời điểm nội bộ (`api/presenters.ts`). | Đạt |
| Autonomy | Có DB, migration, worker, vòng đời riêng. Kiểm quyền phụ thuộc Identity lúc chạy (chủ ý: một điểm chốt quyền cho toàn hệ thống); đọc công khai không phụ thuộc. | Một phần (có chủ ý) |
| Statelessness | Không giữ phiên trong service; mọi trạng thái ở DB, có thể chạy nhiều instance (worker dùng `FOR UPDATE SKIP LOCKED` + lease). | Đạt |
| Discoverability | Swagger Gateway `/docs` có route event; README + catalog. | Đạt |
| Composability | Event dùng được cho composition Gateway và saga hủy vé. | Đạt về thiết kế |

## 5. Bảo mật API (LN tr. 77, OWASP API Top 10)

- **Kiểm quyền theo đối tượng (BOLA)**: mọi use case gọi `Authorizer` với resource cụ thể (ORG, hoặc EVENT sau khi load event); `organization_id` gửi sang Identity lấy từ `event_db`, không từ body/query. Đã thử thật qua Gateway: owner tạo/publish được; user ngoài tổ chức nhận 403 cho tạo, xem, xem danh sách, publish. Fail-closed khi Identity sập (502) hoặc chậm (504), có test.
- **Mass assignment**: DTO whitelist + `forbidNonWhitelisted`; `status` không thể gán qua body (có test).
- **Giới hạn tài nguyên**: phân trang `limit` ≤ 100; rate limit per IP (event-service đặt 300/phút trong Compose vì mọi request qua Gateway chung một IP; Gateway đã giới hạn từng client).
- **Injection**: Prisma tham số hóa; tìm kiếm escape ký tự `%`, `_` (lỗi thật đã phát hiện bằng smoke test và sửa).

## 6. Kiểm chứng

| Lệnh | Kết quả 23/11/2026 |
|---|---|
| `npm run test:event` (Jest: domain, message + topology, gửi trùng, HTTP + D09, worker, Identity authorizer) | 39/39 (25/11) |
| `Git Bash: services/event-service/scripts/smoke.sh` (`EVENT_AUTHORIZER=local`, có `event-worker`) | 118/118 (25/11): thêm D09, `correlation_id`, bind `luma.event` |
| Thử tay qua Gateway với Identity thật (`EVENT_AUTHORIZER=identity`) | owner 201/200; người ngoài 403 ×4; Identity tắt → 502; composition 200 degraded, slug lạ 404 |
| `npm run contracts:check`, `npm run contracts:events` | PASS |
| `npm --prefix frontend test` | 48/48 (25/11) |

## 7. Còn thiếu và lý do

| Việc | Vì sao chưa làm ở đây |
|---|---|
| Adapter D09 phía Identity (`EventContextResolver` gọi HTTP) | Việc của Identity; provider phía Event đã có và có test. Contract vẫn DRAFT tới khi hai bên duyệt. |
| `TIME_LOCKED` theo `sold + reserved` | Cần số liệu từ Registration; hiện fail-closed (luôn khóa giờ sau publish). |
| `organization` trong composition, `organization_slug` ở danh sách công khai; `availability` thật | Cần Identity (tra tổ chức theo id) và Registration. Composition đã chạy, hai nguồn này đang báo degraded. |
| Giao diện sửa event | `docs/ui/05-organizer.md` xếp vào STRETCH và cấm gọi `PATCH /api/events` ở MUST; giữ đúng thiết kế frontend hiện tại. |
| Circuit breaker, CI pipeline cho event | Ngoài phạm vi service; nên làm chung toàn hệ thống. |

Mâu thuẫn timezone giữa `docs/ui/00 §6` và `05 §3.2` đã được main chốt (BR-FMT-08: cố định, không có ô chọn); form tạo event đã bỏ ô múi giờ.
