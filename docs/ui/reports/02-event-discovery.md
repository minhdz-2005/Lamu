# Báo cáo test tay — 02 Tìm sự kiện

Test trên `npm run dev` + mock gateway, ngày 02/11/2026. Seed khởi động chỉ có 3 event công khai (2 PUBLISHED + 1 CANCELLED, DRAFT bị ẩn) nên vài mục phân trang đánh dấu "chưa test". Con số dưới đây lấy từ store vừa restart — mock sống trong RAM, tạo thêm event bằng tay sẽ làm đổi số card.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| `/events` không tham số → list mặc định, đếm khớp `total` | đạt | "Kết quả: 3 sự kiện", 3 card, `total = 3`; DRAFT không xuất hiện |
| Gõ `q=` → sau 300 ms một request, URL thành `/events?q=` | đạt | `q=summit` → 1 card, URL `/events?q=summit` |
| Bấm Lùi trình duyệt → về bộ lọc và trang cũ | chưa test | URL là nguồn state (`router.replace`) nên lùi đúng lý thuyết, chưa đi tay |
| Đổi `pageSize` 50 → `offset` trang 2 = 50, không nhân đôi card | chưa test | seed < 20 nên `Pager` chưa hiện (`total <= pageSize`) |
| Lọc không có kết quả → Empty + "Xóa bộ lọc" chạy đúng | đạt | `?q=zzz` → "Chưa tìm thấy sự kiện nào khớp bộ lọc."; bấm nút → `q` rỗng, URL `/events`, 3 card |
| Chip lọc ngày một chạm → `?from=` đúng, không cần mở ô date | đạt | redesign 02/11: "Mọi ngày" (bỏ `from`), "Từ hôm nay" (`from=hôm nay`), "Sau 7 ngày" (`from=+7 ngày`); chip đang chọn sáng nền, URL và kết quả đổi ngay một click |
| Tắt service → ErrorState + Thử lại | chưa test | mock cùng process; nhánh lỗi 5xx/network đã code-review, cần Gateway thật |
| Gõ nhanh 5 ký tự → chỉ response mới nhất render | đạt (một phần) | có `requestSeq` chặn response cũ; chưa đo được vì mock trả lời < 100 ms |
| 37 event → "Trang 1 / 2", trang 2 có 17 card | chưa test | seed 3 event, cần seed lớn hơn hoặc tạo thêm event qua trang 05 |
| Không card nào gọi `/public/events/{slug}/details` | đạt | Network chỉ có `GET /api/public/events?...` |

Ghi chú hiển thị: card chỉ dùng 4 field API list trả (`title`, `starts_at`, `slug`, `organization_slug`); event CANCELLED vẫn hiện trong list vì catalog `GET /public/events` không chốt bộ lọc trạng thái — trạng thái thật do trang 03 quyết định (02 §6).

Redesign 02/11: card thêm dải accent trên đỉnh và dòng "Xem chi tiết →" (chỉ là CTA, không phải field mới); nút submit đổi nhãn "Lọc" → "Áp dụng" và nút "Xóa bộ lọc" chỉ hiện khi đang có bộ lọc.

## Lượt 08/12/2026 — real mode, Gateway + Event thật

Cùng bối cảnh với [01-auth](01-auth.md): build `NEXT_PUBLIC_AUTH_MODE=real`, `npx next start -p 3100`, request đi qua Next proxy → Gateway. Provider là PostgreSQL/Event thật, không có fixture.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| `/events` trên bản real → list mặc định, đếm khớp `total` | đạt | `GET /api/identity/public/events?limit=20&offset=0 200`, payload `total = 15`, 15 item (đo lại 09/12 qua chính proxy đó) |
| Gõ `q=` → một request, URL thành `/events?q=` | đạt | nhập "Probe Edit" + Enter → đúng một request `GET /api/identity/public/events?limit=20&offset=0&q=Probe+Edit 200`, danh sách còn các card khớp |
| Chip lọc ngày một chạm | đạt | "Mọi ngày" `pressed="true"`, "Từ hôm nay"/"Sau 7 ngày" `pressed="false"` |
| Card không gọi `/public/events/{slug}/details` | đạt | ở màn list chỉ có request `public/events`; request `details` chỉ xuất hiện sau khi bấm vào card |
| Field list trả về | ghi nhận | item chỉ có `id, slug, title, starts_at, organization_id` — không có `status`, khớp ghi chú 02 §6 ở trên |
| Bấm Lùi trình duyệt → về bộ lọc và trang cũ | NOT RUN | |
| Đổi `pageSize` 50 → `offset` trang 2, không nhân đôi card | NOT RUN | dataset công khai thật mới 15 event, chưa quá một trang |
| Lọc không có kết quả → Empty + "Xóa bộ lọc" | NOT RUN (lượt real) | chỉ có record mock 02/11 |
| Event `CANCELLED`/`DRAFT` trong list | NOT RUN (lượt real) | chưa dựng được event DRAFT/CANCELLED riêng để đối chiếu trong lượt này |
| Tắt service → ErrorState + Thử lại | NOT RUN | chưa chủ động tắt Event; một lần `GET /organizations/{org}/events?limit=100 504` tình huống khác, xem [05-organizer](05-organizer.md) |
| Gõ nhanh 5 ký tự → chỉ response mới nhất render | NOT RUN (lượt real) | request qua Gateway chậm hơn mock nên về lý thuyết dễ thấy hơn, nhưng lượt này chỉ gõ một lần rồi Enter |
