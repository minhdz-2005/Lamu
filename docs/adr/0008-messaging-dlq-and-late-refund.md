# ADR 0008: Chuẩn hóa RabbitMQ DLQ (`luma.dead`) và Chính sách Hoàn tiền Muộn

- **Trạng thái:** Chấp nhận
- **Ngày:** 2026-11-26
- **Bối cảnh:** [docs/api/messaging.md](../api/messaging.md) §13 còn 2 điểm mở trước khi đóng băng hợp đồng cho toàn bộ saga vé/thanh toán:
  1. Cách định tuyến Dead-Letter Queue (`luma.dead`) để tránh vòng lặp vô hạn quay lại exchange nghiệp vụ.
  2. Khoảng hẹp khi user hủy giữ chỗ (`DELETE /reservations/{id}`) trước `expires_at` ngay lúc `PaymentSucceeded` đã được phát.
- **Quyết định:**
  1. **DLQ topology:** `luma.dead` là `direct` exchange (`durable = true`). Mỗi consumer queue khai báo `x-dead-letter-exchange = luma.dead` và `x-dead-letter-routing-key = <tên queue>`. Queue `<queue>.dlq` bind trực tiếp vào `luma.dead` bằng đúng tên `<queue>`. Consumer retry trong tiến trình `1s -> 5s -> 25s`, sau đó `basic.nack(requeue = false)`. Cấm tuyệt đối trỏ DLX về topic exchange nghiệp vụ.
  2. **Khoảng hẹp PaymentSucceeded sau khi hủy giữ chỗ (`MUST`):** Registration **ack và bỏ qua** khi `reservation.status !== 'HELD'`, ghi log kèm `correlation_id`/`request_id`, không xuất vé và không đổi quota (`BR-RSV-02`). Trong phạm vi 4 tuần `MUST`, trường hợp hiếm này được hoàn tiền qua endpoint vận hành `POST /internal/payments/{id}/refund` (quyền `payment.refund` cấp `EVENT` trên organization tương ứng theo [ADR-0009](0009-payment-service-decisions.md)) để không làm phức tạp thêm topology; hướng tự động hóa bằng queue `payment.refund` bind `reservation.released.v1` được xếp vào `STRETCH` (`PAY-22`).
- **Hệ quả:**
  - Topology RabbitMQ tại [docs/api/messaging.md](../api/messaging.md) được đóng băng ở bản v1 (5 queue nghiệp vụ + 5 DLQ).
  - Mọi service consumer nghiệp vụ giữ `prefetch = 1` (trừ `notification.email` là `10`) và lưu `processed_messages` trong cùng transaction nghiệp vụ.
