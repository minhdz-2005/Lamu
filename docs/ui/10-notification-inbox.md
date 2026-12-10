# 10. Hộp thư thông báo

**Route:** không có trang riêng — chuông gắn trên header của mọi màn có phiên · **Cần đăng nhập:** Bắt buộc · **Ưu tiên:** M5 Notification — 5.5 hướng B · **API:** `GET /api/users/me/notifications`, `POST /api/users/me/notifications/read`

Mục tiêu: người dùng thấy trong ứng dụng những thông báo mà Notification Service đã gửi qua email, mà không phải mở Mailpit. **Trạng thái: đã nối Gateway + Notification ở local.** Authority: [Gateway projection](../../shared/contracts/http/gateway.openapi.json) (các route Notification chiếu từ [gateway-notification.openapi.json](../../shared/contracts/http/gateway.openapi.json) 0.1.0-draft), hành vi chung ở [00](00-conventions.md). Chuông chỉ đọc hộp thư của chính mình; không có API nào cho client chọn user khác.

## 1. Layout

```text
+----------------------------------------------------------------+
| Lamu  Khám phá  Vé của tôi  Tổ chức        [🔔 3] [🌙] [Tên]     |
|                                        +----------------------+  |
|                                        | Thông báo   Chỉ chưa đọc |
|                                        | 4 thông báo, 3 chưa đọc |
|                                        | ● Đăng ký vé thành công |
|                                        |   Hội thảo · 20/12 …    |
|                                        |   09/12 14:22          |
|                                        | ○ Vé đã được phát       |
|                                        | [Đánh dấu tất cả đã đọc]|
|                                        +----------------------+  |
+----------------------------------------------------------------+
```

Panel đóng khi bấm ra ngoài hoặc Escape. Không poll: hộp thư tải một lần khi mount và tải lại mỗi lần mở/đóng panel, đổi bộ lọc hoặc sau khi đánh dấu đã đọc. Chưa đọc phân biệt bằng viền trái màu accent + dấu ●, không chỉ dựa màu. Mobile: panel rộng theo `calc(100vw - 32px)`.

| Component | Props | Ghi chú |
|---|---|---|
| `NotificationBell` | — | fetch, badge, panel, states |
| `notificationApi.fetchInbox` | `{status?, unreadOnly?, limit, offset}` | path `/users/me/notifications`, validator `validInbox` |
| `notificationApi.markAllRead` | — | POST không body, validator `validReadResult` |
| `SiteHeader` / `IdentityHeader` | `inbox` (slot) | chỉ phiên thật gắn chuông; fixture thiết kế không gọi API |

## 2. Trường và validate

| Field | Nguồn | Luật UI |
|---|---|---|
| `id` | UUID job | key danh sách; validator chặn nếu không phải UUID |
| `event_type` | `RegistrationConfirmed` \| `TicketIssued` \| `ReservationReleased` \| `BookingCancelled` | nhãn tiếng Việt; giá trị lạ không render khẩu hiệu bịa |
| `template_key` | Notification | chỉ dùng để đối chiếu với email, không hiển thị |
| `status` | `PENDING` \| `SENT` \| `FAILED` | trạng thái gửi email, khác với đã đọc |
| `read_at` | `string \| null` | null = chưa đọc; UI không tự ghi dấu đã đọc khi POST chưa 200 |
| `created_at` | RFC3339 | định dạng vi-VN/GMT+7 theo 00 §4 |
| `payload` | object mở | chỉ đọc trường thật: `event_title`, `event_starts_at`, `ticket_type_name`, `code`, `reason`, `cancelled_reason`, `total_amount` |
| Bộ lọc | `status`, `unread=1`, `limit`, `offset` | ngoài bốn key này proxy chặn 400 (`tests/identityTransport.test.ts`) |

Payload do Registration phát, Notification giữ nguyên; không có `event_slug` nên chuông **không** link tới trang sự kiện. Muốn link thì cần bổ sung field vào payload, không suy từ title.

## 3. Hành vi theo API

### 3.1 Đọc hộp thư

