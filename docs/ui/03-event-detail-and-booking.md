# 03. Chi tiết sự kiện và đặt vé

**Route:** `/events/[slug]` · **Cần đăng nhập:** chỉ khi bấm Giữ chỗ · **Ưu tiên:** 3 · **API:** `GET /api/public/events/{slug}/details`, `POST /api/events/{eventId}/reservations`, `GET /api/reservations/{reservationId}`, `DELETE /api/reservations/{reservationId}` (mock/manual), `POST /api/payments/checkout`, `POST /api/payments/cancel` (SePay)

Mục tiêu: một trang trả lời đủ "event này là gì, còn vé không, lấy vé thế nào" và dẫn user tới kết quả cuối cùng (có `ticket.code`) mà không phải sang trang khác.

## 1. Layout

```text
+---------------------------+  +----------------------+
|  BREADCRUMB Sự kiện / ...  |  |                      |
|  TITLE (h1)                |  |  PANEL GIỮ CHỠ       |
|  14:30 · 01/12/2026 (GMT+7)|  |  (sticky, 360px)     |
|  [venue icon] Nhà A, Q1    |  |                      |
|  -------------------------  |  |  Loại vé             |
|  MÔ TẢ (rich text thường)   |  |  [ ] Early  150.000₫ |
|  -------------------------  |  |      còn 55   [-][2][+]
|  BAN TỔ CHỨC                |  |  [ ] Regular 300.000₫|
|  Luma Studio  (ghép slug)   |  |      còn 20   [-][0][+]
|                             |  |  ------------------- |
|                             |  |  Tổng: 300.000 ₫     |
|                             |  |  [      Giữ chỗ     ]|
|                             |  |  còn 09:41 (khi HELD)|
+---------------------------+  +----------------------+
```

| Component           | Props                                                                  | Ghi chú                                                                   |
| ------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `EventDetailPage`   | `slug` (từ route)                                                      | sở hữu `data`, `booking`, `reservation`                                   |
| `EventHero`         | `event`                                                                | title, ngày giờ, venue, badge trạng thái                                  |
| `EventDescription`  | `description`                                                          | render text thường + xuống dòng; **không** render HTML từ API (chống XSS) |
| `OrganizerCard`     | `organization`                                                         | tên + slug; link `/events?q=<slug>`                                       |
| `BookingPanel`      | `availability[]`, `onReserve`, `cart`, `reservation`, `disabledReason` | toàn bộ logic giữ chỗ                                                     |
| `TicketTypeRow`     | `item`, `qty`, `onQtyChange`                                           | checkbox/số lượng                                                         |
| `ReservationStatus` | `reservation`                                                          | HELD / CONFIRMED / RELEASED + countdown + link vé                         |

Bản code đang tách khu phải thành **hai card** — card trên là danh mục loại vé (luôn còn để mua lượt kế), card dưới là trạng thái `cart / held / success / failed` (xem [reports/03](reports/03-event-detail-and-booking.md)). Wireframe trên mô tả một panel sticky gộp; chọn kiểu nào là quyết định trình bày của người làm màn hình, **hợp đồng API và các luật ở §3–§6 không đổi**.

## 2. Load trang

`GET /api/public/events/{slug}/details` một lần, không gọi `GET /public/events/{slug}` riêng (composition đã gộp `event` + `organization` + `availability`; shape và `degraded_sources` xem catalog §6).

| Key              | Quyết định                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------- |
| `event.id`       | dùng làm `{eventId}` khi giữ chỗ; **không** dùng slug trong đường dẫn reservation                        |
| `event.status`   | `PUBLISHED` → cho giữ chỗ; `CANCELLED` → banner đỏ + panel disabled; khác → coi như not found            |
| `availability[]` | nguồn duy nhất của tên loại vé, giá, số còn, `sales_open`, `sales_start`/`sales_end` và `status` loại vé |
| `organization`   | khu "Ban tổ chức"; lỗi → hiện "Thông tin ban tổ chức tạm không tải được"                                 |
| Refresh          | refetch khi tab quay lại focus và dữ liệu cũ hơn 15 giây; giữ nguyên `cart` đã chọn                      |

## 3. Panel giữ chỗ — luật hiển thị

