# Báo cáo test tay — 10 Hộp thư thông báo (chuông)

Lượt 08–09/12/2026, bản real: `NEXT_PUBLIC_AUTH_MODE=real npm run build` + `next start -p 3100`, Next proxy `/api/identity/*` → Gateway `:8080` (docker compose gốc). Hai tài khoản test synthetic: `gate-org-<ts>@luma.test` (OWNER) và `gate-buy-<ts>@luma.test` (khách mua vé). Event `f5f2db82-…` (`gate-show-20261208181320`), loại vé `7549b946-…` ("Free GA", 0 ₫).

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Đăng ký vé miễn phí → chuông tăng số chưa đọc | đạt | sau một reservation 0 ₫ của buyer: badge `button "Thông báo, 2 chưa đọc"`; panel `6 thông báo, 2 chưa đọc` |
| Nội dung chuông khớp email trong Mailpit cùng `event_title` | NOT RUN | chỉ so được `event_title` giữa các bản ghi trong hộp thư (`Gate Show 20261208181320 · Bắt đầu 20:00 · 31/12/2026 · Free GA`), chưa mở Mailpit đối chiếu từng bản |
| Người dùng B không thấy thông báo của A | đạt (2 token, cùng DB) | buyer `items=2 total=2 unread=2`; organizer `total=0`; giao nhau id = `0`; kinds buyer: `TicketIssued, RegistrationConfirmed` |
| Không token → 401; token user khác không đọc được hộp thư của A | đạt | `GET /users/me/notifications` không header → `401 UNAUTHENTICATED`; token rác → `401`. Client không tự chọn inbox: Gateway dựng header mới từ `sub` ([proxy.service.ts:22-48](../../../gateway/src/routes/proxy.service.ts#L22-L48)), test `tests/user-notifications.spec.ts` |
| `unread=1` chỉ trả bản chưa đọc; sau "Đánh dấu tất cả đã đọc" badge về 0 và `read_at` có giá trị | đạt | API: `unread=1` → `{items:[],total:0,unread:0}` khi đã đọc hết; `POST …/read` → `{"marked_read":2,"unread":0}`; DB `read_at` có trên 2 dòng. Browser 09/12: badge `2 chưa đọc` → hết badge, panel `6 thông báo` |
| Phân trang `limit`/`offset` không trùng, `total` không đổi khi đang xem | NOT RUN | buyer mới có 6 bản < `PAGE=10` nên nút "Xem thêm" chưa từng hiện; chưa seed >10 thông báo |
| Query key ngoài allowlist bị chặn ở proxy, không request nào tới Gateway | đạt (test) | `tests/identityTransport.test.ts` (bảng route theo method) + `tests/contractDrift.test.ts`; đây là gate tĩnh, không phải quan sát browser |
| Chuông ẩn khi chưa đăng nhập | đạt | sau "Đăng xuất", header `/auth` chỉ còn `Chuyển chế độ sáng tối`, không có node `Thông báo` |
| Theme sáng/tối, mobile, Escape, bấm ra ngoài | đạt một phần | Escape (08/12) và bấm ra ngoài (09/12: click vào `heading "Bảo mật"` → `region "Hộp thư thông báo"` biến mất, `aria-expanded` về false); theme: panel render đúng trong `data-theme="dark"`; mobile viewport NOT RUN |

## Bằng chứng backend (08/12/2026)

`C:\Users\minhp\e2e-scratch\notify-gate.sh` → **NOTIFY_GATE_PASS**:

- Baseline `notification_jobs`: `recipient_user_id IS NULL` = 32, `NOT NULL` = 0 → sau lượt chạy: `NOT NULL` = 2. Chuỗi Identity → Registration → Notification đã mang đúng `recipient_user_id`.
- `POST /users/me/notifications/read` trả **201** ở lượt đó, trái `shared/contracts/http/gateway-notification.openapi.json` (chỉ khai 200/401/503).
- `status=SENT` → `total=2`; `status=BOGUS` → `400`.

## Sửa 09/12/2026: 201 → 200

- `services/notification-service/src/api/user-notifications.controller.ts:85` thêm `@HttpCode(200)` cho `POST notifications/read` (Nest mặc định 201 cho POST), theo đúng luật `@HttpCode(200)` mà identity đã dùng cho auth/recovery.
- `services/notification-service/tests/smoke-test.mjs` giờ **chặn** bằng `if (readRes.status !== 200) throw` — trước đây script chỉ in kết quả nên để lọt 201.
- Image `notification-service` build lại, container dựng lại. Đo lại hai tầng: API `POST …/read` → `status=200 {"marked_read":0,"unread":0}`; browser `POST /api/identity/users/me/notifications/read 200` rồi `GET …?limit=10&offset=0 200`.

## Ghi chú vận hành đo được

- Login qua Gateway vừa dựng lại có thể trả rỗng/504 ở call đầu; chạy lại lần hai thì 200 (bẫy cold-upstream đã ghi ở [05-organizer.md](05-organizer.md)).
- `GET /api/events/{id}/availability` trả **mảng top-level**, không phải `{"ticket_types":[…]}` — script seed phải đọc `j[0].ticket_type_id`.
- Seed thông báo cho browser: `C:\Users\minhp\e2e-scratch\notify-seed.sh` (1 reservation 0 ₫ → 2 job chưa đọc), `read-status.sh` (đo status của route read).
- `npm test` trong `frontend`: **56/56**, `npx tsc --noEmit` sạch (lượt 09/12).
