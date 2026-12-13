# ADR 0012: Cổng thanh toán SePay sandbox (`DEC-33` – `DEC-45`)

- **Trạng thái:** ACCEPTED cho phạm vi sandbox được người dùng phê duyệt trong hội thoại Payment; chưa phải ký nhận của mọi service owner hoặc chấp thuận production.
- **Ngày:** 2026-12-10; cập nhật 2026-12-13 (Asia/Saigon).
- **Phạm vi đã duyệt:** PAY-23 STRETCH, contract, migration, Gateway checkout có JWT, polling không IPN/tunnel, giữ chỗ 900 giây, hoàn tiền `PENDING_MANUAL` và ops xác nhận.
- **Lựa chọn trước:** ADR-0011 VNPAY vẫn là đề xuất lịch sử; không tái sử dụng DEC-22..32, không tự đóng PR #19 hay đổi trạng thái ADR-0011.
- **Liên quan:** [ADR-0008](0008-messaging-dlq-and-late-refund.md), [ADR-0009](0009-payment-service-decisions.md), [ADR-0010](0010-payment-reliability-and-data-decisions.md); BR-PAY-02/04/06/07/08.

## Bối cảnh

Baseline MUST dùng mock. Người dùng yêu cầu QR và tự động kiểm tra với nhà cung cấp, sau đó chọn SePay payment-gateway **sandbox**, không dùng tiền ngân hàng production. Đề xuất ban đầu dùng IPN được thay bằng polling theo lựa chọn trực tiếp của người dùng: chạy local không cần tunnel hoặc public callback. Giữ nguyên database-per-service, event lock trước row lock, clock quyết định một lần sau lock, outbox cùng transaction và không network khi giữ lock.

## Quyết định

### DEC-33 — Provider

Giữ `mock` mặc định và `manual`; thêm `sepay_sandbox`. Mode SePay chạy reconciler, không chạy mock poller, `/simulate` trả 404. CI không cần key SePay; client được kiểm bằng HTTP stub cục bộ, DB/broker thật. Không mở mode production.

### DEC-34 — Cấu hình và secret

Chỉ cho phép `https://pay-sandbox.sepay.vn/v1/checkout/init`, `https://pgapi-sandbox.sepay.vn` và key tiền tố `spsk_test_`; sai cấu hình fail-fast. Secret chỉ lấy từ môi trường, không Git/log/response. Không có IPN secret. Các biến `SEPAY_MERCHANT_ID`, `SEPAY_SECRET_KEY`, `SEPAY_RETURN_URL`, `SEPAY_PAYMENT_METHOD`, `SEPAY_POLL_INTERVAL_SECONDS` (mặc định 5), `SEPAY_TIMEOUT_MS` (5000) được mô tả trong runbook.

### DEC-35 — Checkout và BR-PAY-08

Frontend gọi `POST /api/payments/checkout {reservation_id}` có JWT. Gateway xóa identity giả và chuyển danh tính đã xác thực tới `POST /internal/payments/checkout`. Payment kiểm chủ sở hữu, PENDING và hạn theo DB clock. Thiếu/sai chủ → 404; final/hết hạn → 409; body sai → 400. Chưa nhận `ReservationCreated` cũng trả 404, không có mã PAYMENT_NOT_READY riêng.

Response là form đã ký, không có secret; trình duyệt POST sang hosted checkout. Kết quả tiền vẫn chỉ tới UI qua `GET /api/reservations/{id}`. Return URL không phải bằng chứng thanh toán/hủy.

**Follow-up được người dùng yêu cầu 13/12/2026:** thêm POST /api/payments/cancel → POST /internal/payments/cancel cho chủ checkout đã mở, JWT và owner check. 200 CANCELLED cần provider xác nhận và local failure commit; 202 PROCESSING chưa chắc đã hủy, không lưu ý định hủy/job bền vững mới. Sau apply phải đọc lại committed state và receipt để không báo hủy nếu capture thắng. Nếu đã nhận tiền trả409, vẫn dùng receipt/refund protocol hiện hữu. Không invoice→409 PAYMENT_NOT_READY. HTTP provider ngoài lock; 2s chung cho toàn chu kỳ, Gateway8s, browser10s (frontend proxy8s). Không migration/event schema mới. UI tiếp tục đọc reservation để biết nhả chỗ. Nút hủy giữ chỗ Registration chưa hợp nhất (PAY-22 vẫn ngoài phạm vi).