| Điều kiện                              | Panel                                                                                                      | Nút chính                                                                                             |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Chưa login                             | hiện đầy đủ giá và số còn                                                                                  | "Giữ chỗ" → redirect `/auth?next=/events/<slug>`                                                      |
| `event.status = CANCELLED`             | mờ, input disabled                                                                                         | banner "Sự kiện đã bị hủy. Bạn đã giữ chỗ/đã mua sẽ được hoàn tiền tự động." (quyết định 7 kiến trúc) |
| `sales_open = false` mọi loại vé       | hiện giá nhưng không chọn được                                                                             | "Chưa/đã đóng bán" + lý do theo `sales_start`/`sales_end` của loại gần nhất                           |
| `available = 0` mọi loại               | hiện "Hết vé"                                                                                              | disabled, gợi ý "Xem sự kiện khác" link `/events`                                                     |
| `degraded_sources` chứa `availability` | khu vé trống                                                                                               | banner vàng + nút "Tải lại kho vé" (refetch composition)                                              |
| Bình thường                            | chọn số lượng 1..10 mỗi loại, tổng tiền nhân từ `price` × qty **do API tính lại khi giữ chỗ**; UI chỉ nháp | "Giữ chỗ" enabled khi `Σ qty ≥ 1`                                                                     |

Số lượng: `[-] [n] [+]`, clamp `0..min(10, available)`; gõ trực tiếp ngoài khoảng thì clamp ngay khi blur. `available` hiển thị "còn 55"; `≤ 10` thì chữ đỏ + badge "Sắp hết".

## 4. Flow giữ chỗ

```text
bấm Giữ chỗ
  -> sinh idempotency key 1 lần cho phiên bấm (00 §5)
  -> POST /api/events/{eventId}/reservations
       header Idempotency-Key: <uuid>
       body {items: [{ticket_type_id, quantity}]}   (chỉ loại qty > 0)
  -> response:
     A) có registration_id + tickets[]  => VÉ MIỄN PHÍ, xong (quyết định 2)
     B) có reservation_id + status HELD => VÉ CÓ PHÍ, sang §5
```

| Kết quả                                                                  | Hành động UI                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A: `{registration_id, tickets[]}`                                        | Panel đổi sang **Success**: danh sách vé (`code`, tên loại vé), nút "Xem vé của tôi" → `/me/tickets`, "Tải vé" (in/PDF trình duyệt). Không còn countdown.                                                                                                                                                                                               |
| B: `{reservation_id, status:"HELD", expires_at, total_amount, currency}` | Panel đổi sang **Chờ thanh toán**, countdown từ `expires_at` và poll §5. Mock chạy tự động; SePay có nút mở checkout QR qua Gateway. Nút phụ "Hủy giữ chỗ": mock/manual → DELETE Registration; SePay → xác nhận rồi POST /api/payments/cancel trước/sau checkout, không fallback DELETE. Định dạng tiền dùng `currency` từ response, không hardcode VND |
| `409 SOLD_OUT`                                                           | toast + banner đỏ trong panel, refetch composition để cập nhật `available`, reset `cart` về qty không vượt số còn                                                                                                                                                                                                                                       |
| `409 SALES_CLOSED`                                                       | panel về trạng thái "đã đóng bán" (§3), không retry                                                                                                                                                                                                                                                                                                     |
| `400 VALIDATION_FAILED`                                                  | báo trong panel, không tự retry                                                                                                                                                                                                                                                                                                                         |
| `401 UNAUTHENTICATED`                                                    | 00 §2: thử refresh; fail → `/auth?next=/events/<slug>`                                                                                                                                                                                                                                                                                                  |
| `404 NOT_FOUND`                                                          | trang "Sự kiện không tồn tại" + nút về `/events`                                                                                                                                                                                                                                                                                                        |
| `502 / network`                                                          | giữ nguyên cart, hiện "Chưa gửi được yêu cầu, thử lại" + **dùng lại key cũ** khi bấm Thử lại                                                                                                                                                                                                                                                            |

Cấm: không gọi trực tiếp Payment hoặc route internal; lệnh checkout/hủy SePay chỉ qua Gateway đã duyệt, không gọi `POST /api/reservations/{id}/confirm` (endpoint nội bộ, saga tự confirm), không bấm "Thanh toán" giả.

### Chuẩn bị checkout SePay (13/12/2026)

Luồng chuẩn bị checkout chỉ tự thử lại khi nhận HTTP 404, với tối đa 6 lần gửi. Các khoảng chờ lần lượt là 500, 1000, 2000, 3000 và 4000 ms, tổng cộng 10,5 giây. Ngân sách 12 giây bao gồm các lệnh POST và khoảng chờ, nên mạng chậm có thể khiến luồng dừng trước lần gửi thứ 6. Khi hết lượt hoặc hết thời gian, người dùng có thể thử lại với cùng giữ chỗ; không tạo giữ chỗ mới hoặc chuyển sang DELETE.

