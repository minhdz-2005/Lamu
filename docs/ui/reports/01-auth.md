# Báo cáo test tay — 01 Đăng nhập & đăng ký

Evidence ngày 16/11/2026 được ghi riêng tại [REPORT_FRONTEND_AUTH_INTEGRATION_01](../../../services/identity-service/report/REPORT_FRONTEND_AUTH_INTEGRATION_01.md): Chromium, Gateway/Identity/PostgreSQL/Mailpit thật. Bảng bên dưới giữ nguyên lịch sử mock, không đại diện cho hành vi/route/session record hiện tại.

Test trên `npm run dev` + mock gateway (`src/app/api/[...path]/route.ts`), Chrome ngày 02/11/2026. Tài khoản seed: `demo@luma.dev`, `khach@luma.dev`, `speaker@luma.dev` (mật khẩu `password123`).

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Đăng ký email mới → tự login → header hiện `display_name` → về `/events` | đạt | `khachmoi@luma.dev` → header "Khách mới", `/events` |
| Đăng ký email đã tồn tại → lỗi dưới ô email + tự chuyển tab Đăng nhập | đạt | `DEMO@luma.dev` → "Email này đã có tài khoản.", tab `Đăng nhập` active, email giữ nguyên trong ô |
| Đăng nhập sai mật khẩu 2 lần → cùng một câu lỗi, không lộ email nào có tài khoản | đạt | cả hai lần "Email hoặc mật khẩu không đúng." + focus ô mật khẩu; khác nhau chỉ ở `request_id` |
| Chưa login bấm "Giữ chỗ" → `/auth?next=/events/<slug>` → login xong quay lại, cart còn | đạt | qty `Early bird` = 1 sống qua lượt đăng nhập (`sessionStorage.luma.cart.<slug>`) |
| Xóa `luma.access`, giữ `luma.refresh` → request kế tiếp vẫn chạy | đạt | `/me/tickets` tự refresh ngầm, không redirect, vẫn render vé |
| Xóa cả hai token → redirect `/auth`, không lặp vô hạn | đạt | `/me/tickets` → `/auth?next=/me/tickets`, dừng ở form |
| `next=http://evil.com` → bỏ qua, về `/events` | đạt | login xong URL là `/events` |
| Tắt Gateway rồi bấm Đăng nhập → banner network fail + Thử lại | chưa test | mock gateway chạy trong cùng process Next, không tắt riêng được. Copy `NEXT_PUBLIC_API_BASE` trỏ cổng chết mới test được |
| Tab đang submit không đổi được tab, không gửi request thứ hai | chưa test | cơ chế `submitting` đã chặn trong code, chưa bắt được vì request mock trả lời < 100 ms |

Redesign 02/11: thẻ seed ở cuối form điền cả email + `password123` bằng một click (đã test: "Khách · khach@luma.dev" → submit → `/events`); trang giới thiệu phát `/auth?email=<seed>&next=<route>` nên form mở sẵn email và focus ô mật khẩu.

## Lượt 08/12/2026 — real mode, Identity + Gateway thật

Bối cảnh chung cho cả năm file báo cáo: `npm run build` với `NEXT_PUBLIC_AUTH_MODE=real`, chạy `npx next start -p 3100`, trình duyệt Chromium in-app của Qoder. Mọi request đi qua `src/app/api/[...path]/route.ts` → `identityProxy` → Gateway, không gọi thẳng service. Working tree lúc nghiệm thu: `service/fe-registration-live` @ `3cd511d` cộng các sửa đổi frontend/docs chưa commit. Tài khoản là account probe tự tạo (`@luma.test`), không dùng seed. Không ghi token/mật khẩu; bảng không có cột request_id vì SDK chỉ trả method/URL/status, không trả header. Bảng bên dưới chỉ ghi các mục đo trong lượt này — dòng 02/11 giữ nguyên.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Mở `/auth` trên bản build real | đạt | snapshot 31 node, URL `http://127.0.0.1:3100/auth` |
| Đăng nhập → phiên thật, `/me` đúng danh tính | đạt | `POST /api/identity/auth/login 200` → `GET /api/identity/users/me 200` → `/me` hiện "Probe Dec08"; giá trị input chỉ đo độ dài (email 27, mật khẩu 17 ký tự) |
| Đăng ký bằng form: tab "Đăng ký mới" → ba field "Tên hiển thị / Email / Mật khẩu" → "Tạo tài khoản" | đạt | tự login, `/me` hiện `att+…@luma.test` và "Attendee Demo"; độ dài input 13/24/20 |
| Đăng xuất → về `/auth?next=…`, token trong storage bị xóa | đạt | `localStorage["lamu.session.v2.real"]` còn key nhưng `access = null`, `refresh = null`; keys: `version,generation,access,refresh,unavailable` |
| Access token TTL đo từ token thật | đạt | `exp - iat = 900 s` (15 phút) |
| Server-side revoke khi đăng xuất | NOT RUN | redirect + clear local đã thấy, nhưng SDK không đọc được response nên chưa xác nhận Identity đã revoke session |
| Đăng ký email đã tồn tại → lỗi dưới ô email + tự chuyển tab | NOT RUN (lượt real) | record 02/11 chỉ là mock |
| Đăng nhập sai mật khẩu 2 lần → cùng một câu lỗi | NOT RUN (lượt real) | không đoán mò lỗi auth trên Gateway thật ở lượt này |
| Xóa `luma.access`, giữ `luma.refresh` → request kế tiếp tự refresh ngầm | NOT RUN (lượt real) | key storage thật là `lamu.session.v2.real` (một object, không phải hai key rời) nên procedure 02/11 cần viết lại trước khi đo |
| Xóa cả hai token → redirect `/auth`, không lặp vô hạn | NOT RUN (lượt real) | đạt một phần gián tiếp: trang `/organizer` khi chưa login đá về `/auth?next=/organizer` và form dừng ở đó |
| `next=http://evil.com` → bỏ qua | NOT RUN (lượt real) | |
| Tắt Gateway rồi bấm Đăng nhập → banner network fail | NOT RUN | chưa cắt Gateway trong lượt |

