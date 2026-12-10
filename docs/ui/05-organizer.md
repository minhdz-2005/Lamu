# 05. Trang organizer tối giản

**Route:** `/organizer` · **Cần đăng nhập:** Bắt buộc + có membership trong tổ chức · **Ưu tiên:** 5 · **API:** `GET /api/users/me`, `POST /api/organizations`, `POST /api/events`, `GET /api/organizations/{orgId}/events`, `GET /api/events/{id}`, `PATCH /api/events/{id}`, `POST /api/events/{id}/publish`, `POST /api/events/{id}/cancel`, `POST /api/events/{id}/ticket-types`, `PATCH /api/ticket-types/{id}`, `GET /api/events/{id}/availability`, `GET /api/events/{id}/tickets`, `POST /api/tickets/check-in`

Mục tiêu: đủ để tự chứng minh đường thẳng đứng demo — tạo event, mở bán, thêm loại vé, rồi đứng ở cửa check-in khách. Một trang, ba tab, không có sidebar quản trị.

Đã mở từ bản này: sửa event (`PATCH /api/events/{id}`, §3.5) và sửa loại vé (`PATCH /api/ticket-types/{id}`, §4.3). Vẫn là STRETCH: quản lý thành viên/role, dashboard số liệu, QR. Hai PATCH phải theo đúng luật khóa mà service áp — UI không được tự nới; xem §3.5 cho slug/giờ và §4.3 cho capacity.

## 1. Guard và chọn tổ chức

```text
GET /api/users/me -> memberships[]
   memberships: [{organization_id, name, slug, roles[]}]   (shape chốt ở catalog §1)
  rỗng            -> Tab 0: form "Tạo tổ chức" (bắt buộc trước khi làm gì khác)
  có 1            -> auto-select org đó
  có nhiều         -> dropdown "Tổ chức" ở header trang, lưu lựa chọn vào sessionStorage
```

| Thành phần | Quyền cần | Nếu thiếu |
|---|---|---|
| Xem tab Sự kiện của tổ chức | `event.read` **cấp tổ chức** — ở MUST chỉ `OWNER` và `ADMIN` có (kiến trúc §3.1.1) | Ẩn tab. Không có membership nào trong org → "Bạn chưa là thành viên tổ chức nào."; có membership nhưng chỉ `SPEAKER` → "Bạn không có quyền xem lịch sự kiện của tổ chức." |
| Tạo event | `event.create` | Nút "Tạo event" disabled + tooltip "Bạn cần quyền tạo event." Server vẫn 403 → banner đỏ |
| Publish / cancel | `event.publish` / `event.cancel` | từng nút ẩn theo vai trò, không ẩn cả tab |
| Thêm loại vé | `event.update` | panel loại vé disabled |
| Check-in | `ticket.checkin` | tab Check-in chỉ hiện khi có quyền; chủ tọa demo dùng tài khoản OWNER/ADMIN |

Identity là nguồn quyền duy nhất; frontend suy từ `memberships[].roles[]` trả về ở `GET /api/users/me` và **luôn** xử lý 403 như một nhánh bình thường.

## 2. Layout