Nút Thử lại sau khi hết lượt hoặc hết ngân sách và đường khôi phục chuyển trang đều đọc GET mới của cùng giữ chỗ trước khi cho phép chuẩn bị checkout tiếp. GET này dùng timeout 10 giây hiện có của API client và nằm ngoài ngân sách 12 giây của helper. Lỗi mạng hoặc form không hợp lệ chỉ hiển thị BookingError; nút thanh toán thông thường có thể bắt đầu lượt chuẩn bị mới mà không qua bước GET dành riêng cho nút Thử lại. Với HTTP 409, luồng đọc lại giữ chỗ bằng GET trong cùng khóa thao tác. Mỗi POST vẫn được backend kiểm tra trạng thái `PENDING` và xử lý invoice theo cơ chế idempotent. Cơ chế làm mới phiên đăng nhập của API client được giữ nguyên và xử lý riêng; giới hạn readiness không có nghĩa là mọi HTTP 401 chỉ dẫn đến một request.

Sau khi gửi form, luồng giữ khóa chặn thao tác đồng thời và hiển thị “Đang mở SePay”. Sau 5 giây, nếu trang vẫn mở, người dùng có thể chọn khôi phục bằng GET mới trước khi thử lại; khi quay về từ BFCache, sự kiện `pageshow` cũng kích hoạt GET để khôi phục. Khi GET xác nhận trạng thái cuối (`CONFIRMED` hoặc `RELEASED`), checkout bị vô hiệu hóa trước khi chờ tải vé. Đồng hồ hết hạn phía client chỉ dừng checkout, không tự chuyển giữ chỗ sang `RELEASED` hoặc xóa con trỏ phục hồi. Luồng hủy vẫn giữ cơ chế thử lại 3 lần, với tổng khoảng chờ 900 ms.

Nút thanh toán hỗ trợ giữ chỗ `HELD` có `payment_status` là `PENDING` hoặc `null`. Vùng `aria-live="polite"` thông báo tiến độ chuẩn bị, lần thử và khoảng chờ; sau khi gửi form, thông báo chuyển thành “Đang mở SePay”. Trong khi chuẩn bị hoặc chờ chuyển trang, thao tác thanh toán và hủy giữ chỗ bị chặn để tránh chạy đồng thời. Hết lượt thử, request lỗi hoặc form trả về muộn không phải là bằng chứng thanh toán thành công hay giữ chỗ đã được giải phóng. Khi GET đã xác nhận trạng thái cuối nhưng vé vẫn đang tải, không được mở thêm checkout.

## 5. Chờ kết quả thanh toán mock (vé có phí)

```text
mỗi 2000ms: GET /api/reservations/{reservationId}
  -> {status, expires_at, items[], total_amount, payment_status}
```

| `status`                          | `payment_status`   | UI                                                                                                                                      | Dừng poll |
| --------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `HELD`                            | `PENDING`          | "Đang chờ kết quả thanh toán…" + progress bar chậm + countdown                                                                          | chưa      |
| `HELD`                            | `null`             | "Đang chuẩn bị giao dịch…" (Payment chưa tiêu message)                                                                                  | chưa      |
| `CONFIRMED`                       | `SUCCEEDED`        | **Success** (§4A): gọi tiếp `GET /api/users/me/tickets`, lọc theo `event_id` để lấy `code`                                              | có        |
| `RELEASED`                        | `FAILED`           | "Thanh toán thất bại, chỗ đã được giải phóng." + nút "Thử lại" (giữ cart, **key mới** vì là giao dịch mới)                              | có        |
| `RELEASED`                        | `SUCCEEDED`/`null` | "Hết thời gian giữ chỗ." + nút "Chọn vé lại"                                                                                            | có        |
| quá `expires_at` + 10s vẫn `HELD` | —                  | "Chờ lâu bất thường" + nút "Kiểm tra lại"; tiếp tục poll đến khi server chốt hoặc rời trang, không tự suy ra RELEASED từ đồng hồ client | chưa      |

`payment_status` do Registration cập nhật khi tiêu event, UI **không** gọi Payment để hỏi (00 §1).

## 6. Hủy và rời trang

| Tình huống                                                           | Xử lý                                                                                                                                                                                                            |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bấm "Hủy giữ chỗ" (mock/manual)                                      | `DELETE /api/reservations/{id}` → `{status:"RELEASED"}` → panel về cart, toast "Đã hủy giữ chỗ." Nếu API 409 (đã confirm) → refetch reservation và hiển thị Success                                              |
| Hủy giữ chỗ SePay                                                    | Xác nhận → POST /api/payments/cancel. 200/202 chỉ là thông báo; GET reservation mới chốt RELEASED/CONFIRMED. 404 retry tối đa ba lần, 409/502/timeout vẫn đọc lại, không DELETE; dùng chung flight với checkout. |
| Quay lại/reload cùng tab trong SePay                                 | Khôi phục ID theo generation phiên+slug+event; GET owner-scoped lấy trạng thái/tiền/items, kiểm event binding; chưa rõ thì chặn hold mới. Xóa con trỏ khi terminal, không tin URL.                               |
| Rời route khi đang `HELD`                                            | Dừng poll và loại phản hồi đến muộn; không confirm hộ. Worker xử lý hạn theo server. Trong SePay, con trỏ ID giữ chỗ vẫn còn trong cùng tab/phiên để quay lại đọc trạng thái.                                    |
| Quay lại `/events/{slug}` khi chưa biết reservation cũ (mock/manual) | KHÔNG có endpoint "liệt kê reservation của tôi" ở MUST → panel về cart bình thường. Ghi rõ trong báo cáo demo: user bấm giữ chỗ lại, key mới, quota cũ sẽ tự nhả khi hết hạn                                     |
| Hai tab cùng giữ chỗ trên một event                                  | Hai `reservation_id` độc lập, cả hai poll bình thường; không cần lock phía UI                                                                                                                                    |

