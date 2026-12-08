# Báo cáo test tay — 03 Chi tiết sự kiện & giữ chỗ

Test trên `npm run dev` + mock gateway, ngày 02/11/2026. Cấu hình mock: `PAYMENT_DELAY_SECONDS = 5`, `HOLD_SECONDS = 120`, poll reservation 2000 ms.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Event miễn phí: một request → thấy `code` ngay, không countdown | đạt | `soa-open-talk` → chỉ `POST /events/{id}/reservations`, panel "Bạn đã có vé" + `LUMA-2E1F-95A2` |
| Event có phí: `HELD` + countdown → tự đổi Success khi poll thấy `CONFIRMED` | đạt | "Đang chờ kết quả thanh toán… còn 01:53 · 150.000 ₫"; 2 lượt poll rồi Success |
| Hủy giữa chừng: `DELETE` → panel về cart, `available` tăng lại | đạt | "Đã hủy giữ chỗ.", `Vé giấy` còn 19/20, giữ qty 1 trong cart |
| Hai tab tranh 1 chỗ → một Success, một `SOLD_OUT`, không vé âm | chưa test | thay bằng 13 request gọi thẳng API: request thứ 3 nhận `409 SOLD_OUT`, không loại vé nào `available < 0` |
| Bấm "Giữ chỗ" khi chưa login → `/auth?next=/events/<slug>` → login xong cart còn | đạt | xem báo cáo 01 |
| Tắt Payment → HELD tới hạn, `expires_at + 10s` hiện "Chờ lâu bất thường" | chưa test | mock luôn settle ở 5 s < 120 s nên không tới nhánh này; logic `slow` + nút "Kiểm tra lại" đã code-review |
| Tắt Registration → composition `degraded: true`, hero vẫn hiện, khu vé empty + Tải lại | đạt | `/events/soa-open-talk?degraded=availability,organization`: banner vàng "Kho vé chưa tải được…", "Thông tin ban tổ chức tạm không tải được", nút "Tải lại kho vé" |
| `POST` fail mạng → bấm Thử lại dùng **cùng** Idempotency-Key | chưa test | cần tắt Gateway; code giữ `keyRef` tới khi có response |
| Event `CANCELLED` → banner hủy, panel disabled | đạt | `luma-dev-summit` sau khi cancel: "Sự kiện đã bị hủy…", mọi input `aria-disabled` |
| Không request nào tới `/internal/...` | đạt | Network log chỉ có `/api/public/...`, `/api/events/...`, `/api/reservations/...`, `/api/users/me/tickets` |
| Ghi kết quả vào báo cáo | đạt | file này |

Nhánh đã chạy thêm ngoài checklist:
`409 SALES_CLOSED` từ UI (`/events/cong-ben-24-gio`: "Chưa mở bán" + "Mở bán lúc 18:01 · 02/11/2026 — còn 16:57:57", nút giữ chỗ ẩn),
`SOLD_OUT` toàn bộ loại vé (`/events/dem-nhac-thu-bay` sau khi hết kho: banner "Hết vé" + link "Xem sự kiện khác"),
thanh toán thất bại (`payment_status: FAILED` → "Thanh toán thất bại, chỗ đã được giải phóng." + nút "Thử lại" với key mới).

Ghi chú lệch thiết kế: 03 §1 vẽ một panel sticky duy nhất; bản code tách thành hai card — card trên là danh mục loại vé (luôn còn để giữ lần mua kế tiếp), card dưới là khu trạng thái `cart / held / success / failed`. Nhánh `?degraded=` đọc từ search param của route rồi chuyển tiếp vào request composition, chỉ để demo; Gateway thật tự quyết định `degraded`.

Redesign 02/11: ngày + địa điểm gom thành hai pill trong `.event-meta` (không thêm field, vẫn là `starts_at`/`timezone`/`venue`); nút "Giữ chỗ" dùng variant accent cỡ lớn vì đây là CTA duy nhất của màn hình. Đã chạy lại luồng free-ticket sau redesign: `+` → "Giữ chỗ" → banner "Bạn đã có vé." + mã `LUMA-69BC-8D13`.