```text
+------------------------------------------------+
| Tổ chức: [Luma Studio ▾]        [Tạo tổ chức mới]|
| [ Sự kiện của tôi ] [ Bán vé ] [ Check-in ]     |
+---------------- TAB 1: SỰ KIỆN -----------------+
|  [+ Tạo event]                                  |
|  | TITLE        | slug        | status  | hành động |
|  | TECH CONF    | tech-conf   | DRAFT   | [Publish] [Hủy] |
|  | VUI FEST     | vui-fest    |PUBLISHED| [Bán vé]  [Hủy] |
|  | OLD MEET     | old-meet    |CANCELLED| —         |
+------------------------------------------------+
+---------------- TAB 2: BÁN VÉ ------------------+
|  Event: [TECH CONF ▾]                           |
|  | Loại vé  | Giá VND  | Capacity | Đã bán/giữ | còn | Mở bán |
|  | Early    | 150000   |   100    |  40 / 5    |  55 | 20/11  |
|  | Free     | 0        |    50    |   0 / 0    |  50 | 20/11  |
|  [+ Thêm loại vé]  -> form inline (tên, giá, capacity, sales_start, sales_end)
+------------------------------------------------+
+-------------- TAB 3: CHECK-IN ------------------+
|  Event: [TECH CONF ▾]    Đã vào: 40 / 41        |
|  Mã vé: [ LUMA-7F3A-91C4________ ] [Check-in]   |
|  (kết quả current in ra: xanh "Hợp lệ - Early"  |
|   hoặc đỏ "Đã check-in lúc 18:04")              |
|  | code            | loại vé | trạng thái | giờ vào |
|  | LUMA-7F3A-91C4  | Early   | USED       | 18:04   |
|  | LUMA-1B22-CD09  | Early   | ISSUED     |   —     |
+------------------------------------------------+
```

## 3. Tab 1 — Sự kiện của tôi

### 3.1 Danh sách

```text
GET /api/organizations/{orgId}/events?status=&from=&to=&limit=&offset=
200 -> {"items": [{id, title, slug, status, starts_at}], "total": n}   (shape chốt ở catalog §0 + §2)
```

| Cột | Hiển thị |
|---|---|
| title | link sang `/events/{slug}` **chỉ khi** `status = PUBLISHED`. `DRAFT` hiển thị text thường (API public trả 404 cho DRAFT); `CANCELLED` cũng text thường — API vẫn trả 200 (catalog §2) nhưng trang 03 chỉ hiện banner hủy nên không có lý do dẫn khách tới đó |
| slug | monospace, chữ nhỏ |
| status | badge: DRAFT xám, PUBLISHED xanh, CANCELLED đỏ |
| starts_at | `14:30 · 01/12/2026` (00 §6) |
| hành động | `PUBLISHED` → [Sửa] [Bán vé] [Hủy]; `DRAFT` → [Sửa] [Publish] [Hủy]; `CANCELLED` → không có nút. [Sửa] cần quyền `event.update` (§3.5) |

Lọc `status` (dropdown All/DRAFT/PUBLISHED/CANCELLED) phản ánh vào `?tab=events&status=`. Sắp xếp mặc định `starts_at` tăng dần do UI sort client-side trên `items` đã lấy (API không guarantee thứ tự ở MUST). Trang này gọi một phát `limit=100&offset=0` (mức tối đa catalog §0) và không phân trang; org có quá 100 event thì thuộc STRETCH, ghi rõ trong báo cáo demo.

### 3.2 Form tạo event (modal)

| Field | Gửi | Luật UI | Lỗi |
|---|---|---|---|
| `title` | `title` | bắt buộc, ≤ 120 ký tự | `VALIDATION_FAILED` |
| `slug` | `slug` | auto từ title (lowercase, bỏ dấu, `-`), khớp regex 00 §10; sửa tay thì ngừng auto | `SLUG_TAKEN` → "Đường dẫn (slug) này đã tồn tại trong tổ chức." |
| `description` | `description` | bắt buộc, ≤ 2000, có counter | — |
| `starts_at` | `starts_at` | `datetime-local`, không quá 2 năm sau | `ends_at > starts_at` check client |
| `ends_at` | `ends_at` | phải sau `starts_at` | báo dưới field, không gửi request |
| `timezone` | `timezone` | **Không có field chọn timezone ở MUST.** Form không hiện ô nào, khi gửi dán `timezone: "Asia/Ho_Chi_Minh"` cố định theo 00 §6. `starts_at`/`ends_at` gửi kèm offset `+07:00` | — |
| `venue` | `venue: {name, address}` | 2 ô text, không bắt buộc; gửi object `{}` nếu cả hai rỗng | — |

