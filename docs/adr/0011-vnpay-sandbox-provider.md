# ADR 0011: Cổng thanh toán VNPAY sandbox cho Payment Service (`DEC-22` – `DEC-32`)

- **Trạng thái:** Đề xuất (PROPOSED). Chưa được duyệt; không có code, contract, migration hay cấu hình nào được tạo theo ADR này.
- **Ngày:** 2026-12-10 (Asia/Saigon)
- **Người đề xuất:** Người dùng trong cuộc hội thoại Payment của repository Lamu, yêu cầu “chạy thử VNPAY thật, không sử dụng mã giả hoặc giả định”.
- **Cần duyệt bởi:** Owner Payment, Registration, Gateway và Frontend; nhóm duyệt phạm vi (PAY-23 đang `STRETCH/DEFERRED`, backlog ghi “cần provider decision riêng”).
- **Liên quan:** [ADR-0009](0009-payment-service-decisions.md), [ADR-0010](0010-payment-reliability-and-data-decisions.md), [ADR-0008](0008-messaging-dlq-and-late-refund.md), `docs/architecture.md` quyết định 4 và §3.4, `docs/business-rules.md` BR-PAY-02 / BR-PAY-08.

## Bối cảnh

Baseline đã chấp nhận dùng provider giả lập: `PAYMENT_PROVIDER_MODE=mock` tự chốt `SUCCESS` sau `PAYMENT_MOCK_DELAY_SECONDS` (BR-PAY-02, DEC-12), có endpoint `simulate` ký HMAC cho demo (DEC-05). Không có đường nào để người mua thực sự trả tiền, và frontend hiện in “Môi trường này chưa có cổng thanh toán”.

Yêu cầu mới: kiểm chứng luồng thanh toán với provider thật thay vì giả lập. Kiểm tra môi trường ngày 2026-12-10: repo và `.env` chưa có cấu hình hay mã VNPAY nào.

Ràng buộc thực tế:

1. **Sandbox VNPAY là mức “thật” cao nhất kiểm chứng được.** Sandbox gọi API thật, ký HMAC thật, gọi IPN thật và refund thật, nhưng không di chuyển tiền thật. Production cần hợp đồng merchant với pháp nhân, nằm ngoài phạm vi đồ án.
2. **VNPAY là luồng redirect.** Người mua phải được chuyển sang trang VNPAY bằng URL ký bởi `vnp_HashSecret`, nên frontend cần lấy được URL đó. BR-PAY-08 và catalog §4 hiện cấm frontend gọi Payment.
3. **VNPAY báo kết quả bằng IPN** (server-to-server, GET, phải là HTTPS công khai). Hiện không có endpoint Payment nào nhận lệnh từ bên ngoài mạng nội bộ.
4. **`RESERVATION_HOLD_TTL_SECONDS=120`.** Hai phút là quá ngắn cho người dùng chọn ngân hàng, nhập thẻ và OTP.
5. **VNPAY chỉ hỗ trợ `VND`.** `vnp_Amount` là số nguyên bằng số tiền × 100. Schema `ReservationCreated` hiện cho phép mọi chuỗi 3 ký tự.

Nguồn VNPAY đã đọc ngày 2026-12-10 (tài liệu sandbox chính thức):

- `https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html`: tạo URL thanh toán, checksum, IPN, return URL.
- `https://sandbox.vnpayment.vn/apis/docs/truy-van-hoan-tien/querydr&refund.html`: `querydr` và `refund`.
- `https://sandbox.vnpayment.vn/apis/docs/bang-ma-loi/`: bảng mã lỗi.
- `https://sandbox.vnpayment.vn/apis/vnpay-demo/`: thẻ test.

## Quyết định đề xuất

### DEC-22 — Provider adapter, mock vẫn là mặc định