Lệch ghi nhận thêm: ở lượt này hai bug vận chuyển đã sửa — `identityProxy` và `apiClient` quyết định "public" mà không nhìn method, nên request ghi lên path public bị gửi nặc danh (`401 UNAUTHENTICATED`). Cả hai đã có guard: `tests/identityTransport.test.ts` và `tests/mode.test.ts` F04.

## Lượt 09/12/2026 — đích sau đăng nhập và điều hướng khu vực tài khoản

Bối cảnh: vẫn bản build `NEXT_PUBLIC_AUTH_MODE=real` trên `127.0.0.1:3100`, Gateway/Identity/PostgreSQL thật, Chromium in-app. Working tree: `main` @ `b7d07b7` cộng sửa đổi chưa commit ở `src/lib/auth.ts`, `src/features/account/accountData.ts`, `tests/auth.test.ts`, `tests/identityTransport.test.ts`. Tài khoản là probe tự tạo qua form "Đăng ký mới" (`nav-ui-…@luma.test`), không dùng seed; không ghi email đầy đủ/mật khẩu.

| Checklist mục | Kết quả | Ghi chú |
|---|---|---|
| Đăng ký từ form → đích sau khi tự login | đạt | URL sau submit là `/events` (trước sửa: `/me`) |
| Đăng nhập thường, không `?next` → `/events` | đạt | logout rồi login lại trên cùng phiên đo; form dừng ở "Chào mừng bạn trở lại" trước khi redirect |
| `?next=/organizer` giữ đúng đích | đạt | `/auth?next=%2Forganizer` → login → URL `/organizer`. Trước sửa `sanitizeNext` trả về default nên CTA "Tạo sự kiện" luôn về `/me` |
| `?next=/me/tickets` giữ đúng đích | NOT RUN (browser) | mới chỉ đo ở unit: `sanitizeNext("/me/tickets") === "/me/tickets"` |
| Header khu vực tài khoản có "Khám phá" + "Vé của tôi" | đạt | snapshot `/me` và `/organizations`: `Điều hướng tài khoản` = Khám phá, Vé của tôi, Tài khoản, Tổ chức, Lời mời |
| Bấm "Khám phá" từ `/me` | đạt | → `/events`, danh sách sự kiện render |
| Bấm "Vé của tôi" từ `/me` | đạt | → `/me/tickets`, heading "Vé của tôi" + empty state "Bạn chưa có vé nào." |
| Header 5 mục không vỡ ở nền rộng | đạt (đo gián tiếp) | viewport in-app 601px nên nav tự xuống hàng theo media query `max-width: 768px` đã có; đo `getBoundingClientRect`: item 94/93/89/82/76, logo 132, nhóm phải 292 → tổng layout một hàng ≈ 918px < 1184px (1240 − 2×28 padding) |
| Mobile viewport / tab order sau khi thêm 2 mục | NOT RUN | kế thừa mục chưa đo từ các lượt trước |
| Regression | đạt | `npm test` 56/56 (T09 đổi default `/events`, `redirectToAuth` assertion `/auth?next=%2Fevents`), `npx tsc --noEmit` sạch, `next build` real mode thành công |

Lệch so với đặc tả cũ: `01-auth.md` §3 và `00-conventions.md` §14 ghi đích mặc định `/me` và allowlist chỉ ba route Identity; cả hai đã viết lại theo code. Văn cũ "Menu Vé/Organizer/Event thuộc 02–05 sau tích hợp service tương ứng" ở `00-conventions.md` được thay bằng ghi chú lý do mở (`/events`, `/me/tickets` đã đi qua Gateway thật), không xóa ngữ cảnh.
