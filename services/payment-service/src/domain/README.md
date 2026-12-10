# Domain layer

Chứa trạng thái giao dịch, chính sách hoàn tiền và quy tắc chuyển trạng thái.

- `money.ts`: tiền VND chính xác theo đơn vị nhỏ nhất (`bigint`), không dùng số thực; từ chối chuỗi quá dài trước khi gọi `BigInt` (TC-PAY-33).
- `payment.ts`: máy trạng thái PAY-06, `PENDING → SUCCEEDED | FAILED` đúng một lần; trạng thái cuối bất biến; không có trạng thái `REFUNDED` (refund nằm ở bảng `refunds`).
- `settlement.ts`: quyết định settle PAY-07/08/09 từ row đã khóa và đồng hồ DB đọc sau lock (DEC-21): chưa tới hạn → bỏ qua; event đã hủy → `FAILED EVENT_CANCELLED` không phát event; success quá hạn (strict `>`) → giữ PENDING chờ PAY-14; còn lại phát `PaymentSucceeded`/`PaymentFailed`. Trigger `MANUAL` (PAY-11) bỏ qua lịch, giữ mọi rule còn lại.
- `simulate-signature.ts`: kiểm HMAC DEC-05 cho simulate (một header mỗi loại, cửa sổ 300 s, `sha256=` + 64 hex, `timingSafeEqual`); chỉ dùng `node:crypto`.
