# Báo cáo test tay — 05 Organizer tối giản

Test trên `npm run dev` + mock gateway, ngày 02/11/2026. Tài khoản: `demo@luma.dev` (OWNER), `speaker@luma.dev` (SPEAKER), `khachmoi@luma.dev` (tài khoản mới tạo giữa lượt test).

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Tài khoản chưa có org → gặp form tạo tổ chức; tạo xong dropdown hiện org | đạt | `khachmoi@luma.dev` → "Bạn chưa là thành viên tổ chức nào." → tạo "Xep Hang Thinh" → dropdown `Xep Hang Thinh · OWNER`, ba tab hiện ra |
| Tạo event DRAFT → tự nhảy sang Tab 2; bảng vé báo "Publish event trước khi mở bán." | đạt | URL `/organizer?tab=sell&event=<id>`, form loại vé khóa, nút "Về tab Sự kiện" |
| Publish khi chưa có loại vé → dialog có cảnh báo vàng, publish vẫn thành công, badge đổi PUBLISHED | đạt | dialog: "Chưa có loại vé. Khách vào sẽ thấy Hết vé…" → 200 → link công khai + note `event_snapshot`; bảng đổi "PUBLISHED · Đang mở" |
| Thêm loại vé miễn phí + loại 150.000 ₫ → bảng hiện đúng "Miễn phí" và format tiền | đạt | thêm trên event mới: "Miễn phí · không qua thanh toán" và "250.000 ₫"; `sales_end < sales_start` bị chặn ngay tại field, không gửi request |
| Copy link công khai, mở tab ẩn danh → thấy trang 03, số `available` khớp | đạt | organizer báo `Vào sớm 30 / Vé chính 100`; trang `/events/dem-nhac-thu-bay` hiện "còn 30" và "còn 100" |
| Đường thẳng đứng: mua vé 0 ₫ → `/me/tickets` có mã → dán mã vào Tab 3 → "Hợp lệ", đếm "Đã vào" tăng | đạt | `LUMA-5922-1184` → "Hợp lệ · Vào sớm · vào lúc 00:51 · 02/11/2026", 0 → 1/4 |
| Check-in lại cùng mã → đỏ "đã check-in lúc …", bảng không nhân đôi dòng | đạt | "Mã vé đã được check-in lúc 00:50 · 02/11/2026." — mock in giờ địa phương; bảng vẫn 4 dòng |
| Mã sai → đỏ "Mã vé không tồn tại", form không mất focus | đạt | ô `code` giữ focus sau mọi lần; input tự uppercase |
| Hủy event có khách → dialog 3 dòng, badge CANCELLED, phía khách chuyển nhãn "vé đã hủy" | đạt | reason bắt buộc (rỗng → lỗi field); `/me/tickets` của khách: 4 card "Vé đã hủy" |
| Tài khoản SPEAKER → không bấm được nút ghi; gửi request vẫn 403 | đạt | Tab "Bán vé" disabled, tab Check-in ẩn, "+ Tạo event" disabled kèm tooltip "Bạn cần quyền tạo event.", banner "Bạn chỉ có quyền xem…"; deep link `?tab=sell` bị đá về tab Sự kiện, link "Bán vé" trong bảng cũng ẩn |
| Không có request nào tới `PATCH /api/events/...` hay `PATCH /api/ticket-types/...` | đạt (02/11) | **Mục này hết hiệu lực 08/12/2026** — xem ghi chú cuối file. Tại thời điểm test: grep `src/features` không còn lời gọi PATCH/PUT nào; Network log trong suốt lượt test chỉ có các endpoint catalog |
| Ghi kết quả vào báo cáo | đạt | file này |

Đã chạy thêm ngoài checklist: check-in mã thuộc event khác ("Lưu ý: mã này thuộc event Đêm nhạc Thứ Bảy, khác event đang chọn." — lấy từ `event_id`/`event_title` trong response), vé `VOIDED` của event đã hủy → banner cam + bảng 4 dòng VOIDED, ô mã gửi hai lần trong 800 ms bị chặn client-side, `?limit=50&offset=` + "Xem tiếp" (chưa có >50 vé để bấm thật).

