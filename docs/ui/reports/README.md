# Báo cáo test tay giao diện

Mỗi file là **ảnh chụp có đề ngày**, không phải tài liệu sống: nó ghi những gì quan sát được trên mock vào đúng ngày đó. Hợp đồng đổi (catalog, architecture) thì file báo cáo **không** bị viết lại; muốn biết luật hiện hành, tra ở bảng dưới.

| Muốn biết gì | Đọc ở đâu |
|---|---|
| Luật hiện hành | [docs/business-rules.md](../../business-rules.md), [catalog](../../api/catalog.md), file UI tương ứng |
| Mock đang lệch hợp đồng ở đâu | [frontend/README.md "Chỗ mock lệch hợp đồng"](../../../frontend/README.md) |
| Kết quả test lần cuối | file báo cáo cùng tên, kèm ngày ở dòng đầu |

## Cách viết báo cáo

Mỗi feature một file khi test manual theo mục "Checklist nghiệm thu" của tài liệu tương ứng: `01-auth.md`, `02-event-discovery.md`, `03-event-detail-and-booking.md`, `04-my-tickets.md`, `05-organizer.md`, `10-notification-inbox.md`, `11-public-organization.md`. Hai file cuối mở ngày 09/12/2026 cho chuông hộp thư và trang công khai `/org/[slug]`.

Các trang 06–09 dùng chung [báo cáo nghiệm thu](../../services/identity-service/report/REPORT_FRONTEND_IDENTITY_PAGES_INTEGRATION_02.md) cho Gateway và Identity — link cũ trỏ `identity-pages-integration-02.md` trong thư mục này chưa từng tồn tại trong repo.

01-auth hiện có report mock lịch sử; thêm section lượt mới khi thực sự test Gateway/Identity, không ghi đè hoặc đổi provider của record cũ. Manual Swagger/DOC-01 M2 USER-CONFIRMED và regression backend P8 không thay acceptance UI/browser M4.

Lượt 08–09/12/2026 là lượt real mode đầu tiên (build `NEXT_PUBLIC_AUTH_MODE=real`, Next proxy → Gateway docker compose): mỗi file 01–05 có thêm mục "Lượt 08/12/2026" riêng, 06–09 nằm trong báo cáo identity ở trên. Dòng nào lượt đó không đo thì ghi NOT RUN chứ không lấy kết quả mock kê sang.

Ngày 09/12/2026 nối thêm ba việc: file `10` và `11` (gate HTTP `NOTIFY_GATE_PASS` / `ORG_GATE_PASS` + nghiệm thu browser), hai dòng cuối của 05 (sửa slug event DRAFT → 200, `409` slug trùng đo từ UI), và một lỗi UI đã sửa có bằng chứng trước/sau — nút "Thử lại" trong modal sửa event không nạp lại detail khi detail tải lỗi. Cùng ngày, `POST /users/me/notifications/read` được đưa từ 201 về 200 theo hợp đồng.

Một lượt cần ngày/môi trường, frontend/backend version hoặc working tree, base URL/proxy mode, provider thật/mock/fixture, expected/actual, request_id an toàn và evidence. Dòng chưa chạy ghi NOT RUN, fail giữ lỗi/tái hiện, pass chỉ sau quan sát tương ứng. Không lưu password/token/email thật/raw sensitive response; không tự commit hoặc gửi báo cáo chỉ từ quy ước này.

Định dạng gợi ý:

```text
| Checklist mục | Kết quả | request_id / ghi chú |
|---|---|---|
| Đăng nhập sai mật khẩu 2 lần hiện cùng một câu lỗi | đạt | req-4f2a9c |
| Đăng ký email trùng tự chuyển sang tab Đăng nhập | chưa | registration-service chưa trả EMAIL_TAKEN |
```