```text
POST /api/events  body {organization_id, title, slug, description, starts_at, ends_at, timezone, venue}
200 -> {event_id, version}
```

Thành công → toast "Đã tạo bản nháp.", đóng modal, refetch danh sách, event mới ở `DRAFT` và **tự mở Tab 2 "Bán vé" cho event đó** (bước tiếp theo hiển nhiên nhất, đỡ một lượt click khi demo).

Không phát event nào khi tạo DRAFT (kiến trúc §3.2) nên UI không có trạng thái "đang thông báo".

### 3.3 Publish

| Bước | Nội dung |
|---|---|
| 1 | Confirm dialog: "Public event sẽ hiển thị cho mọi người và bắt đầu nhận giữ chỗ." |
| 2 | Nếu event đó chưa có loại vé nào (`GET /api/events/{id}/availability` rỗng hoặc 409) → cảnh báo vàng trong dialog: "Chưa có loại vé. Khách vào sẽ thấy Hết vé cho tới khi bạn thêm vé." Vẫn cho publish — API không chặn. |
| 3 | `POST /api/events/{id}/publish` → `{status: "PUBLISHED"}` |
| 4 | Refetch danh sách; badge đổi PUBLISHED; hiện link công khai copy được `/events/{slug}` |

`409` (đã publish rồi / trạng thái không hợp lệ) → toast + refetch để đồng bộ badge.

### 3.4 Hủy event

```text
POST /api/events/{id}/cancel  body {reason}   (reason bắt buộc, ≤ 300 ký tự)
```

Dialog hủy nêu hậu quả bằng ba dòng cố định, vì đây là hành động khó hoàn tác nhất trong demo:

```text
1. Khách đã giữ chỗ sẽ mất chỗ, vé đã bán thành VOIDED.
2. Payment sẽ tự hoàn 100% các giao dịch SUCCESS (quyết định 7).
3. Notification gửi email "BookingCancelled" tới từng người có vé.
```

Thành công → badge CANCELLED, hết sạch nút hành động của event đó.

### 3.5 Sửa event

Bảng §3.1 lấy `items` từ danh sách — danh sách **không có** `version`, nên modal sửa phải đọc detail trước:

```text
GET /api/events/{id}  -> {id, title, slug, description, starts_at, ends_at, venue, status, version}
PATCH /api/events/{id}  headers {If-Match: <version>}  body {chỉ các field thay đổi}
200 -> {event_id, version: <version + 1>}
```

| Trạng thái | Field sửa được | Field khóa |
|---|---|---|
| `DRAFT` | title, slug, description, starts_at, ends_at, venue | — |
| `PUBLISHED` | title, description, venue | slug → `409 CONFLICT`; giờ → `409 TIME_LOCKED` |
| `CANCELLED` | không có nút sửa (read-only) | — |

Luật UI:

- Mở modal là `GET /api/events/{id}` một lần; lúc đang tải hiện "Đang tải dữ liệu event…", lỗi tải hiện `ErrorBanner` chứ không mở form rỗng.
- Event đã PUBLISHED: ô slug và hai ô giờ `readOnly`, kèm banner vàng "Event đã publish nên slug và giờ tổ chức bị khoá; chỉ sửa được tiêu đề, mô tả, địa điểm." Field khóa không gửi trong body — gửi thừa là tự rước 409.
- Body chỉ gồm field thực sự khác giá trị vừa tải (`JSON.stringify` so theo từng field); không có gì khác → toast "Không có thay đổi để lưu.", không gửi request. Service cũng chấp nhận request rỗng bằng 200 giữ nguyên `version`, nhưng gửi ít hơn thì đỡ một lần `EventUpdated`.
- `starts_at`/`ends_at` hiển thị theo `datetime-local`, gửi lại dạng RFC3339 offset `+07:00` như §3.2.
- Nút "Lưu thay đổi" đổi thành "Đang lưu..." khi gửi và "Chờ N giây" khi bị `Retry-After` (§3.3 dùng cùng hook `useRetryAfter`).

