# 11. Trang công khai của tổ chức

**Route:** `/org/[slug]` · **Cần đăng nhập:** Không · **Ưu tiên:** M5 — 5.3 · **API:** `GET /api/public/organizations/{slug}`, `GET /api/public/events?organization=<id>`

Mục tiêu: từ trang chi tiết sự kiện, người xem mở được “Ban tổ chức” và thấy danh sách sự kiện đã công bố của đơn vị đó, không cần phiên. **Trạng thái: đã nối Gateway ở local.** Authority: [Identity OpenAPI v1.6.0](../../shared/contracts/http/identity.openapi.json) (schema `PublicOrganization`), [Event OpenAPI 0.5.0-draft](../../shared/contracts/http/event.openapi.json) (query `organization`); quy ước chung ở [00](00-conventions.md).

## 1. Layout

```text
+----------------------------------------------------------------+
| Lamu  Khám phá  Vé của tôi  Tổ chức                 [🔔] [🌙]     |
+----------------------------------------------------------------+
|  [ cover 3:1 của tổ chức ]                                       |
|  Nhóm nghiên cứu                                                 |
|  Mô tả tổ chức (null thì ẩn dòng này)                            |
|  12 sự kiện đã công bố                                           |
|                                                                |
|  [EventCard] [EventCard] [EventCard]   ← cùng thẻ với trang 02   |
|  [EventCard] …                                                   |
|  [Xem thêm sự kiện]                                              |
+----------------------------------------------------------------+
```

Dùng lại `EventCard` và grid của trang khám phá (02 §4): cùng một sự kiện phải trông giống nhau ở hai trang. Trang không có ô tìm kiếm — lọc theo từ khóa thuộc về 02.

| Component | Props | Ghi chú |
|---|---|---|
| `PublicOrganizationPage` | `slug` | nối tiếp hai request, giữ `seq` chống response cũ |
| `OrganizationCoverImage` | `url` | thành phần có sẵn của danh sách tổ chức |
| `EventCard` | `event` | chỉ field list trả về |

## 2. Trường và validate

| Field | Nguồn | Luật UI |
|---|---|---|
| `id` | `PublicOrganization.id` | UUID; là giá trị duy nhất được gửi sang `?organization=`. Thiếu `id` coi như upstream sai shape (502), không suy từ slug |
| `name`, `slug` | `PublicOrganization` | hiển thị nguyên văn |
| `description` | `string \| null` (tối đa 1000 ký tự) | null → ẩn hẳn khối mô tả, không ghi “Chưa có mô tả” giả |
| `cover.url` | `MediaDisplay` | nullable; `OrganizationCoverImage` tự hiện nền dự phòng |
| `items[]` | `GET /public/events?organization=` | `{id, slug, title, starts_at, organization_id}`; validator chặn nếu item mang `organization_id` khác org đang xem |
| `total` | cùng response | đếm số sự kiện đã công bố |

Route `/org/[slug]` dùng slug (không phải UUID) để URL ổn định khi tổ chức đổi tên. Slug phải khớp `^[a-z0-9]+(?:-[a-z0-9]+)*$`; sai định dạng → chặn ngay ở client, không gửi request.

## 3. Hành vi theo API

### 3.1 Hai bước đọc

1. `GET /public/organizations/{slug}` lấy `id`. Route này công khai nên proxy gửi đi **không** kèm bearer (đã kiểm ở `tests/identityTransport.test.ts`).
2. `GET /public/events?organization=<id>&limit=12&offset=0`. Chỉ request đầu quyết định tiêu đề; request thứ hai lỗi thì giữ header và hiện lỗi khối danh sách.

Không gọi `GET /organizations/{orgId}` (cần quyền) và không suy tên org từ `q=` của trang khám phá.

### 3.2 Phân trang

“Xem thêm” tăng `offset` theo số item đã tải, giữ nguyên danh sách cũ tới khi response về. `items.length === total` thì ẩn nút. Trang trống (`total=0`) là dữ liệu hợp lệ, không phải lỗi.

### 3.3 Lỗi

| Tình huống | API | UI |
|---|---|---|
| Slug không tồn tại / tổ chức ẩn | 404 NOT_FOUND | câu lỗi 404 chung của 00 §3 (“Không tìm thấy dữ liệu.”) + nút Thử lại; chưa có link về Khám phá |
| Slug sai định dạng | 400 (client chặn trước) | thông báo đường dẫn không hợp lệ |
| `organization` không phải UUID | 400 VALIDATION_FAILED từ Event | không tự sửa payload, hiện lỗi |
| Upstream lỗi | 502/504 | câu lỗi + Tải lại, giữ phần header đã tải |

## 4. State màn hình

| State | Khi nào | Nội dung |
|---|---|---|
| Loading | hai request đầu | skeleton grid, tiêu đề lấy từ dữ liệu đã cache nếu có |
| Error (chưa có org) | request 1 fail | khối lỗi toàn trang + Tải lại |
| Error (có org, list fail) | request 2 fail | header vẫn hiển thị, lỗi nằm dưới khối danh sách |
| Empty | `total=0` | “Tổ chức chưa công bố sự kiện nào” |
| Nạp thêm | request phân trang đang bay | khóa nút, nhãn “Đang tải…” |

## 5. Edge cases phải xử lý

| Case | Xử lý |
|---|---|
| Tổ chức có event `DRAFT`/`CANCELLED` | không xuất hiện (Event chỉ trả PUBLISHED ở list); event đã hủy vẫn mở được qua slug ở trang 03 |
| Đổi tên org → slug đổi | URL cũ 404; đó là hành vi hợp đồng, UI không tự redirect |
| Mô tả rất dài (1000 ký tự) | `white-space: pre-wrap`, không cắt; ảnh cover giữ tỷ lệ 3:1 |
| Người dùng đã đăng nhập mở trang này | vẫn không có danh tính: hai route công khai không gửi token |
| Response hai trang liên tiếp xen kẽ (đổi slug nhanh) | `seq` chặn trang cũ ghi đè trang mới |
| Sự kiện của org khác lọt vào list | validator `organization_id` loại, coi như 502 shape |

## 6. Checklist nghiệm thu

- [ ] Từ `/events/[slug]`, link “Ban tổ chức” mở `/org/<slug>` đúng tổ chức, không cần đăng nhập.
- [ ] Danh sách chỉ chứa sự kiện PUBLISHED của tổ chức đó; sắp xếp theo `starts_at` tăng dần như Event.
- [ ] Tổ chức có `description=null` ẩn khối mô tả; có mô tả thì hiển thị đầy đủ, xuống dòng đúng.
- [ ] Cover null vẫn hiển thị nền dự phòng, không vỡ bố cục.
- [ ] Slug lạ → 404 với câu tiếng Việt, không phải trang trắng.
- [ ] Không request nào kèm bearer; không path nào ngoài hai route đã allowlist.
- [ ] “Xem thêm” không tạo mục trùng và dừng lại khi `items.length === total`.
- [ ] Theme sáng/tối, mobile và Tab order đúng theo 00 §6/§7.

Backend evidence: `tests/p5-organization.spec.ts` (chiếu `id` + `description` qua Gateway thật) và `tests/event-public-query.spec.ts` (bộ lọc `organization`, chặn non-UUID).