## 7. State màn hình

| State      | Trigger                                                        | Nội dung                                                               |
| ---------- | -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Loading    | request composition đầu                                        | skeleton hero + skeleton panel                                         |
| Empty/404  | `404`, slug sai, `status != PUBLISHED` và không phải CANCELLED | trang "Không tìm thấy sự kiện" + link `/events`                        |
| Error      | 5xx/network                                                    | ErrorState + Thử lại                                                   |
| Degraded   | `degraded: true`                                               | nội dung vẫn hiện; khu thiếu nguồn → empty riêng + banner vàng theo §3 |
| Cart       | `Σ qty > 0`                                                    | panel hiện tổng tạm tính                                               |
| Submitting | đang POST reservation                                          | nút "Đang giữ chỗ...", disable toàn panel, **giữ idempotency key**     |
| Held       | §4B                                                            | countdown + poll                                                       |
| Success    | §4A hoặc `CONFIRMED`                                           | vé + `code` + link `/me/tickets`                                       |
| Failed     | `RELEASED`                                                     | theo bảng §5                                                           |

## 8. Edge cases

| Case                                                                                  | Xử lý                                                                                    |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `available` tụt về 0 trong lúc user đang chọn                                         | khi POST → `SOLD_OUT` (UI không tự chặn sớm, vì quota thật ở server)                     |
| User chọn 2 loại, 1 loại hết vé                                                       | server fail toàn bộ reservation → banner ghi rõ loại nào không còn, refetch availability |
| `total_amount = "0.00"` nhưng API trả `HELD` (server bug / chưa đồng bộ quyết định 2) | UI vẫn poll bình thường; ghi issue — **không** tự đổi trạng thái phía client             |
| `venue` là object rỗng `{}`                                                           | khu venue hiện "Địa điểm đang cập nhật"                                                  |
| `ends_at < starts_at` (seed lỗi)                                                      | hiển thị cả hai, badge cảnh báo trong trang, không crash                                 |
| Đổi slug khi đang ở trang (click link event khác ở "sự kiện tương tự")                | reset `cart`, `reservation`, dừng poll cũ trước khi start poll mới                       |
| `sales_start` tương lai                                                               | panel hiện "Mở bán lúc 09:00 20/11/2026", đếm ngược tới `sales_start`, nút disabled      |
| User gửi form 2 lần rất nhanh                                                         | node thứ hai chặn bằng `submitting` + cùng key → server trả lại kết quả cũ (idempotent)  |

## 9. Checklist nghiệm thu

- [ ] Event miễn phí: bấm Giữ chỗ → **một request** → thấy `code` vé ngay, không có countdown, Payment không bị gọi.
- [ ] Event có phí: bấm Giữ chỗ → `HELD` + countdown < 10 giây → sau `PAYMENT_MOCK_DELAY_SECONDS` thì tự đổi sang Success khi poll thấy `CONFIRMED`.
- [ ] Hủy giữa chừng: `DELETE` → panel về cart, số `available` tăng lại sau refetch.
- [ ] Chạy 2 tab demo capacity nhỏ (ví dụ còn 1): một tab Success, tab kia `SOLD_OUT`, không tab nào hiện vé âm.
- [ ] Bấm Giữ chỗ khi chưa login → vào `/auth?next=/events/<slug>` → login xong quay lại, cart vẫn còn.
- [ ] Tắt Payment service → reservation ở `HELD` tới hạn, poll hết `expires_at` + 10s thì hiện "Chờ lâu bất thường", không treo vô hạn.
- [ ] Tắt Registration service → composition `degraded: true`, hero + ban tổ chức vẫn hiện, khu vé empty + nút Tải lại.
- [ ] `POST` fail mạng → bấm Thử lại dùng **cùng** Idempotency-Key (verify: server không tạo reservation thứ hai).
- [ ] Event `CANCELLED` → banner hủy, panel disabled, không gửi được reservation.
- [ ] Không có request nào tới `/internal/...` (kiểm bằng Network tab lúc demo).
- [ ] Ghi kết quả test vào `docs/ui/reports/03-event-detail-and-booking.md`.