`PAYMENT_PROVIDER_MODE` nhận `mock` (mặc định, giữ nguyên hành vi hiện tại) hoặc `vnpay_sandbox`. Domain chỉ thấy một port provider gồm: tạo checkout, xác minh callback, truy vấn trạng thái, refund. `mock` tiếp tục là chế độ của CI và mọi gate tự động, vì CI không có secret VNPAY.

`vnpay_sandbox` khởi động fail-fast nếu thiếu hoặc sai cấu hình. Ở chế độ này, `simulate` (DEC-05) trả `404`, và poller settle theo `settlement_due_at` (DEC-12) không chạy: kết quả chỉ đến từ IPN hoặc đối soát (DEC-27). Không có chế độ production trong ADR này.

### DEC-23 — Cấu hình và secret

Các biến dưới đây chỉ có trong `.env` (đã gitignore); `.env.example` chỉ chứa tên biến, giá trị để trống hoặc là URL sandbox công khai.

| Biến                   | Ý nghĩa                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `VNPAY_TMN_CODE`       | Mã website VNPAY cấp, 8 ký tự                                            |
| `VNPAY_HASH_SECRET`    | Khóa HMAC-SHA512; secret, không log, không đưa vào response hay lỗi      |
| `VNPAY_PAYMENT_URL`    | `https://sandbox.vnpayment.vn/paymentv2/vpcpay.html`                     |
| `VNPAY_API_URL`        | `https://sandbox.vnpayment.vn/merchant_webapi/api/transaction`           |
| `VNPAY_RETURN_URL`     | URL trang frontend nhận người mua quay về                                |
| `VNPAY_PUBLIC_IPN_URL` | URL HTTPS công khai trỏ về Gateway, chỉ để ghi nhận và kiểm tra cấu hình |

Cấu hình chỉ chấp nhận host `sandbox.vnpayment.vn` cho hai URL VNPAY, để không vô tình trỏ sang production. Log khởi động chỉ in mode và `VNPAY_TMN_CODE` đã che bớt.

### DEC-24 — Frontend lấy URL thanh toán qua Gateway (sửa BR-PAY-08)

**Phương án chọn (A):** thêm `POST /api/payments/checkout` với body `{reservation_id}`, cần JWT. Gateway route tới `POST /internal/payments/checkout` và chuyển tiếp IP client đã chuẩn hóa (header do Gateway ghi đè, không lấy của client) làm `vnp_IpAddr`.

Payment xử lý như sau:

- Payment phải tồn tại ở `PENDING` và `user_id` phải khớp `X-User-Id`; nếu không thì `404`, để không lộ reservation của người khác.
- Payment đã chốt hoặc đã hết hạn theo DB clock (DEC-21) → `409`.
- Hợp lệ → trả `{payment_id, checkout_url, expires_at}`.

Checkout không đổi trạng thái payment: gọi lại thì nhận URL mới cùng `vnp_TxnRef`, không tạo giao dịch thứ hai. Payment chưa được tạo (event chưa tới) → `409 PAYMENT_NOT_READY`; frontend thử lại có giới hạn.

BR-PAY-08 sửa thành: frontend chỉ được gọi Payment để lấy URL checkout; **kết quả tiền vẫn chỉ tới UI qua `GET /reservations/{id}`** (`payment_status` do Registration chiếu từ event). Return URL của VNPAY trỏ về trang frontend. Trang đó chỉ hiển thị “đang xác nhận” và poll reservation, không tự kết luận thành công từ query string, vì frontend không có secret để kiểm chữ ký.

**Phương án không chọn (B):** Payment phát event mới chứa `checkout_url`, Registration lưu vào reservation, frontend đọc qua `GET /reservations/{id}`. B giữ nguyên BR-PAY-08 nhưng thêm một event contract và thay đổi ở Registration. Nó cũng không có IP client (ReservationCreated không mang IP), và URL ký có thời hạn sẽ nằm trong một service khác. Nhóm có thể chọn B nếu ưu tiên giữ BR-PAY-08 tuyệt đối.

### DEC-25 — Tham số giao dịch VNPAY