`GET /users/me/notifications?limit=10&offset=<đã tải>` với bearer của phiên. Gateway gắn `X-User-Id` từ claim `sub`; header `X-User-Id` client tự gửi bị Gateway loại trước khi chuyển tiếp. Access hết hạn thì coordinator refresh một lần rồi retry, cùng quy tắc với các route self khác. Response không hợp lệ (thiếu `total`, `unread`, item sai shape) coi như 502 `UPSTREAM_UNAVAILABLE` theo 00 §3, không hiển thị một nửa danh sách.

### 3.2 Đánh dấu đã đọc

`POST /users/me/notifications/read` không body, không `Idempotency-Key` (route không nằm trong `IDEMPOTENT_WRITES`). 200 trả `{marked_read, unread: 0}` → refetch để lấy `read_at` thật từ server. Failed POST giữ nguyên badge, hiện lỗi và nút Thử lại; không tự xóa badge trên client.

### 3.3 Lỗi

| Tình huống | API | UI |
|---|---|---|
| Không token / token sai | 401 UNAUTHENTICATED | chuông không hiển thị gì thêm; coordinator đưa về đăng nhập theo 00 |
| Notification chưa cấu hình ở Gateway | 503 SERVICE_UNAVAILABLE | “Không tải được thông báo”, không ẩn lỗi |
| Query lạ (`?page=1`) | 400 từ proxy, hoặc 400 VALIDATION_FAILED từ Notification | câu lỗi tiếng Việt + Thử lại |
| Upstream chết | 502/504 | giữ danh sách đã tải, không thay bằng rỗng |

## 4. State màn hình

| State | Khi nào | Nội dung |
|---|---|---|
| Loading | request đầu | “Đang tải…” + danh sách rỗng, không skeleton cả header |
| Empty | 200, `items=[]` | “Chưa có thông báo nào…” |
| Error | 4xx/5xx/network | câu lỗi + Thử lại |
| Lọc chưa đọc | `unread=1` | đếm theo `total` của bộ lọc, badge vẫn lấy theo `unread` của response |
| Đang đánh dấu | POST chờ | khóa nút, nhãn “Đang đánh dấu…” |

## 5. Edge cases phải xử lý

| Case | Xử lý |
|---|---|
| Job cũ có `recipient_email` nhưng `recipient_user_id` rỗng | không xuất hiện ở chuông (chỉ `GET /internal/notifications` thấy); báo cáo ghi rõ là dữ liệu tiền-5.5 |
| Hai tab cùng mở hộp thư | mỗi tab refetch khi mở; đánh dấu đã đọc ở tab A làm tab B còn badge tới lần tải lại — chấp nhận, không có push |
| Mở panel khi request trước đang bay | `seq` chặn response cũ ghi đè danh sách mới |
| Trang vượt biên (`offset` > total) | `items=[]`, `total` vẫn đúng, ẩn nút Xem thêm |
| Logout giữa chừng | response trễ không được render vào phiên mới (generation check của `request`) |
| Người dùng không có sự kiện nào | badge 0, panel vẫn mở với empty state |

## 6. Checklist nghiệm thu

- [ ] Đăng ký vé miễn phí → chuông tăng số chưa đọc; nội dung khớp email trong Mailpit cùng `event_title`.
- [ ] Người dùng B không thấy thông báo của A (đo bằng hai phiên, cùng DB).
- [ ] Không token → 401; token của user khác không đọc được hộp thư của A.
- [ ] `unread=1` chỉ trả bản ghi chưa đọc; sau “Đánh dấu tất cả đã đọc” badge về 0 và `read_at` có giá trị.
- [ ] Phân trang `limit`/`offset` không tạo mục trùng và `total` không đổi khi đang xem.
- [ ] Query key ngoài allowlist bị chặn ngay ở proxy; không có request nào tới Gateway.
- [ ] Chuông ẩn khi chưa đăng nhập; màn fixture thiết kế không phát sinh request.
- [ ] Theme sáng/tối, mobile, Escape và bấm ra ngoài hoạt động như 00 §6/§7.

Backend evidence: `services/notification-service/tests/smoke-test.mjs` (401 + filter + read) và `tests/user-notifications.spec.ts` (Gateway gắn `X-User-Id`, client không tự chọn inbox, 503 khi thiếu `NOTIFICATION_URL`).
