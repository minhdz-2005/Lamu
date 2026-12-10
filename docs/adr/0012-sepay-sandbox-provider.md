# ADR 0012: Cổng thanh toán SePay sandbox cho Payment Service (`DEC-33` – `DEC-44`)

- **Trạng thái:** Đề xuất (PROPOSED). Chưa được duyệt. Không tạo code, contract, migration hay cấu hình nào theo ADR này.
- **Ngày:** 2026-12-10 (Asia/Saigon)
- **Người đề xuất:** Người dùng trong cuộc hội thoại Payment của repository Lamu. Yêu cầu: thay VNPAY bằng SePay và chạy luồng thật, không giả lập.
- **Thay thế:** ADR-0011 (VNPAY sandbox, PROPOSED, PR #19, chưa từng được duyệt). Khi ADR này được duyệt, ADR-0011 chuyển sang _Bị thay thế_ và PR #19 được đóng, nhưng chỉ khi người dùng đồng ý. Mã `DEC-22`–`DEC-32` của ADR-0011 không được dùng lại.
- **Cần duyệt bởi:** owner Payment, Registration, Gateway và Frontend. Nhóm cũng phải duyệt phạm vi: PAY-23 hiện là `STRETCH/DEFERRED`.
- **Liên quan:** [ADR-0008](0008-messaging-dlq-and-late-refund.md), [ADR-0009](0009-payment-service-decisions.md), [ADR-0010](0010-payment-reliability-and-data-decisions.md); `docs/business-rules.md` BR-PAY-02/04/07/08; `docs/api/catalog.md` §4.

## Bối cảnh

Baseline dùng provider mock. PAY-07/08/09 (PR #21) đã có poller chốt `SUCCEEDED` theo `settlement_due_at`, ghi outbox cùng transaction, đúng thứ tự event lock → row lock → `clock_timestamp()`. Người dùng muốn kiểm chứng với cổng thật và chọn SePay thay VNPAY.

Tài liệu đã đọc ngày 2026-12-10, qua SePay MCP và `developer.sepay.vn`: Cổng thanh toán (bắt đầu nhanh, form thanh toán, luồng thanh toán, chi tiết đơn, hủy đơn, void giao dịch, IPN, sandbox, Node SDK) và SePay Webhooks test mode. Các điểm tóm tắt dưới đây là diễn giải, không phải trích nguyên văn.

1. **Hai môi trường tách biệt.** Sandbox có checkout `https://pay-sandbox.sepay.vn/v1/checkout/init` và API `https://pgapi-sandbox.sepay.vn`. Production dùng `pay.sepay.vn` / `pgapi.sepay.vn`. Mỗi môi trường có cặp `merchant_id` / `secret_key` riêng. Key test có tiền tố `spsk_test_`. Secret chỉ hiện một lần; tạo lại thì key cũ mất hiệu lực ngay.
2. **Checkout là form POST từ trình duyệt.** Form gửi các trường `merchant`, `operation=PURCHASE`, `payment_method`, `order_invoice_number` (duy nhất), `order_amount` (số nguyên VND dạng chuỗi), `currency=VND`, `order_description`, các URL `success_url` / `error_url` / `cancel_url`, kèm `signature`. `signature` là base64 của HMAC-SHA256 ký bằng `secret_key`, tính trên chuỗi `name=value` nối bằng dấu phẩy theo thứ tự cố định. Trường rỗng bị bỏ qua.
3. **IPN** là `POST` JSON tới URL công khai. URL `localhost` hoặc IP nội bộ bị từ chối. IPN gửi header `X-Secret-Key`; khóa IPN khác `secret_key` dùng để ký. Payload có `notification_type` (`ORDER_PAID` hoặc `TRANSACTION_VOID`), `order.order_invoice_number`, `order.order_amount`, `order.order_status`, `transaction.transaction_id` và `transaction.transaction_status` (`APPROVED` hoặc `DECLINED`). Merchant trả HTTP 200. **Tài liệu không nêu chính sách retry hay idempotency.**
4. **API đơn hàng** dùng Basic Auth `merchant_id:secret_key`:
   - `GET /v1/order/detail/{order_invoice_number}`: trả `order_status` (`CAPTURED`, `CANCELLED` hoặc `AUTHENTICATION_NOT_NEEDED` = chờ thanh toán) và danh sách `transactions[]`.
   - `POST /v1/order/cancel`: chỉ áp dụng cho chuyển khoản, và chỉ khi đơn chưa `CAPTURED`.
   - `POST /v1/order/voidTransaction`: chỉ áp dụng cho thẻ, khi đơn đã `CAPTURED` và trước giờ quyết toán (cut-off 16:00).
5. **Không có API hoàn tiền.** `REFUND` chỉ xuất hiện như một giá trị enum; không endpoint nào tạo ra nó. Chuyển khoản đã nhận tiền chỉ hoàn được bằng thao tác thủ công ngoài SePay.
6. **Không có tham số hạn đơn** và không nêu thời gian sống mặc định của đơn. Người mua có thể trả tiền sau khi giữ chỗ hết hạn.
7. **Tài liệu tự mâu thuẫn ở vài chỗ:**
   - Thứ tự trường khi ký: trang form đặt `order_amount` trước `merchant`, mẫu PHP thì ngược lại.
   - Tên gói Node: `sepay-pg-node` hay `sepay-pg-node-sdk`.
   - Tên trạng thái: `CANCELLED` hay `CANCELED`.
   - Trang không có thẻ test hay nút giả lập chuyển khoản cho sandbox cổng thanh toán.
8. **Ràng buộc Lamu không đổi:**
   - `RESERVATION_HOLD_TTL_SECONDS=120`.
   - Không gọi HTTP khi đang giữ lock.
   - Outbox và dedupe ghi cùng transaction với thay đổi domain.
   - BR-PAY-08 cấm frontend gọi Payment.
   - `payments` đã có `provider VARCHAR(32) DEFAULT 'mock'` và `provider_reference`.
9. **Tài khoản SePay đang nối với MCP:** 0 tài khoản ngân hàng, 0 webhook (kiểm ngày 2026-12-10). MCP đọc được đơn cổng thanh toán, giao dịch, nhật ký webhook và gửi lại webhook. MCP không tạo được đơn và không giữ secret.

## Quyết định đề xuất

### DEC-33 — Provider adapter; mock vẫn là mặc định và là chế độ CI

`PAYMENT_PROVIDER_MODE` nhận ba giá trị:

- `mock`: mặc định, hành vi PAY-07 giữ nguyên.
- `manual`: như hiện tại.
- `sepay_sandbox`: chế độ mới.

Domain chỉ thấy một port provider với bốn thao tác: tạo checkout, xác minh thông báo, truy vấn đơn, hủy đơn chưa trả. Không có thao tác refund tự động (xem DEC-40).

Ở `sepay_sandbox`:

- Service fail-fast khi thiếu hoặc sai cấu hình.
- Poller mock (PAY-07) không chạy.
- `simulate` (DEC-05) trả `404`.
- Kết quả thanh toán chỉ đến từ IPN hoặc đối soát (DEC-38).

CI và mọi gate tự động luôn chạy ở `mock`, vì không có secret SePay. ADR này không mở chế độ production.

### DEC-34 — Cấu hình và secret

Các giá trị chỉ nằm trong `.env` (đã gitignore). `.env.example` chỉ có tên biến, để trống giá trị.

| Biến                   | Ý nghĩa                                                                   |
| ---------------------- | ------------------------------------------------------------------------- |
| `SEPAY_MERCHANT_ID`    | Mã merchant sandbox                                                       |
| `SEPAY_SECRET_KEY`     | Khóa ký form và Basic Auth; phải có tiền tố `spsk_test_`                  |
| `SEPAY_IPN_SECRET`     | Khóa IPN do merchant đặt, so khớp với `X-Secret-Key`; tối thiểu 32 byte   |
| `SEPAY_CHECKOUT_URL`   | Chỉ nhận `https://pay-sandbox.sepay.vn/v1/checkout/init`                  |
| `SEPAY_API_URL`        | Chỉ nhận `https://pgapi-sandbox.sepay.vn`                                 |
| `SEPAY_RETURN_URL`     | Trang frontend mà người mua quay về (success, error và cancel dùng chung) |
| `SEPAY_PAYMENT_METHOD` | `BANK_TRANSFER` (mặc định) hoặc `CARD`; xem câu hỏi mở 2                  |

Cấu hình từ chối mọi host không phải sandbox và key `spsk_live_`, để không thể trỏ nhầm sang production. Secret không được log và không xuất hiện trong response hay lỗi. Log khởi động chỉ in mode và `merchant_id` đã che bớt.

### DEC-35 — Frontend lấy form checkout qua Gateway (sửa BR-PAY-08)

**Phương án A (đề xuất):** thêm `POST /api/payments/checkout`, body `{reservation_id}`, bắt buộc JWT. Gateway route sang `POST /internal/payments/checkout`.

Payment xử lý như sau:

- Payment không tồn tại, hoặc `user_id` không khớp `X-User-Id` → `404`, để không lộ reservation của người khác.
- Payment đã chốt, hoặc đã quá hạn theo DB clock (DEC-21) → `409`.
- Payment chưa được tạo vì event chưa tới → `409 PAYMENT_NOT_READY`.
- Hợp lệ → trả `{payment_id, action_url, fields, expires_at}`. `fields` là các trường đã ký (DEC-36). Frontend dựng form ẩn rồi tự submit.

Checkout không đổi trạng thái payment. Gọi lại thì trả cùng `order_invoice_number` và chữ ký mới, không sinh đơn thứ hai.

BR-PAY-08 sửa thành: frontend chỉ gọi Payment để lấy form checkout; **kết quả tiền vẫn chỉ tới UI qua `GET /reservations/{id}`**. Trang return chỉ hiển thị "đang xác nhận" rồi poll reservation. Trang này không suy ra kết quả từ query string, vì tài liệu không nói SePay ký các tham số trên URL return.

**Phương án B:** Payment phát một event mới mang form đã ký; Registration lưu lại; frontend đọc qua reservation. B giữ nguyên BR-PAY-08 nhưng tốn thêm một contract, thêm thay đổi ở Registration, và phải lưu chữ ký ở service khác.

### DEC-36 — Ánh xạ đơn SePay

| Trường                 | Giá trị                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `operation`            | `PURCHASE`                                                                                                     |
| `order_invoice_number` | `LAMU` + `payments.id` dạng hex 32 ký tự; ổn định qua mọi lần checkout. Giới hạn độ dài chưa rõ (câu hỏi mở 3) |
| `order_amount`         | Phần nguyên của `amount`, tính bằng `bigint` (`domain/money.ts`). Phần lẻ khác `.00` → checkout `409`          |
| `currency`             | `VND`. Nếu `currency ≠ VND` → `409`                                                                            |
| `order_description`    | `Thanh toan dat cho <reservation_id>`, chỉ ASCII                                                               |
| `payment_method`       | Lấy từ `SEPAY_PAYMENT_METHOD`                                                                                  |
| `customer_id`          | Bỏ trống, không gửi `user_id` hay email sang SePay                                                             |
| `success/error/cancel` | `SEPAY_RETURN_URL` kèm `?reservation_id=`                                                                      |
| `signature`            | HMAC-SHA256 → base64, theo thứ tự trường đã chốt bằng test vector (câu hỏi mở 1)                               |

Payment tự ký bằng hàm thuần (`node:crypto`), không phụ thuộc SDK. Lý do: tài liệu không thống nhất tên gói và thứ tự trường, còn hàm thuần thì test được bằng vector cố định. SDK chỉ dùng làm đối chứng khi chốt vector.

### DEC-37 — IPN là nguồn sự thật cho kết quả

Gateway mở `POST /api/payments/sepay/ipn` công khai, không cần JWT. Gateway xóa mọi header danh tính client gửi lên. Gateway giữ `X-Secret-Key`, giới hạn body 64 KiB, rồi chuyển tiếp tới `POST /internal/payments/sepay/ipn`.

Payment xử lý theo thứ tự:

1. So `X-Secret-Key` với `SEPAY_IPN_SECRET` bằng phép so sánh constant-time. Sai → `401`, không đọc DB.
2. Kiểm schema payload. `order_invoice_number` phải có tiền tố `LAMU` và tra được ra payment; không thấy → `404`. `order_amount` khác `amount` → `409` và ghi log tĩnh. `order_currency` khác `VND` → `409`.
3. Thực hiện trong **một transaction** theo giao thức PAY-07: event lock → `FOR UPDATE` (chờ, không `SKIP LOCKED`) → đọc tombstone → `clock_timestamp()` một lần → `decideSettlement` → `finalizePayment`:
   - `ORDER_PAID` + `APPROVED`, còn hạn, event chưa hủy → `SUCCEEDED`, `provider_reference = transaction.transaction_id`, ghi outbox `PaymentSucceeded`.
   - `ORDER_PAID` + `DECLINED` → `FAILED`, lý do `PROVIDER_DECLINED`, ghi outbox `PaymentFailed`.
   - Thành công nhưng quá hạn, hoặc event đã hủy → ghi `SUCCEEDED`, không phát `PaymentSucceeded`, tạo yêu cầu hoàn tiền thủ công (DEC-40). Đây là nhánh BR-PAY-04 mà PAY-14 phải hoàn thiện; trước khi có PAY-14, mode `sepay_sandbox` không được bật.
   - `TRANSACTION_VOID` → xử lý ở DEC-40.
   - Payment đã chốt → không đổi gì, trả `200`. Đây là no-op, nên SePay gửi lại cũng an toàn.
4. Commit xong mới trả `200 {"success": true}`. Lỗi hạ tầng → `503`, để SePay gửi lại, nếu SePay có retry (chưa rõ).

**Dedupe:** lưu `transaction.transaction_id` vào bảng mới `provider_notifications` (`UNIQUE(provider, notification_key)`), ghi cùng transaction với thay đổi domain. Đây là tương đương của `processed_messages` cho kênh HTTP. Lý do: payment đã chốt không đủ để phân biệt "IPN lặp" với "IPN thứ hai khác loại", ví dụ `TRANSACTION_VOID` tới sau `ORDER_PAID`.

URL return không bao giờ cập nhật trạng thái payment.

### DEC-38 — Đối soát chủ động thay cho retry chưa rõ

Vì không biết SePay có gửi lại IPN hay không, một worker đối soát (thay poller mock ở mode này) quét các payment `PENDING` đã từng checkout:

- **Trước hạn:** sau mỗi khoảng cố định (đề xuất 30 s), gọi `GET /v1/order/detail/{order_invoice_number}` **ngoài transaction**. Thấy `CAPTURED` với giao dịch `APPROVED` → áp dụng đúng nhánh của DEC-37, coi như một IPN tổng hợp có `notification_key = transaction.id`.
- **Tại hoặc sau `expires_at`:** gọi `POST /v1/order/cancel` (chuyển khoản), ngoài lock.
  - Hủy thành công, hoặc đơn chưa từng tồn tại → transaction ngắn chuyển payment sang `FAILED` với lý do `PAYMENT_EXPIRED` và ghi `PaymentFailed`.
  - Hủy thất bại vì đơn đã `CAPTURED` (khách trả sát giờ) → đi nhánh thành công quá hạn của DEC-37.
- Payment chưa từng checkout và đã hết hạn → `FAILED` ngay, không gọi SePay.

Lỗi mạng, `429` hay `5xx` không đổi trạng thái; lần quét sau thử lại. HTTP không bao giờ chạy trong lúc giữ lock.

### DEC-39 — Thời hạn giữ chỗ

Hai phút không đủ để người mua quét QR và chuyển khoản. Đề xuất `RESERVATION_HOLD_TTL_SECONDS=900` khi chạy `sepay_sandbox`; mode `mock` giữ 120. Giá trị này thuộc Registration nên cần owner Registration đồng ý.

Hạn được giữ bằng `expires_at` cộng việc hủy đơn chủ động (DEC-38), vì SePay không nhận tham số hạn.

### DEC-40 — Hoàn tiền: thủ công có kiểm soát, không giả vờ tự động

SePay không có API hoàn tiền cho chuyển khoản. Vì vậy mọi yêu cầu hoàn tiền ở mode này đều thành **refund thủ công hai bước**. Nguồn yêu cầu gồm: hủy event, thành công quá hạn (BR-PAY-04) và ops (DEC-02/DEC-20).

1. Transaction ghi `refunds` với trạng thái `PENDING_MANUAL` (số tiền, lý do), rồi commit. Bước này không phát `RefundCompleted` và không gọi HTTP.
2. Ops chuyển khoản hoàn lại ngoài hệ thống, rồi xác nhận qua endpoint nội bộ có kiểm quyền `payment.refund`, kèm mã giao dịch ngân hàng. Transaction ngắn chuyển refund sang `SUCCEEDED`, lưu `provider_reference` và ghi outbox `RefundCompleted`. Ràng buộc BR-PAY-07 vẫn giữ: tổng refund `SUCCEEDED` cộng `PENDING_MANUAL` không vượt `amount`.

Với `payment_method=CARD`, nếu IPN chưa quá cut-off thì có thể gọi `voidTransaction`, rồi chờ `TRANSACTION_VOID` để chốt refund. Phần này tùy chọn; chỉ làm nếu câu hỏi mở 2 chọn có thẻ.

Thêm trạng thái refund `PENDING_MANUAL` là thay đổi so với catalog §4 (hiện chỉ có `SUCCEEDED | FAILED`). Thay đổi này cần duyệt cùng ADR. Phương án thay thế bị loại: ghi `SUCCEEDED` khi tiền chưa thực sự hoàn, vì như vậy là sai sổ sách.

### DEC-41 — Thay đổi `payment_db`

Mọi migration chỉ thêm (additive) và được kiểm trên DB trống lẫn DB nâng cấp:

- `payments`:
  - `provider` (đã có) nhận thêm `sepay`.
  - Thêm `provider_order_ref TEXT UNIQUE NULL` (giá trị `order_invoice_number`).
  - Thêm `checkout_started_at TIMESTAMPTZ NULL`.
- Bảng mới `provider_notifications(provider, notification_key, payment_id, received_at)` với `UNIQUE(provider, notification_key)`. Chỉ lưu khóa dedupe; không lưu payload thô vì payload có thể chứa thông tin cá nhân như IP hay user agent.
- `refunds`:
  - Trạng thái thêm `PENDING_MANUAL`.
  - Trigger chặn chuyển ngược từ `SUCCEEDED`.
  - Thêm `confirmed_by UUID NULL`, `confirmed_at TIMESTAMPTZ NULL`.

Không lưu số thẻ, tên chủ thẻ hay bất kỳ dữ liệu thẻ nào. Các trường `card_*` trong IPN bị bỏ qua.

### DEC-42 — Contract và tài liệu phải sửa khi được duyệt

- `payment.openapi.json`:
  - Thêm `POST /internal/payments/checkout`.
  - Thêm `POST /internal/payments/sepay/ipn`.
  - Thêm `POST /internal/payments/refunds/{refundId}/confirm`.
  - `refunds.status` thêm `PENDING_MANUAL`.
- `gateway.openapi.json`: thêm `POST /api/payments/checkout` và `POST /api/payments/sepay/ipn`.
- `docs/api/catalog.md` §4/§6, BR-PAY-02 (mode mới), BR-PAY-04 (refund thủ công ở mode SePay), BR-PAY-07, BR-PAY-08 (DEC-35), `docs/architecture.md` quyết định 4 và §3.4.
- Event schema giữ nguyên. Riêng `RefundCompleted` chỉ phát khi refund đã `SUCCEEDED` thật.
- Frontend: nút "Thanh toán qua SePay" trong `BookingPanel` và trang return "đang xác nhận".
- Runbook:
  - Tunnel HTTPS cho IPN khi chạy local.
  - Cấu hình IPN Secret Key trên my.sepay.vn.
  - Xoay key.
  - Xử lý refund `PENDING_MANUAL`.
  - Đối soát bằng SePay MCP (`list_pg_orders`, `get_pg_order`).

### DEC-43 — Kiểm chứng

- **Tự động (CI, không secret):**
  - Ký form theo vector cố định, gồm một vector lấy từ một đơn sandbox thật nhưng không chứa secret.
  - Mọi nhánh của IPN: sai key, không thấy đơn, lệch tiền, lặp, tới sau hạn, tới sau `EventCancelled`, void.
  - Đối soát thay IPN; hủy đơn đúng lúc khách trả.
  - Refund thủ công và trần BR-PAY-07.
  - SePay được thay bằng HTTP stub cục bộ đúng format tài liệu.
  - DB và broker vẫn chạy thật như PAY-07.
- **E2E sandbox (thủ công, cần `.env` có key và tunnel):**
  - Đặt vé có phí → checkout → trả trên trang sandbox → IPN thật → vé được phát.
  - Hủy trên trang SePay → hết hạn → `FAILED`.
  - Trả sau hạn → refund `PENDING_MANUAL`.
  - Evidence gồm `order_invoice_number` và `transaction_id`, kèm bản ghi đối chiếu qua SePay MCP. Evidence không chứa secret.
- E2E sandbox không được coi là bằng chứng cho production.

### DEC-44 — Thứ tự triển khai

Thứ tự triển khai:

1. ADR này được duyệt.
2. PAY-10 (relay), vì kết quả phải tới được Registration.
3. PAY-13/14 (refund và nhánh quá hạn).
4. Adapter SePay (PAY-23).

Bật `sepay_sandbox` trước PAY-10/14 sẽ tạo tiền "đã nhận nhưng không ai biết". Vì vậy cấu hình từ chối mode này cho tới khi các phần phụ thuộc có mặt.

## Phương án đã cân nhắc

| Phương án                                  | Độ phức tạp | Thực tế kiểm chứng                         | Hoàn tiền               | Ghi chú                                                                            |
| ------------------------------------------ | ----------- | ------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------- |
| **SePay Cổng thanh toán sandbox (chọn)**   | Trung bình  | Chữ ký, IPN, API đơn thật; không tiền thật | Thủ công (không có API) | Có MCP để đối soát; người dùng đã chọn                                             |
| SePay Webhooks test mode (biến động số dư) | Thấp        | Webhook thật từ giao dịch mô phỏng         | Thủ công                | Không có đơn, phải khớp tiền theo nội dung chuyển khoản; dễ nhầm, không có hủy đơn |
| VNPAY sandbox (ADR-0011)                   | Trung bình  | Có API refund                              | Tự động                 | Đăng ký merchant test chưa xong; người dùng đã bỏ                                  |
| Chỉ giữ mock                               | Thấp        | Không có provider thật                     | Nội bộ                  | Không đáp ứng yêu cầu chạy thật                                                    |

**Đánh đổi chính:** SePay sandbox cho chữ ký, IPN và API đơn hàng thật, lại có MCP để đối chiếu. Cái giá là không có refund tự động và không có hạn đơn. ADR bù bằng hai cơ chế: hủy đơn chủ động (DEC-38) và refund thủ công có trạng thái riêng (DEC-40). Webhooks test mode đơn giản hơn nhưng phải khớp tiền theo chuỗi nội dung do người chuyển nhập. Cách đó yếu hơn khóa đơn `order_invoice_number`, nên chỉ nên dùng làm công cụ thử phụ.

## Câu hỏi mở cần trả lời trước khi ACCEPTED

1. **Thứ tự trường khi ký** (trang form và mẫu PHP khác nhau): chốt bằng một đơn sandbox thật, đối chiếu với SDK.
2. **Phương thức thanh toán ở sandbox:** sandbox cổng thanh toán hoàn tất đơn bằng cách nào (thẻ test, nút giả lập chuyển khoản)? Tài liệu không nói. Chọn `BANK_TRANSFER`, `CARD` hay cả hai?
3. **Giới hạn độ dài và ký tự** của `order_invoice_number`.
4. **SePay có gửi lại IPN không**, bao nhiêu lần, khi gặp mã HTTP nào? Ảnh hưởng tới chu kỳ đối soát của DEC-38.
5. **DEC-35:** nhóm chọn A (sửa BR-PAY-08) hay B?
6. **DEC-39:** Registration có đồng ý TTL 15 phút ở mode sandbox không?
7. **DEC-40:** chấp nhận refund thủ công `PENDING_MANUAL`, hay giới hạn mode SePay chỉ cho thẻ để dùng void?
8. **Phạm vi:** đưa PAY-23 từ `STRETCH/DEFERRED` vào kế hoạch theo thứ tự DEC-44.

## Hệ quả

- **Tích cực:**
  - Kiểm chứng được chữ ký, IPN và đối soát với cổng thật.
  - Mock vẫn là chế độ của CI, nên gate tự động không phụ thuộc mạng hay secret.
  - Use case settle của PAY-07 được dùng lại nguyên vẹn cho IPN.
- **Chi phí:**
  - Thêm một endpoint công khai không JWT, chỉ được bảo vệ bằng secret header.
  - Thêm một worker đối soát, bảng dedupe, trạng thái refund mới, migration, và thay đổi ở Frontend, Registration (TTL) cùng tài liệu.
- **Rủi ro:**
  - Lộ `SEPAY_IPN_SECRET` thì kẻ tấn công giả được IPN. Header secret yếu hơn chữ ký trên payload; giảm thiểu bằng đối soát `order/detail` trước khi phát vé. Có nên bắt buộc kiểm chéo cho mọi IPN thành công hay không là chi tiết cần chốt khi triển khai.
  - Khách trả sau hạn thì cần ops hoàn tiền thủ công.
  - Hành vi sandbox có thể khác production.
- **Không làm:** production SePay, thanh toán định kỳ, lưu dữ liệu thẻ, đổi event schema, dùng SePay Webhooks test mode làm luồng chính.
