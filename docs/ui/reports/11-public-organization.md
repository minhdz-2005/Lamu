# Báo cáo test tay — 11 Trang công khai của tổ chức

Lượt 08–09/12/2026, bản real (`NEXT_PUBLIC_AUTH_MODE=real`, `next start -p 3100`, Next proxy → Gateway `:8080`). Trang `/org/[slug]` không cần đăng nhập; lượt 09/12 đo lại toàn bộ ở phiên **đã đăng xuất**. Tổ chức: `562b5e75-…` (`gate-org-20261208181320`, có mô tả) và `org-mx7jzs2n` (mô tả `null`, cover `null`).

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Từ `/events/[slug]`, link "Ban tổ chức" mở `/org/<slug>` đúng tổ chức, không cần đăng nhập | đạt | `GET /api/identity/public/events/gate-show-…/details 200` → `heading "Ban tổ chức"` + `link "Gate Org 20261208181320" url=/org/gate-org-20261208181320`; bấm ở phiên ẩn danh → trang render đủ 2 call |
| Danh sách chỉ chứa sự kiện PUBLISHED của tổ chức đó | đạt một phần | gate org có 1 PUBLISHED + 1 DRAFT (`p5-draft-a-dec09-v2`) → trang ghi `1 sự kiện đã công bố`, DRAFT không hiện. Lọc theo tổ chức: `?organization=<id>` → `total=1`, 0 dòng của org khác (đo HTTP) |
| Sắp xếp theo `starts_at` tăng dần | NOT RUN | mỗi org probe chỉ có 1 event PUBLISHED nên chưa có hai mốc để so thứ tự |
| `description=null` ẩn khối mô tả; có mô tả thì hiển thị đầy đủ | đạt | `/org/org-mx7jzs2n`: `heading "Org mx7jzs2n"` rồi thẳng `1 sự kiện đã công bố`, không có node mô tả. `/org/gate-org-…`: `Noi to chuc cac buoi gap go hang thang.` |
| Cover `null` vẫn hiển thị nền dự phòng | đạt | node đầu tiên của main là `Chưa có ảnh bìa`, bố cục không vỡ ở cả hai org |
| Slug lạ → 404 với câu tiếng Việt | đạt | `/org/khong-ton-tai-xyz` → `Không tìm thấy dữ liệu.` + `button "Thử lại"`, không trang trắng |
| Không request nào kèm bearer; chỉ hai route đã allowlist | đạt một phần | Network log của trang chỉ có `GET /api/identity/public/organizations/gate-org-… 200` và `GET /api/identity/public/events?organization=562b5e75-…&limit=12&offset=0 200`. **Không chứng minh được "không bearer" từ browser** (`listNetworkRequests` chỉ trả method/url/status) → dựa vào `tests/mode.test.ts` (F04 giữ bearer trên write trùng path public) và allowlist trong `tests/identityTransport.test.ts` |
| "Xem thêm" không trùng, dừng khi `items.length === total` | NOT RUN | `total=1` < `limit=12` nên nút chưa hiện |
| Theme sáng/tối, mobile, Tab order | NOT RUN | theme chỉ mới đo trên chuông ([10](10-notification-inbox.md)); chưa đo viewport hẹp và thứ tự tab cho trang này |

## Bằng chứng backend (08/12/2026)

`C:\Users\minhp\e2e-scratch\org-gate.sh` → **ORG_GATE_PASS**, xác nhận hai thay đổi hợp đồng thật sự đã deploy:

- Identity **v1.6.0**: `GET /public/organizations/{slug}` chiếu thêm `id` + `description` → `{"id":"562b5e75-…","name":…,"slug":…,"description":null,"cover":{…}}`, `id` khớp org id thật.
- `PATCH` mô tả qua UI-managed route → 200, projection sau đó mang mô tả mới (nguồn cho dòng "có mô tả thì hiển thị").
- Event **0.5.0-draft**: `GET /public/events?organization=<uuid>` → `total=1` đúng org; org khác filter vẫn `total=1` với một `organization_id` duy nhất; không filter `?limit=100` → `total=18`.
- `?organization=acme` (không phải UUID) → `400 VALIDATION_FAILED "Invalid organization"`.
- Gateway không phải sửa: `queryOf()` chuyển nguyên query string nên `?organization=` đi qua tự do.

## Ghi chú

- Trang đọc hai bước: projection org (lấy `id`) → `?organization=<id>`. `id` là giá trị duy nhất được gửi; spec 11 §2 nói thiếu `id` thì 502 chứ không suy từ slug — nhánh đó **NOT RUN** vì không tạo được response thiếu `id`.
- Hai route public detail khác nhau: `/api/public/events/{slug}` (Event, chỉ `organization_id`) và `/api/public/events/{slug}/details` (có `organization{name,slug}` + availability). Frontend dùng bản `/details`, nên link "Ban tổ chức" mới tồn tại ở bản real.
- `docker stop lumasoa-event-service-1` được dùng ở lượt 09/12 để tái hiện nhánh lỗi tải dữ liệu (xem [05-organizer.md](05-organizer.md) mục lượt 09/12); container đã được `docker start` lại và healthy.