### DEC-36 — Invoice, tiền và chữ ký

Invoice ổn định là `LAMU` + UUID payment bỏ gạch nối, chữ thường. Chỉ thu VND nguyên dương (tính bằng bigint, không làm tròn phần lẻ). Ký HMAC-SHA256/base64 theo `SEPAY_SIGNED_FIELDS`, bỏ trường rỗng/"0" và không ký trường ngoài danh sách. Không gửi email hoặc customer_id sang SePay.

BANK_TRANSFER đã được kiểm trên hosted QR thật ngày 12/12/2026. Code còn nhận NAPAS_BANK_TRANSFER nhưng chưa được nghiệm thu browser E2E. Không hỗ trợ thẻ/void. Một invoice 36 ký tự đã được chấp nhận; giới hạn tổng quát chưa xác minh.

### DEC-37 — Nguồn xác nhận và receipt ledger

Chỉ API order-detail được xác thực phía máy chủ dùng để ghi nhận tiền. Phải khớp invoice, amount, currency, CAPTURED và một transaction PAYMENT/APPROVED đúng tiền tệ/số tiền. Không tin URL return hay trạng thái do client khai.

`provider_captures` lưu transaction_id duy nhất toàn bảng, payment_id duy nhất, amount/currency/received_at; không lưu payload thô hoặc danh tính người gửi suy đoán. Receipt và thay đổi payment/refund/outbox cùng một transaction dưới event lock rồi payment row lock. Replay cùng receipt không ghi lại; reuse receipt cho payment khác rollback.

### DEC-38 — Polling và hủy

Detail/cancel HTTP chạy ngoài transaction. Quét cả đơn provider chưa đóng dù payment local đã FAILED bởi EventCancelled, để không bỏ tiền đến sau hủy. Đơn chờ quá hạn được gọi cancel rồi đọc lại: vẫn PENDING, lỗi mạng hoặc cancel bị từ chối không đủ để kết luận FAILED; tiếp tục đối soát. CANCELLED có xác nhận mới đóng theo nhánh thất bại. Chưa checkout và quá hạn được xử lý không gọi SePay.

Capture tới sau local FAILED/tombstone vẫn ghi receipt và yêu cầu hoàn toàn phần, không đảo trạng thái final hay phát PaymentSucceeded. Capture tới sau hạn khi còn PENDING dùng nhánh late-success + refund. API không rõ kết quả có thể tiếp tục được poll; backoff/cảnh báo là việc còn mở.

### DEC-39 — TTL

Sandbox dùng 900 giây ở cả Registration và Payment; mock giữ 120. `expires_at` và clock DB quyết định hiệu lực, không giả định provider tự hết hạn đồng thời. Cần bảo toàn mọi khoản nhận sau hạn.

### DEC-40 — Hoàn tiền thủ công

Không có API hoàn chuyển khoản trong tích hợp này. Refund SePay tạo PENDING_MANUAL, chưa phát RefundCompleted. Trần hoàn gồm SUCCEEDED + PENDING_MANUAL. Ops hoàn bên ngoài rồi gọi `POST /internal/payments/refunds/{refundId}/confirm {bank_reference}`; Identity phải cho phép `payment.refund` scope EVENT trước lock. Transaction đổi SUCCEEDED, lưu reference, ghi RefundCompleted. Gọi lại refund đã final → 409.

Actor xác nhận được kiểm quyền nhưng chưa lưu bền vững `confirmed_by`/`confirmed_at`; đây là giới hạn trước production, không đồng nhất với actor tạo yêu cầu refund. Không Idempotency-Key và không trạng thái payment REFUNDED (DEC-15).

### DEC-41 — Migration

Hai migration tiến bổ sung provider metadata, checkout/poll timestamps, provider_closed_at, PENDING_MANUAL và receipt ledger. Thay đề xuất provider_notifications cho IPN bằng provider_captures. Kiểm DB trống và nâng cấp với kỳ vọng snapshot chính xác; không FK chéo service, không payload ngân hàng thô.

### DEC-42 — Contract và tài liệu