| Tham số          | Giá trị                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `vnp_Version`    | `2.1.0`                                                                                   |
| `vnp_Command`    | `pay`                                                                                     |
| `vnp_TxnRef`     | `payments.id` dạng hex 32 ký tự không gạch; ổn định qua mọi lần checkout                  |
| `vnp_Amount`     | `amount × 100` tính bằng số nguyên/decimal, không dùng float                              |
| `vnp_CurrCode`   | `VND`. Payment có `currency ≠ VND` ở mode `vnpay_sandbox` thì checkout trả `409`          |
| `vnp_CreateDate` | Thời điểm checkout, `yyyyMMddHHmmss` theo `Asia/Ho_Chi_Minh`                              |
| `vnp_ExpireDate` | `payments.expires_at` quy đổi `Asia/Ho_Chi_Minh`; VNPAY tự từ chối khi giữ chỗ đã hết hạn |
| `vnp_OrderInfo`  | `Thanh toan dat cho <reservation_id>`: ASCII, không dấu, không ký tự đặc biệt             |
| `vnp_OrderType`  | Mã danh mục theo bảng của VNPAY; chọn mã cụ thể khi triển khai và ghi lại trong docs      |
| `vnp_Locale`     | `vn`                                                                                      |
| `vnp_BankCode`   | Bỏ trống để người mua chọn trên VNPAY                                                     |

`vnp_CreateDate` lần checkout đầu tiên được lưu lại, vì `querydr` và `refund` cần `vnp_TransactionDate` bằng đúng giá trị đó.

### DEC-26 — IPN là nguồn sự thật cho kết quả thanh toán

Gateway mở `GET /api/payments/vnpay/ipn` công khai, không JWT. Gateway xóa mọi header danh tính client gửi lên và chuyển nguyên query string tới `GET /internal/payments/vnpay/ipn`. Payment xử lý theo thứ tự:

1. Kiểm chữ ký HMAC-SHA512 trên các tham số `vnp_*` trừ `vnp_SecureHash` / `vnp_SecureHashType`, so sánh constant-time. Sai → `97`. Cũng kiểm `vnp_TmnCode` là của mình.
2. Tìm payment theo `vnp_TxnRef`. Không có → `01`.
3. So `vnp_Amount` với `amount × 100`. Lệch → `04`.
4. Trong một transaction theo đúng giao thức hiện hành, tức event lock rồi payment lock (DEC-13) và đọc decision clock (DEC-21):
   - Payment đã chốt → `02`, không đổi gì.
   - `vnp_ResponseCode = 00` và `vnp_TransactionStatus = 00`, còn trong hạn, event chưa bị hủy → `SUCCEEDED`, lưu `provider_reference = vnp_TransactionNo` cùng `vnp_PayDate` và `vnp_BankCode`, ghi outbox `PaymentSucceeded`.
   - Thành công nhưng đã quá hạn → giữ BR-PAY-04: ghi `SUCCEEDED`, không phát `PaymentSucceeded`, tạo refund toàn phần qua DEC-28.
   - Thành công nhưng event đã bị hủy (tombstone) → ghi `SUCCEEDED` và refund toàn phần như nhánh `EventCancelled`.
   - Mã khác → `FAILED`, lưu mã VNPAY làm `failure_reason`, ghi outbox `PaymentFailed`.
   - Ghi xong, commit, rồi mới trả `00`.
5. Lỗi hạ tầng (DB không sẵn sàng, timeout) → `99`, để VNPAY gọi lại.

VNPAY gọi lại tối đa 10 lần, cách nhau 5 phút, khi nhận `01/04/97/99` hoặc timeout; `00/02` kết thúc. Vì vậy IPN phải idempotent, nhưng không dùng `processed_messages`: IPN không phải message broker và không có `message_id`. Idempotency đến từ trạng thái kết thúc không đổi được (BR-PAY-03) và lock payment.

Return URL không bao giờ cập nhật trạng thái payment.

### DEC-27 — Đối soát bằng `querydr`