| Lỗi | UI |
|---|---|
| `400 VALIDATION_FAILED` | báo dưới field theo `message`; thiếu `If-Match` cũng rơi vào đây |
| `409 CONFLICT` | `version` đã lệch (tab khác sửa trước, hoặc slug trùng sau khi sửa slug) → toast + refetch danh sách và đóng modal để mở lại với version mới |
| `409 SLUG_TAKEN` | báo dưới field slug, giữ modal để sửa tiếp |
| `409 TIME_LOCKED` | ô giờ đã khóa nên chỉ xảy ra khi tab khác publish giữa chừng → refetch, banner |
| `403 FORBIDDEN` | banner; đáng lẽ nút đã ẩn vì thiếu `event.update` |
| `404 NOT_FOUND` | banner + refetch danh sách (event không còn tồn tại) |

`PATCH /events/{id}` là route allowlist trong real mode (`src/lib/authMode.ts`), và `src/lib/identityProxy.ts` chuyển tiếp `If-Match` lên Gateway. Sự kiện sửa thành công ở trạng thái PUBLISHED phát `event.updated.v1` sang Registration để cập nhật snapshot — UI không cần chờ, chỉ refetch danh sách.

## 4. Tab 2 — Bán vé

### 4.1 Danh mục

```text
GET /api/events/{eventId}/availability
200 -> [{ticket_type_id, name, price, currency, capacity, sold, reserved, available,
         sales_open, sales_start, sales_end, status}]      (mảng thô, không có items/total — catalog §0)
409 -> event chưa PUBLISHED -> panel hiện "Publish event trước khi mở bán." + nút tới Tab 1
404 -> event_id không còn tồn tại (tab khác vừa đổi chọn) -> refetch danh sách Tab 1, quay về Tab 1
```

| Cột | Nguồn | Ghi chú |
|---|---|---|
| Loại vé | `name` | — |
| Giá | `price` + `currency` | format 00 §6; `"0.00"` → "Miễn phí" + badge nhỏ "xác nhận ngay, không qua thanh toán" |
| Capacity | `capacity` | — |
| Đã bán / đang giữ | `sold` / `reserved` | số liệu thật, không suy đoán |
| Còn lại | `available` | ≤ 10 → chữ đỏ |
| Cửa bán | `sales_open`, `sales_start`, `sales_end` nằm sẵn trong `availability` | badge "Đang mở" / "Chưa mở" / "Đã đóng" |
| Trạng thái loại vé | `status` trong `availability` | `ACTIVE` / `CLOSED` |
| Hành động | — | [Sửa] khi có `event.update` (§4.3); không có quyền thì hiện `—` |

### 4.2 Thêm loại vé (form inline, không modal)

| Field | Gửi | Luật |
|---|---|---|
| `name` | string, bắt buộc, ≤ 60 | — |
| `price` | ô số nguyên VND → gửi `String(value)` + `.00`, `currency: "VND"` | để trống hoặc 0 = vé miễn phí; hiện chú thích "Miễn phí: khách nhận vé ngay khi giữ chỗ" |
| `capacity` | int ≥ 1, ≤ 100000 | — |
| `sales_start`, `sales_end` | `datetime-local`, `sales_end > sales_start` | bắt buộc; mặc định điền `now` → `starts_at` của event |

```text
POST /api/events/{eventId}/ticket-types  body {name, price, currency, capacity, sales_start, sales_end}
200 -> {ticket_type_id}
```

| Lỗi | UI |
|---|---|
| `409` event chưa PUBLISHED | panel đã chặn, nếu vẫn gặp (race với tab khác) → banner + refetch availability |
| `400 VALIDATION_FAILED` | báo dưới field theo `message` |
| `403 FORBIDDEN` | banner + disable form tới khi đổi event |