## Lượt 08/12/2026 — real mode, Event + Registration + Gateway thật

Cùng bối cảnh với [01-auth](01-auth.md). **Không có payment-service** (repo chỉ có README) nên giữ chỗ có phí không thể tới `CONFIRMED`; luồng "hết hạn" vì thế là nhánh cuối cùng đo được thật. Event dùng để đo: `3fe2cfb1-77d1-4895-b480-3949ae72c5bd` / slug `probe-edit-mxewomnr`, do chính luồng 05 tạo và publish.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Composition qua Gateway thật trả `degraded` | đạt | `GET /api/identity/public/events/probe-edit-mxewomnr/details 200` nhưng thiếu nguồn: "Một số thông tin (organization) chưa tải được." và hôm sau là "(availability)" + nút "Tải lại kho vé", `Giữ chỗ` disabled |
| Bấm Tải lại → dữ liệu về đủ | đạt | hero + "Ban tổ chức / Probe Org Dec08 · probe-org-dec08" + bảng loại vé |
| Event miễn phí: một request → thấy `code` | đạt | `POST /api/identity/events/3fe2cfb1-…/reservations 200` → mã `LUMA-B30D-5691` (đọc lại ở [04](04-my-tickets.md)) |
| Event có phí: `HELD` + countdown | đạt | `POST …/reservations 200` (reservation `aa944d85-…`), poll `GET /api/identity/reservations/aa944d85-… 200`, panel "Đang chờ kết quả thanh toán… còn 01:50 · 50.000 ₫" |
| Hủy giữa chừng: `DELETE` → về cart, kho trả lại | đạt | `DELETE /api/identity/reservations/aa944d85-… 200` → refetch `details 200`, panel về nút "Giữ chỗ", ô loại vé về "còn 44" |
| Nhánh hết hạn giữ chỗ | đạt | giữ chỗ `055c62f4-…` bắt đầu 23:59:15, ~14 lần poll `200` → "Hết thời gian giữ chỗ. Chọn lại vé giúp bạn." + nút "Thử lại"; "còn 44" (chỗ được giải phóng) |
| Không request nào tới `/internal/...` | đạt | Network log cả lượt chỉ có `/api/identity/...` |
| Hai tab tranh 1 chỗ → một Success, một SOLD_OUT | NOT RUN | lượt này không khóa chặt kho để dựng race |
| `POST` fail mạng → Thử lại dùng **cùng** Idempotency-Key | NOT RUN | chưa cắt được kết nối đúng lúc submit |
| Tắt Payment → "Chờ lâu bất thường" | NOT RUN (không áp được) | payment-service không tồn tại nên mọi hold đều đi tới hết hạn; nhánh `slow` chỉ đo được bằng mock |
| Event `CANCELLED` → banner hủy, panel disabled | NOT RUN (lượt real) | hủy event đã đo ở [05](05-organizer.md) mock 02/11, chưa lặp lại trên Gateway thật |
| `409 SALES_CLOSED` / `SOLD_OUT` từ UI | NOT RUN (lượt real) | chưa dựng dữ liệu chặn bán |

Hai phát hiện chỉ lộ ra ở tầng HTTP/browser, không phải unit test:

- `POST …/reservations 400` "Thiếu header X-User-Email cho yêu cầu giữ chỗ." — nguyên nhân không nằm trong UI: ảnh Docker `identity-service` chạy lúc đó build trước commit `bfac568` nên access token không có claim `email`, Gateway không có gì để tiêm header. Sau `docker compose build identity-service` + khởi động lại container và đăng nhập lại, cùng một request trả 200. Hệ quả quy trình: ảnh Docker cũ kỹ làm mất claim mà mã nguồn đã có.
- Bản real in dòng "Chúng tôi đang xử lý giao dịch mock…" trong lúc hold — sai, vì mô hình thật không có mock payment. Đã sửa: copy tách theo `authMode`, real mode in "Môi trường này chưa có cổng thanh toán, nên chỗ chỉ được giữ tới khi hết hạn rồi tự giải phóng." (đo lại trên bundle rebuilt 09/12), guard `tests/contractDrift.test.ts` — "real mode does not tell the buyer a mock transaction is running".