Ghi chú lệch tài liệu:
- 05 §3.1 nói lọc `status` qua `?status=`; bản code lấy **toàn bộ** event của org một lần rồi lọc client-side, vì Tab 2 và Tab 3 cần nhìn thấy cả event `DRAFT`/`CANCELLED` từ cùng một nguồn. URL vẫn ghi `?tab=events&status=` như tài liệu.
- 05 §5.1: nhãn "Miễn phí" trong bảng được đổi thành "không qua thanh toán" để khỏi lặp lại đúng chữ "Miễn phí" mà `formatMoney` đã in ra; tooltip vẫn là câu đầy đủ.
- `PATCH /api/ticket-types/{id}` (05 §4.3) tồn tại trong catalog nhưng không màn hình nào gọi — demo muốn đổi giá/capacity thì tạo loại vé mới. *(Hết hiệu lực 08/12/2026, xem ghi chú cuối file.)*

Redesign 02/11: tiêu đề trang đổi thành "Bàn tổ chức" kèm sub nêu tên org đang chọn; header CTA "Bán vé" trỏ thẳng `/organizer?tab=sell` (một click từ mọi trang tới bàn bán). Deep link `?tab=sell` vẫn bị đá về tab `events` khi role không có `event.update` — đã test lại với `speaker@luma.dev` trước redesign, hành vi không đổi.

## Ghi chú 08/12/2026 — hai luồng sửa đã mở

`PATCH /api/events/{id}` (§3.5) và `PATCH /api/ticket-types/{id}` (§4.3) đã có UI: nút **Sửa** ở bảng event và bảng loại vé, modal diff field, gửi `If-Match: <version>` cho event. Luật khóa lấy từ service: PUBLISHED khóa slug (`409 CONFLICT`) và giờ (`409 TIME_LOCKED`), capacity chỉ tăng (`409 CONFLICT`), nên hai dòng checklist/ghi chú ở trên không còn mô tả bản nữa — giữ nguyên vì chúng là kết quả lượt test 02/11.

Hai luồng này đã nghiệm thu bằng browser trên bản real — kết quả ở mục "Lượt 08/12/2026" dưới đây. Tại thời điểm viết đoạn ghi chú này, bằng chứng mới chỉ có `npm test` trong `frontend` (nay 55/55, gồm `tests/contractDrift.test.ts` kiểm mọi call site `PATCH /events/{uuid}` đi qua allowlist và `PATCH /ticket-types/{uuid}` không bị chặn).

## Lượt 08/12/2026 — real mode, Event + Registration + Gateway thật