Thành công → thêm dòng vào bảng, focus lại ô `name` của form trống để nhập loại kế tiếp (demo hay cần 2-3 loại).

### 4.3 Đổi capacity/giá sau khi mở bán

Nút [Sửa] ở mỗi dòng bảng §4.1 mở modal `Sửa loại vé <name>` — nguồn field là chính dòng `availability` đang hiển thị, không cần GET thêm:

```text
PATCH /api/ticket-types/{ticket_type_id}  body {chỉ các field thay đổi}
200 -> {"status": "OK"}
```

| Field | Gửi | Luật UI | Luật server |
|---|---|---|---|
| `price` | chuỗi `"150000.00"` (ô số nguyên VND + `.00`) | regex `^\d{1,10}$`; để trống = 0 = miễn phí | `^\d{1,10}(\.\d{1,2})?$` |
| `capacity` | int | 1–100000, và **không nhỏ hơn giá trị hiện tại** → "Capacity chỉ được tăng (hiện tại N)." | BR-INV-06: giảm capacity → `409 CONFLICT` |
| `sales_start`, `sales_end` | RFC3339 offset `+07:00` | bắt buộc, `sales_end > sales_start` (UI so hai ô đang hiển thị) | server merge với giá trị cũ rồi mới kiểm tra |
| `status` | select `ACTIVE` / `CLOSED` | — | `400` nếu giá trị khác |

Luật UI:

- Banner đầu modal nêu số đã bán/đang giữ (`Đã bán {sold} / đang giữ {reserved}`) để người bán hiểu vì sao capacity chỉ tăng.
- Body chỉ gồm field thực sự khác dòng đang hiển thị; không có gì khác → toast "Không có thay đổi để lưu.", không gửi request. Endpoint này **không** cần `Idempotency-Key` (catalog §0) và không có `If-Match` — trùng/nghịch được chặn bằng ràng buộc tự nhiên.
- `useRetryAfter` như §3.5: nút thành "Chờ N giây" khi server trả `Retry-After`.
- Thành công → refetch `GET /api/events/{id}/availability` rồi đóng modal; bảng phải hiện capacity/`available` mới, không cộng trừ client-side.

| Lỗi | UI |
|---|---|
| `409 CONFLICT` | capacity giảm hoặc event đổi trạng thái giữa chừng → banner + refetch availability |
| `400 VALIDATION_FAILED` | báo dưới field theo `message` |
| `403 FORBIDDEN` | banner + disable form tới khi đổi event |
| `404 NOT_FOUND` | banner + refetch (loại vé đã bị gỡ) |

## 5. Tab 3 — Check-in

| Thành phần | Chi tiết |
|---|---|
| Chọn event | chỉ event `PUBLISHED` hoặc `CANCELLED` (CANCELLED để đối chiếu, vé đều `VOIDED`) |
| Ô mã | `input` monospace, uppercase hóa khi gõ, trim; Enter = bấm nút |
| Nút | "Check-in" → `POST /api/tickets/check-in` body `{code}` |
| Bảng vé | `GET /api/events/{eventId}/tickets?status=&limit=50&offset=0` → `{"items": [{ticket_id, code, ticket_type_name, status, checked_in_at}], "total": n}` |
| Bộ đếm | "Đã vào: {used} / {tổng}". `{tổng}` = `total` của `?limit=1&offset=0`; `{used}` = `total` của `?status=USED&limit=1&offset=0`. Hai request nhẹ, không đếm từ `items` đang render (trang chỉ mang 50 dòng). Refresh 15 giây khi tab đang mở (00 §7) |

### 5.1 Kết quả check-in (panel kết quả ngay dưới ô mã)