Worker định kỳ chọn payment `PENDING` đã có checkout và đã quá `expires_at` cộng một khoảng chờ IPN, rồi gọi `querydr`. Kết quả áp dụng theo đúng nhánh của DEC-26, cùng giao thức lock. `querydr` báo chưa có giao dịch (`91`), hoặc giao dịch không thành công sau hạn → `FAILED` với lý do `PROVIDER_EXPIRED`. Payment chưa từng checkout và đã hết hạn → `FAILED` mà không cần gọi VNPAY.

Worker này thay vai trò poller mock ở mode `vnpay_sandbox` và là đường duy nhất xử lý khi IPN bị mất (ví dụ tunnel local tắt). Lỗi `94` (trùng request trong 5 phút) và lỗi mạng không đổi trạng thái; worker để lần quét sau thử lại.

### DEC-28 — Refund thật qua `merchant_webapi`

Mọi refund (EventCancelled, late success BR-PAY-04, ops theo DEC-02) gọi VNPAY `refund`:

- `vnp_TransactionType` là `02` khi hoàn toàn phần, `03` khi một phần.
- `vnp_TransactionNo` là `provider_reference`.
- `vnp_TransactionDate` là `vnp_CreateDate` đã lưu.
- `vnp_RequestId` là `refunds.id` dạng hex.

Không gọi HTTP khi đang giữ row/advisory lock (CONSTRAINTS). Vì vậy refund đi theo hai pha:

1. Transaction ghi `refunds` ở `PENDING`, sau đó commit.
2. Gọi VNPAY ngoài transaction.
3. Transaction ngắn chốt `SUCCEEDED`/`FAILED`, ghi outbox `RefundCompleted` khi thành công.

Kết quả không rõ (timeout, `98`, `99`) giữ `PENDING` và đối soát bằng `querydr` theo DEC-15; không tự gửi lại refund khi chưa biết lần trước ra sao. Thêm trạng thái `PENDING` cho `refunds` là thay đổi so với catalog §4 (hiện chỉ `SUCCEEDED | FAILED`) và cần duyệt cùng ADR này.

### DEC-29 — Thời hạn giữ chỗ cho thanh toán thật

Hai phút không đủ cho luồng ngân hàng thật. Đề xuất `RESERVATION_HOLD_TTL_SECONDS=900` (15 phút) khi chạy `vnpay_sandbox`; `mock` giữ 120. Giá trị này thuộc Registration nên cần owner Registration đồng ý. `vnp_ExpireDate` luôn lấy từ `expires_at`, nên VNPAY và Lamu dùng cùng một hạn.

### DEC-30 — Thay đổi schema `payment_db`

Thêm cột vào `payments` (nullable, vì payment mock không có):

- `provider TEXT`: `mock` hoặc `vnpay`.
- `provider_txn_ref TEXT UNIQUE`.
- `provider_create_date TEXT`: `vnp_CreateDate` lần đầu.
- `provider_pay_date TEXT`.
- `provider_bank_code TEXT`.
- `provider_response_code TEXT`.

`refunds` thêm `PENDING` vào tập trạng thái và cột `provider_request_id TEXT UNIQUE`. Không lưu số thẻ, tên chủ thẻ, OTP hay bất kỳ dữ liệu thẻ nào: Lamu không bao giờ nhận được chúng, vì người mua nhập trên trang VNPAY. Migration chỉ thêm (additive), kiểm chứng trên DB trống và DB nâng cấp.

### DEC-31 — Contract và tài liệu phải sửa khi ADR được duyệt