Cùng bối cảnh với [01-auth](01-auth.md). Bảng dưới chỉ ghi các mục đo trên bản real; các dòng 02/11 ở trên giữ nguyên. Tổ chức: `0d5cde61-6da1-43c9-be43-2ffb388a2b0f` (`probe-org-dec08`), event `3fe2cfb1-…` (`probe-edit-mxewomnr`), loại vé `075cccf4-…`.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Bấm "Sửa" ở bảng event | đạt | modal mở kèm `GET /api/identity/events/3fe2cfb1-… 200` — bản real phải lấy detail trước vì row list không có `version` để làm `If-Match` |
| Field khóa sau publish | đạt | `slug`, `starts_at`, `ends_at` `readOnly: true`; `title` sửa được; modal nêu "Event đã publish nên slug và giờ tổ chức bị khoá; chỉ sửa được tiêu đề, mô tả, địa điểm." |
| Bấm "Lưu thay đổi" khi chưa sửa gì | đạt | **0 request** gửi đi, toast "Không có thay đổi để lưu." đọc được ở cả 6 mốc 0/300/600/900/1200/1500 ms |
| Đổi tiêu đề → `PATCH` | đạt | `PATCH /api/identity/events/3fe2cfb1-… 200` + refetch `GET /organizations/0d5cde61-…/events?limit=100 200`, toast "Đã lưu thay đổi.", modal đóng, bảng hiện title mới |
| Slug/giờ bị server khóa (`409 CONFLICT`, `409 TIME_LOCKED`) | NOT RUN trên browser | UI không cho sửa hai field đó; luật đã đo bằng request thẳng qua proxy: slug → 409 CONFLICT, đổi giờ → 409 TIME_LOCKED, title/venue → 200, publish bump `version` 2 → 3 |
| optimistic lock: hai tab cùng mở một event | đạt | tab B `PATCH 200` trước; tab A giữ `If-Match` cũ → `PATCH … 409` + refetch list + toast "Trạng thái đã thay đổi, tải lại dữ liệu.", modal đóng |
| Tạo loại vé trên event PUBLISHED | đạt | `POST /api/identity/events/3fe2cfb1-…/ticket-types 200` + `GET …/availability 200`, toast "Đã thêm loại vé." — trước khi sửa `apiClient` chính là request này trả `401 UNAUTHENTICATED` |
| Modal sửa loại vé | đạt | "Đã bán 0 / đang giữ 0. Capacity chỉ tăng được, không giảm."; giờ chú thích "Giờ theo Asia/Ho_Chi_Minh (UTC+07:00)." |
| Giảm capacity | đạt (chặn client-side) | điền 20 khi hiện tại 30 → lỗi field "Capacity chỉ được tăng (hiện tại 30).", **0 request** gửi đi |
| Tăng capacity 30 → 45 kèm đổi giá | đạt | `PATCH /api/identity/ticket-types/075cccf4-… 200` + refetch availability, toast "Đã cập nhật loại vé.", bảng "250.000 ₫ \| 45 \| 0 / 0 \| 45" |
| Đổi trạng thái ACTIVE → CLOSED rồi mở lại, giá về 0 | đạt | hai lần `PATCH … 200`; bảng đổi "Chưa mở/đóng bán" rồi "Miễn phí · không qua thanh toán \| Đang mở" |
| Check-in vé thật | đạt | `POST /api/identity/tickets/check-in 200` + `GET …/tickets?limit=50&offset=0 200` + `GET …/tickets?status=USED&limit=1 200`; "Đã vào: 0 / 1" → dòng "LUMA-B30D-5691 \| Ve demo mien phi \| USED · đã vào \| 23:48 · 08/12/2026" |
| Check-in lại cùng mã | đạt | panel báo "Mã vé này đã được check-in." — đây là copy `FALLBACK[ALREADY_USED]`, không phải message upstream (Registration trả kèm timestamp UTC gốc) |
| Badge "không qua thanh toán" | đạt | `Miễn phí<span class="badge badge-success">…` — khoảng trắng nằm ngoài nền badge sau sửa `SellTab` |
| Sửa event DRAFT: đổi slug → 200, danh sách hiện slug mới | NOT RUN (lượt real) | event đo trên browser đã ở PUBLISHED nên slug khóa; luồng HTTP qua proxy chỉ đổi title/venue |
| SPEAKER → không ghi được (403) | NOT RUN (lượt real) | cần tài khoản role thấp trên Identity thật; record 02/11 vẫn là mock |
| 429 Retry-After khóa form | NOT RUN (lượt real) | logic `retryAfter.ts` đã đổi (429 luôn khóa, 409 chỉ khi có header) và có test, chưa bắn lại từ browser |
| Hủy event, publish khi chưa có vé | NOT RUN (lượt real) | đã đo mock 02/11; lượt này chỉ sửa/publish qua luồng HTTP |

Ghi chú vận hành đo được trong lượt:

- `GET /api/identity/organizations/0d5cde61-…/events?limit=100` trả **504 một lần** giữa lượt; reload cùng call trả 200, ba lần probe liên tiếp sau đó 200 trong 51–290 ms. Đây là timeout upstream khi Gateway/Event vừa được compose dựng lại, không phải hành vi ổn định của UI — nhưng vì bảng rỗng và ErrorState phân nhánh theo `eventsError`, cần dựng lại có chủ đích mới kết luận được UI hiện gì khi 504.
- Selector tổ chức liệt kê 3 mục cùng nhãn "Probe Org Dec08 · OWNER" (3 org thật, trùng tên, id khác nhau) — hệ quả của script probe chạy nhiều lần, không phải lỗi UI; nhưng nhãn chỉ có `tên · role` nên người dùng không phân biệt được khi trùng tên.
- `npm run typecheck` sạch, `npm test` **55/55** (gồm `tests/contractDrift.test.ts` call-site allowlist + query keys + error copy, `tests/mode.test.ts` F04 giữ bearer trên write trùng path public, `tests/identityTransport.test.ts` bảng route theo method).

## Lượt 09/12/2026 — nốt còn lại của 5.1/5.2 trên browser

