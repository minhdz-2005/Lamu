# Domain layer

Chứa trạng thái giao dịch, chính sách hoàn tiền và quy tắc chuyển trạng thái.

- `money.ts`: tiền VND chính xác theo đơn vị nhỏ nhất (`bigint`), không dùng số thực; từ chối chuỗi quá dài trước khi gọi `BigInt` (TC-PAY-33).
- `payment.ts`: máy trạng thái PAY-06, `PENDING → SUCCEEDED | FAILED` đúng một lần; trạng thái cuối bất biến; không có trạng thái `REFUNDED` (refund nằm ở bảng `refunds`).