- `payment.openapi.json`: thêm `POST /internal/payments/checkout`, `GET /internal/payments/vnpay/ipn`; `refunds.status` thêm `PENDING`.
- `gateway.openapi.json`: thêm `POST /api/payments/checkout`, `GET /api/payments/vnpay/ipn`.
- `docs/api/catalog.md` §4, §6; BR-PAY-02 (thêm mode `vnpay_sandbox`), BR-PAY-08 (DEC-24); `docs/architecture.md` quyết định 4 và §3.4.
- Event schema giữ nguyên: `PaymentSucceeded`, `PaymentFailed`, `RefundCompleted` không đổi field. Chỉ ở mode `vnpay_sandbox` mới bắt buộc `currency = VND`.
- Frontend: nút “Thanh toán qua VNPAY” trong `BookingPanel`, trang return, bỏ dòng “chưa có cổng thanh toán” ở mode này.
- Runbook: tunnel HTTPS cho IPN khi chạy local, cách xoay `VNPAY_HASH_SECRET`, đối soát refund `PENDING`.

### DEC-32 — Kiểm chứng

- **Unit/integration (CI, không secret):** ký và kiểm chữ ký với vector tự tạo cùng vector lấy từ một giao dịch sandbox thật (không chứa secret); mọi nhánh `RspCode` của IPN; IPN lặp, IPN tới sau hạn, IPN tới sau `EventCancelled`; refund hai pha với kết quả không rõ; `querydr` thay IPN. VNPAY được thay bằng HTTP stub cục bộ đúng format tài liệu.
- **E2E sandbox (thủ công, cần `.env` có secret và tunnel):** đặt vé có phí → checkout → thanh toán bằng thẻ test NCB `9704198526191432198` → IPN thật → vé được phát; các ca thẻ thiếu số dư và thẻ bị khóa → `FAILED`; người mua hủy (`24`); hủy event → refund thật được VNPAY chấp nhận. Evidence ghi `vnp_TransactionNo`, không ghi secret.
- Không coi E2E sandbox là chứng minh cho production.

## Câu hỏi mở cần trả lời trước khi ACCEPTED

1. **Encoding khi ký:** tài liệu VNPAY có mẫu PHP (`urlencode`, khoảng trắng thành `+`) và mẫu Node khác nhau. Phải chốt bằng một giao dịch sandbox thật trước khi viết test vector.
2. **Thuật toán ký cho `querydr`/`refund`:** tài liệu gọi `hashWithSecureType` và trỏ sang trang chuyển đổi thuật toán chưa đọc. Cần xác nhận là HMAC-SHA512.
3. **Nơi khai báo IPN URL:** tài liệu không nói. Cần kiểm tra email đăng ký sandbox hoặc hỏi hỗ trợ VNPAY.
4. **DEC-24:** nhóm chọn A (sửa BR-PAY-08) hay B (thêm event, giữ BR-PAY-08)?
5. **DEC-29:** owner Registration có đồng ý TTL 15 phút ở mode sandbox không?
6. **Phạm vi:** đưa PAY-23 từ `STRETCH/DEFERRED` vào kế hoạch, và đặt trước hay sau PAY-06 (settlement mock)? PAY-06 sẽ phải tách đường settle theo mode nếu ADR này được duyệt.

## Hệ quả

- **Tích cực:** luồng thanh toán được kiểm chứng với provider thật (chữ ký, IPN, đối soát, refund) thay vì chỉ giả lập. Mock vẫn giữ cho CI nên gate tự động không phụ thuộc mạng hay secret.
- **Chi phí:**
  - Thêm hai endpoint qua Gateway, trong đó một endpoint công khai không JWT, chỉ bảo vệ bằng chữ ký.
  - Thêm một worker đối soát, refund hai pha, migration và thay đổi ở Frontend, Registration (TTL) và tài liệu.
- **Rủi ro:**
  - Lộ `VNPAY_HASH_SECRET` thì kẻ tấn công giả được IPN; secret chỉ nằm trong `.env`.
  - IPN không tới được khi chạy local mà thiếu tunnel; DEC-27 bù bằng đối soát.
  - Hành vi sandbox có thể khác production.
  - Refund có kết quả không rõ cần ops xử lý.
- **Không làm:** production VNPAY, provider khác, lưu dữ liệu thẻ, thanh toán trả góp hay QR riêng, thay đổi event schema.