Cùng môi trường lượt 08/12 (build `NEXT_PUBLIC_AUTH_MODE=real`, `next start -p 3100`, proxy → Gateway `:8080`). Tổ chức `562b5e75-…`, event DRAFT `53bdf48a-…` tạo qua UI ở lượt trước. Bảng dưới chỉ ghi những gì đo ngày 09/12; các dòng 08/12 ở trên giữ nguyên.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Sửa event **DRAFT**: đổi slug → 200, danh sách hiện slug mới | đạt | `PATCH /api/identity/events/53bdf48a-… 200` + refetch `GET …/organizations/562b5e75-…/events?limit=100 200`; row đổi thành `p5-draft-a-dec09-v2`; mở modal lần nữa, `GET /events/53bdf48a-… 200` và ô Slug đã là giá trị mới (xác nhận upstream lưu, không chỉ đổi client) |
| `409` khi slug trùng, đo từ UI | đạt | đặt slug DRAFT = `gate-show-20261208181320` → `PATCH … 409`; modal giữ nguyên form đã nhập, lỗi chạy cả hai đường: banner `Đường dẫn (slug) này đã tồn tại.` + field error (`aria-invalid="true"`, `describedby="slug-error"`); bảng vẫn `p5-draft-a-dec09-v2` |
| `409 CONFLICT` (slug khóa sau publish) và `409 TIME_LOCKED` (giờ khóa sau publish) | vẫn NOT RUN trên browser | event PUBLISHED đặt `readOnly` cho `slug`/`starts_at`/`ends_at` nên UI không có đường nào gửi hai field đó; chỉ còn cách đo request thẳng qua proxy (đã ghi ở lượt 08/12) |
| Nhánh lỗi khi modal tải detail | đạt | `GET /api/identity/events/53bdf48a-… 504` → modal hiện `Yêu cầu quá thời gian. Kết quả có thể đã được xử lý; hãy kiểm tra trước khi thử lại.` + nút `Thử lại`, `Lưu thay đổi` vẫn `disabled` (không thể gửi khi chưa có `version`) |
| Nhánh lỗi khi PATCH 504 (write có thể đã commit) | đạt | `PATCH … 504` → banner timeout, form giữ giá trị, modal không đóng; bảng list refetch vẫn `p5-draft-a-dec09-v2` ⇒ lần 504 đó **không** đổi slug, đúng tinh thần "kiểm tra trước khi thử lại" |
| "Thử lại" trong modal sửa event | **đã sửa**, đạt | xem mục lỗi bên dưới |
| SPEAKER → 403, 429 Retry-After khóa form, Hủy event, Publish khi chưa có vé | NOT RUN (lượt 09/12) | không đo lại hôm nay; bản 08/12 của các dòng này vẫn còn nguyên |

Lỗi tìm được và đã sửa — `frontend/src/features/organizer/EventsTab.tsx`:

- `ErrorBanner` trong `EditEventModal` nối `onRetry={() => void submit()}`, nhưng `submit()` return ngay khi `!form || !detail`. Nghĩa là khi tải detail thất bại, nút "Thử lại" **không gửi request nào** (đo: total request 16 → 16 sau hai lần bấm).
- Sửa: thêm state `attempt`, effect tải detail chạy lại theo `[event.id, attempt]` và clear `failure` khi bắt đầu; `onRetry` bây giờ rẽ nhánh — đã có `detail` thì gửi lại PATCH, chưa có thì nạp lại detail.
- Xác nhận bằng browser trên bản build lại: bấm "Thử lại" khi `event-service` đang dừng → `GET /events/53bdf48a-… 504` **mới** được gửi (16 → 17 → 18); start lại container rồi bấm tiếp → `GET … 200` và form hiện đủ field. Đây là lý do lượt này tạm dừng `lumasoa-event-service-1` (chỉ container API, không đụng db/worker) rồi `docker start` lại, healthy sau 14 giây.
- `npx tsc --noEmit` sạch, `npm test` **56/56** sau sửa.

Ghi chú thêm đo được trong lượt:

- Modal mở từ row bắt buộc phải `GET /events/{id}` trước vì row list không có `version` để làm `If-Match` — mỗi lần mở là một cơ hội ăn 504 cold; hành vi này giải thích vì sao nhánh lỗi tải detail hay gặp hơn nhánh lỗi ghi.
- `GET /api/events/{id}/availability` trả mảng top-level (`[{ticket_type_id, …}]`), không phải object có `ticket_types`.
- Chuông thông báo đổi hành vi trong cùng lượt (`POST …/notifications/read` 201 → 200): xem [10-notification-inbox.md](10-notification-inbox.md).
