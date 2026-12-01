# API Gateway

Một câu: **cửa duy nhất** mà giao diện web được phép gõ; bên trong có năm service thì bên ngoài chỉ thấy một cổng. Cổng này chạy ở `8080` và là thành phần duy nhất expose ra ngoài.

Cổng vào **không sở hữu dữ liệu nghiệp vụ**: không tự quyết định giá, chỗ còn lại, trạng thái sự kiện hay quyền hạn.

## Phần này lo gì

- Chuyển tiếp mọi request công khai xuống đúng service sở hữu, kèm danh tính đã được xác minh.
- Xác minh thẻ đăng nhập: chữ ký, nơi phát hành, đối tượng dùng, hạn dùng. Service bên trong không tự kiểm chữ ký nữa.
- Tập hợp câu trả lời nằm rải rác ở nhiều service thành một response duy nhất cho một màn hình.
- Trả lời bằng một khuôn lỗi thống nhất cho toàn hệ thống, kèm mã để giao diện dịch sang tiếng Việt.
- Ghi dấu vết yêu cầu để một lượt đặt vé lần ra được ở cả năm service.

## Nguyên tắc cứng

- Không route nào mở đường cho frontend chạm thẳng vào cổng service hoặc database nào khác.
- Không endpoint nội bộ nào (`/internal/...`) được đi qua cổng vào.
- Không quyết định nghiệp vụ: chỉ chuyển và tập hợp.
- Một nguồn dữ liệu lỗi thì vẫn trả những phần đã có, đánh dấu phần thiếu; chỉ báo lỗi cả trang khi cả ba nguồn đều hỏng.
- Chỗ còn lại không được cache lâu quá năm giây.

## API phải cung cấp

Nguồn hợp đồng là [docs/api/catalog.md](../docs/api/catalog.md). Bảng này không định nghĩa API mới.

### Hai endpoint tự tổng hợp

| API | Dùng để làm gì | Nguồn dữ liệu ghép lại |
|---|---|---|
| `GET /api/public/events/{slug}/details` | Trang chi tiết sự kiện, frontend chỉ cần một request | Sự kiện + Hồ sơ & quyền hạn (tên ban tổ chức) + Vé (chỗ còn từng loại) |
| `GET /api/users/me/dashboard` | Vé sắp tới của tôi + sự kiện tôi quản lý | Vé & chỗ ngồi + Sự kiện |

Quy tắc dự phòng: nguồn nào lỗi thì key đó trả `null`, kèm `degraded: true` và tên nguồn trong `degraded_sources`; chỉ báo 502 khi cả ba nguồn cùng lỗi.

### Bảng chuyển tiếp

| Tiền tố công khai | Chuyển tới service |
|---|---|
| `/api/auth/...`, `/api/users/me`, `/api/organizations/...`, `/api/public/organizations/...` | Identity & Organization |
| `/api/events` (GET chi tiết, tạo, sửa, publish, cancel), `/api/organizations/{orgId}/events`, `/api/public/events` | Event |
| `/api/events/{id}/ticket-types`, `/api/events/{id}/availability`, `/api/events/{id}/tickets`, `/api/events/{id}/reservations`, `/api/ticket-types/{id}`, `/api/reservations/...`, `/api/tickets/check-in`, `/api/users/me/tickets` | Registration & Ticketing |
| `/internal/...` của Payment và Notification | **Không route.** Trong bản MUST, frontend không có màn hình nào chạm hai service này |

Composition `/api/public/events/{slug}/details` đã hiện thực ở `src/composition/event-details.controller.ts` (contract [gateway-composition.openapi.json](../shared/contracts/http/gateway-composition.openapi.json), 0.1.0-draft): lấy event từ Event; `availability` từ Registration khi có `REGISTRATION_URL`; `organization` luôn `null` + degraded vì Identity chưa có API tra tổ chức theo id. Slug sai/DRAFT → 404; không đọc được event → 502.

Chỗ dễ đi sai: hai service Event và Registration cùng dùng đường dẫn bắt đầu bằng `/api/events/...`. Điểm phân biệt là đoạn con `ticket-types`, `availability`, `reservations`, `tickets` — bảng trên đã chốt từng đường, và `PATCH /api/ticket-types/{id}` (số ít, không có tiền tố event) thuộc Registration. Thêm endpoint mới dưới `/api/events/...` là phải sửa bảng này trong cùng PR, nếu không vé sẽ bị gửi nhầm sang service sự kiện. Cùng một kiểu: `/api/users/me` thuộc service hồ sơ, còn `/api/users/me/tickets` thuộc service vé.

Chưa làm trong 4 tuần (STRETCH): giới hạn tần suất request phân tán, cache, mạch ngắt khi một service chết.

## Việc còn treo trước khi đóng băng

1. Chưa có tài liệu định nghĩa endpoint sống của chính cổng vào; quy ước hiện tại chỉ nói năm service có `GET /healthz` và **không** đi qua cổng. Cần chốt để Docker kiểm tra được cổng (đề xuất cùng kiểu: `GET /healthz` không route qua chính nó).
2. Danh sách 10 mã quyền và 4 chức danh phải được Identity và Event duyệt chung; cổng vào không liên quan tới quyết định này nhưng mọi service khác thì có.

Đã chốt: tên thông báo, routing key, exchange, hàng đợi và quy tắc ack/nack nằm ở [docs/api/messaging.md](../docs/api/messaging.md). Cổng vào không tiêu message nào — nó chỉ chuyển và ghép — nhưng vẫn cần đọc tài liệu đó để biết `correlation_id` lấy từ `X-Request-Id` (mục 5).
