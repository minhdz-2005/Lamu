# Phân Tích Yêu Cầu Nghiệp Vụ & Phi Nghiệp Vụ — Payment Service

- **Đối tượng kiểm chứng:** `Lamu_Payment_Product_Backlog.xlsx` & `Lamu_Payment_Product_Backlog.docx` đối chiếu với [business-rules.md](../../../docs/business-rules.md) (`BR-PAY-01..08`, `BR-ASY-01..06`, `BR-RBAC-01..02`, `BR-FMT-*`).

## 1. Tổng hợp yêu cầu nghiệp vụ cốt lõi (MUST)

| Mã BR | Yêu cầu từ Backlog / Tài liệu gốc | Ánh xạ thiết kế Payment |
|---|---|---|
| `BR-PAY-01` | Vé miễn phí (`0.00`) không tạo payment; chỉ vé có phí mới qua Payment | Registration chỉ phát `ReservationCreated` khi `total_amount > 0`; Payment vẫn validate `total_amount > 0.00`. |
| `BR-PAY-02` | Mỗi reservation tối đa 1 payment (`reservation_id UNIQUE`) | Cột `payments.reservation_id UUID UNIQUE`; consumer `ReservationCreated` xử lý idempotent. |
| `BR-PAY-03` | Chế độ `mock` tự chốt `SUCCEEDED` sau `PAYMENT_MOCK_DELAY_SECONDS`; chế độ `manual` chờ `/simulate` | Scheduler (`FOR UPDATE SKIP LOCKED`) quét các payment `PENDING` có `settlement_due_at <= now()`. |
| `BR-PAY-04` | Đã chốt `SUCCEEDED`/`FAILED` là bất biến (409 nếu `/simulate` lại) | State machine kiểm điều kiện chuyển trạng thái trong transaction. |
| `BR-PAY-05` | Nếu quá hạn giữ chỗ (`now > expires_at`) khi chốt `SUCCESS` | Payment không phát `PaymentSucceeded`; ghi `SUCCEEDED` + tự tạo bản ghi `refunds` 100% + phát `RefundCompleted` (`DEC-01`, `messaging.md` §9). |
| `BR-PAY-06` | Nếu nhận `EventCancelled` | Lưu `cancelled_events` (`DEC-03`), hoàn 100% số dư còn lại cho mọi giao dịch `SUCCEEDED` cùng `event_id` (kể cả đã hoàn một phần trước đó) và chuyển `PENDING -> FAILED` nội bộ (`DEC-08`). |
| `BR-PAY-07` | `POST /internal/payments/{id}/refund` hỗ trợ hoàn toàn phần/một phần | Yêu cầu `X-User-Id` (`DEC-10`), check quyền `payment.refund` scope `EVENT` qua Identity (`DEC-09`); tổng refund `<= payment.amount`; rỗng = `remaining` (`DEC-04`). |
| `BR-PAY-08` | Endpoint Payment là nội bộ | `/internal/payments/*` chỉ chạy trên mạng nội bộ, `/simulate` bảo vệ bởi HMAC-SHA256 (`DEC-05`). |

## 2. Yêu cầu phi nghiệp vụ (Non-Functional)

1. **Idempotency & At-Least-Once Delivery:** Bảng `processed_messages(message_id UUID PK)` chống trùng trong cùng transaction với cập nhật domain (`BR-ASY-03`).
2. **Độ tin cậy xuất bản (Transactional Outbox):** Bảng `outbox_events` có `id BIGSERIAL PRIMARY KEY` đảm bảo thứ tự FIFO cho worker publish với RabbitMQ Publisher Confirms (`BR-ASY-01`, `DEC-01`).
3. **Retry & DLQ:** Thử lại in-process `1s -> 5s -> 25s`, quá 3 lần đẩy `nack(requeue=false)` vào `luma.dead` (`ADR-0008`).
4. **Độ chính xác tiền tệ:** Dùng PostgreSQL `NUMERIC(12,2)` và chuẩn hóa string decimal `^\d+\.\d{2}$` qua kiểu `bigint` (minor units x100) ở lớp domain để không sai số dấu phẩy động (`BR-FMT-13..14`).
5. **Độ sẵn sàng & quan sát:** Expose `GET /healthz`, `GET /readyz` (DB + broker), log JSON chuẩn có `request_id` / `correlation_id`, tuyệt đối không log secret hay stack trace thô ra API.