| API | Panel | Âm thanh |
|---|---|---|
| `200 {status: "USED", checked_in_at}` | xanh: "Hợp lệ · <ticket_type_name> · vào lúc <checked_in_at>" (giờ địa phương, `formatTime`) | beep OK (tùy chọn, có toggle) |
| `409 ALREADY_CHECKED_IN` | đỏ: "Mã vé này đã được check-in." — bản in copy chung trong `src/lib/errors.ts`, **không** in `message` của API; lần vào trước đã có ở cột GIỜ VÀO của bảng sau refetch | beep lỗi |
| `409 TICKET_VOIDED` | cam: "Vé đã bị hủy vì sự kiện bị hủy." | beep lỗi |
| `404 NOT_FOUND` | đỏ: "Không tìm thấy vé. Hãy kiểm tra lại mã vé." (copy riêng của `CheckInTab.tsx`, không dùng copy chung) | beep lỗi |
| `403 FORBIDDEN` | đỏ: "Tài khoản không được phép thực hiện yêu cầu này." + ẩn tab sau refetch | — |

Panel không hiển thị `error.message` từ upstream: `ApiException.displayMessage` chỉ lấy chuỗi trong `FALLBACK` theo `code` (00 §3), nên mã nào cũng có đúng một câu tiếng Việt ổn định. `ALREADY_CHECKED_IN` vì thế không kèm timestamp trong câu kết quả — Registration có gửi `"Mã vé đã được check-in lúc 2026-12-08T16:48:29Z."` (đo 08/12/2026) nhưng đó là UTC thô, không qua `formatTime`, và đã có sẵn ở cột GIỜ VÀO.

Sau mỗi lần 200: refetch bảng vé một lần (không chờ 15 giây), scroll dòng vé tương ứng lên đầu bảng, giữ focus trong ô mã để quét mã liền mạch.

### 5.2 Quy tắc nhập liệu bàn check-in

| Luật | Lý do |
|---|---|
| Không auto-submit khi đủ 14 ký tự | mã vé dài bao nhiêu không phải hợp đồng UI |
| Không gửi mã rỗng / chỉ khoảng trắng | tránh 404 vô nghĩa |
| Hai lần gửi cùng mã trong 800 ms | chặn client-side, chỉ hiện kết quả của request đầu |
| Bảng hiển thị mã đầy đủ, không che | nhân viên cần đối chiếu với vé khách đọc |
| Không lưu danh sách đã check-in vào localStorage | dữ liệu quyền nhạy cảm, source of truth là server |

## 6. State màn hình (đủ 4 đường theo 00 §4)

| Khu | Loading | Empty | Error | Success |
|---|---|---|---|---|
| Guard org | skeleton header trang | "Bạn chưa là thành viên tổ chức nào" + form tạo org (§1) | 401 → auth; 5xx → Thử lại | dropdown org |
| Tab 1 list | 4 skeleton dòng | "Chưa có event. Bấm Tạo event." + nút mở modal | banner + Thử lại | bảng |
| Tab 2 | skeleton bảng vé | "Chưa có loại vé" + form mở sẵn | `409` chưa publish → hướng dẫn publish | bảng + counter |
| Tab 3 | skeleton bảng | "Event này chưa có vé nào" (capacity 0 hoặc chưa ai mua) | 403/5xx theo §5.1 | bảng + đếm |

## 7. Edge cases