Bổ sung checkout Payment/Gateway, confirm refund nội bộ và RefundStatus.PENDING_MANUAL. Không IPN public hoặc đổi event schema. Frontend hosted form và return page poll reservation. Catalog, business rules, runbook, backlog và traceability phải phân biệt sandbox verified với production NOT RUN.

### DEC-43 — Bằng chứng

Browser E2E do agent thực hiện ngày 12/12/2026: QR 2.000 VND → nút Giả lập thanh toán của SePay → API CAPTURED/APPROVED → receipt → Registration CONFIRMED → vé ISSUED. Không phải người dùng tự chuyển tiền hoặc xác nhận thủ công, không có tiền production.

Đơn thứ hai: link hủy chỉ quay về, provider vẫn PENDING. Sau API cancel được người dùng cho phép riêng: CANCELLED → PaymentFailed → Registration RELEASED, quota trả lại. API sandbox không có tên/số tài khoản người gửi. [Báo cáo](../../services/payment-service/docs/PAYMENT_SEPAY_SANDBOX_EVALUATION.md) và Evidence PAY-23 ghi bằng chứng, gate, giới hạn.

### DEC-44 — Phụ thuộc và giới hạn

Relay/Registration saga và late/cancel refund là phụ thuộc của mode. Chưa đóng toàn PAY-20: free, expiry, event cancel, no-oversell, broker-outage/full compensation chưa chạy đủ E2E. Manual refund confirmation có test app + PG/Identity stub, chưa có chuyển hoàn ngân hàng E2E.

Production cần quyết định riêng về key/host, audit hoàn, dữ liệu người gửi, cảnh báo, hạn API, timeout toàn response và kiểm thử tải. Không mở production chỉ bằng đổi URL/key.

### DEC-45 — Hợp nhất hủy tại sự kiện và trước checkout (13/12/2026)

Mode SePay dùng POST Gateway payments/cancel cho cả EventDetail và return, có xác nhận; không fallback Registration DELETE khi provider lỗi/missing/unknown. Chưa checkout chỉ được đóng sau khi khóa event→owned payment và kiểm lại cả provider_order_ref/checkout_started_at, capture và tombstone. Failure, closure và canonical PaymentFailed cùng transaction, event cancellation giữ ưu tiên và không phát PaymentFailed. Chỉ transition thật mới ghi outbox; retry giữ nguyên lý do. Nếu checkout đã bắt đầu trong cuộc đua, đọc lại owner-scoped và chuyển provider protocol, không nhả chỗ sớm. Không migration/intent bền vững mới.

Frontend chia sẻ flight gate đồng bộ, loại response cũ theo phiên/event/reservation/mount; GET reservation quyết định final. Con trỏ sessionStorage chỉ ID, gắn generation+slug+event, được kiểm bằng server và catalog loại vé trước restore; chưa rõ kết quả thì chặn tạo hold mới. Mock/manual giữ luồng cũ. Sandbox ba đơn và test DB khóa có điều khiển được ghi trong Evidence hợp nhất; không coi là đóng PAY-22, toàn PAY-20 hoặc production.

## Phương án đã cân nhắc

- IPN + polling: ít trễ hơn nhưng cần public ingress/secret/replay handling; người dùng chọn chưa làm.
- Polling sandbox (chọn): không tunnel, xác minh qua API nhà cung cấp; đổi lại có độ trễ/tải truy vấn.
- Chỉ mock: tốt cho CI, không đáp ứng hosted QR với provider.
- VNPAY: đề xuất lịch sử, không triển khai ở phạm vi này.

## Hệ quả

Đã kiểm chứng tích hợp sandbox và sổ tiền độc lập trạng thái giữ chỗ. Key giữ phía máy chủ. Hoàn ngân hàng vẫn cần ops; phản hồi sandbox không xác minh được người gửi. Không coi sandbox E2E hoặc một lượt review là production-ready hay ký nhận của cả nhóm.

Bằng chứng follow-up13/12: provider PENDING trước lệnh, CANCELLED sau lệnh UI Lamu, RELEASED; đơn đã trả bị409 và giữ vé. Xem [báo cáo hủy](../../services/payment-service/docs/PAYMENT_SEPAY_CANCELLATION_EVALUATION.md). Chưa production hoặc race ngân hàng thật.