| Case | Xử lý |
|---|---|
| `POST /organizations` fail `SLUG_TAKEN` | báo dưới field slug của form tạo tổ chức, focus lại ô slug |
| User có membership nhưng role `SPEAKER` (chức danh cấp event, không có `event.read` cấp org) | `GET /api/organizations/{orgId}/events` trả 403 → ẩn cả ba tab, trang hiện "Bạn không có quyền xem lịch sự kiện của tổ chức." + nút "Xem vé của tôi". Đây là hành vi đúng theo bảng role §3.1.1, không phải bug. Team nào muốn cho speaker đọc lịch thì thêm `event.read` vào role SPEAKER trong migration seed của Identity — một dòng, không đổi API |
| Publish xong nhưng `event_snapshot` phía Registration chưa cập nhật (eventual, vài giây) | Link `/events/{slug}` có thể 404 trong vài giây → 03 hiện ErrorState "thử lại"; tab 1 hiện note "Event vừa publish, trang công khai có thể chậm vài giây." |
| Hai organizer cùng tạo slug giống nhau | kẻ thắng 200, kẻ thua `SLUG_TAKEN` → UI giữ form để sửa |
| Thêm loại vé `price = 0` | badge "Miễn phí" trong bảng; khi khách mua, 03 §4 nhánh A confirm ngay — mô tả đúng trong tooltip của badge |
| Check-in mã của event khác event đang chọn | 200 bình thường (API tra theo mã); UI thêm dòng phụ "Lưu ý: mã này thuộc event `event_title`" — hai field `event_id`, `event_title` có sẵn trong response check-in, không cần gọi thêm API |
| Bảng vé lớn (> 200 dòng) | phân trang bằng `limit`/`offset` với nút "Xem tiếp", không virtualize |
| Đang mở form loại vé thì event bị tab khác cancel | submit gặp 409/403 → refetch, đóng form, banner "Event đã bị hủy." |

## 8. Checklist nghiệm thu

- [ ] Tài khoản mới, chưa có org → vào `/organizer` gặp form tạo tổ chức; tạo xong dropdown hiện org.
- [ ] Tạo event DRAFT → tự nhảy sang Tab 2 cho event đó; bảng vé báo "Publish event trước khi mở bán."
- [ ] Publish khi chưa có loại vé → dialog có cảnh báo vàng, publish vẫn thành công, badge đổi PUBLISHED.
- [ ] Thêm loại vé miễn phí + loại vé 150.000 ₫ → bảng hiện đúng "Miễn phí" và format tiền.
- [ ] Copy link công khai từ Tab 1, mở ở tab ẩn danh → thấy trang 03, số `available` khớp.
- [ ] Chạy đủ đường thẳng đứng: mua vé 0 ₫ → `/me/tickets` có mã → dán mã vào Tab 3 → "Hợp lệ", đếm "Đã vào" tăng 1.
- [ ] Check-in lại cùng mã → đỏ "đã check-in lúc ...", bảng không nhân đôi dòng.
- [ ] Mã sai → đỏ "Mã vé không tồn tại", form không mất focus.
- [ ] Hủy event có khách đã mua → dialog 3 dòng, xác nhận xong badge CANCELLED, `/me/tickets` phía khách chuyển nhãn "Sự kiện đã hủy".
- [ ] Đăng nhập bằng tài khoản SPEAKER → cả ba tab ẩn, hiện câu "không có quyền xem lịch sự kiện của tổ chức" (§7); cố gửi `POST /api/events` bằng devtools vẫn nhận 403 và banner đỏ hiện đúng.
- [ ] Sửa event DRAFT: đổi title + slug → 200, badge giữ nguyên `DRAFT`, danh sách hiện slug mới; copy link công khai theo slug mới.
- [ ] Sửa event PUBLISHED: ô slug và giờ `readOnly` + banner vàng; đổi title → 200, `version` tăng 1 (kiểm `GET /api/events/{id}` sau khi lưu); mở modal khác bấm lưu tiếp → `409 CONFLICT` rồi refetch, không ghi đè bản sửa trước.
- [ ] Không sửa gì mà bấm Lưu → toast "Không có thay đổi để lưu.", network panel không có request nào.
- [ ] Sửa loại vé: tăng capacity → 200, bảng hiện `available` mới; thử giảm capacity → UI chặn trước bằng "Capacity chỉ được tăng (hiện tại N)."; đóng cửa bán bằng `status=CLOSED` → màn 03 hết nút đặt vé.
- [ ] Ghi kết quả test vào `docs/ui/reports/05-organizer.md`.
