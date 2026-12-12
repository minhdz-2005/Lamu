# Kiểm chứng luồng mua vé và chuyển khoản SePay — 12/12/2026

## Kết quả thực tế

Luồng trình duyệt → Gateway → Registration → RabbitMQ → Payment → SePay sandbox → polling → Registration → vé đã chạy thành công. Vé thử có giá **2.000 VND**, thời gian giữ chỗ **15 phút**. Ứng dụng sử dụng key sandbox do chủ dự án cung cấp, không dùng kết quả `/simulate` của Payment để xác nhận giao dịch này.

**Phạm vi bằng chứng:** có gọi cổng SePay thử nghiệm thật, hiển thị QR do SePay cung cấp và hoàn tất bằng nút “Giả lập thanh toán” của SePay. Đây không phải chuyển tiền qua tài khoản ngân hàng production. Không quét QR sandbox bằng ứng dụng ngân hàng thật để chuyển tiền.

| Hệ thống | Kết quả đối chiếu |
|---|---|
| SePay | Đơn `CAPTURED`, giao dịch `APPROVED`, `BANK_TRANSFER`, `2000.00 VND` |
| Payment | `SUCCEEDED`, `provider=sepay`, mã giao dịch khớp với SePay |
| Sổ nhận tiền `provider_captures` | Một biên nhận `2000.00 VND`, cùng mã giao dịch |
| Registration | Reservation `CONFIRMED`, `payment_status=SUCCEEDED` |
| Giao diện | Thông báo xác nhận thành công và một vé `ISSUED` |

Mã giữ chỗ: `8c9d404a-cdce-4979-864d-2ae379fd62ef`. Mã đơn: `LAMU0b355757cd334ef0a000119aa8e59e43`. Mã giao dịch SePay: `10b2db58-f630-11f1-8895-0afffe87053b`.

## Ảnh toàn bộ quy trình

Bộ ảnh thật 11 bước và gallery HTML được gửi riêng trong hội thoại dưới dạng LAMU_SEPAY_EVIDENCE.zip; không commit ảnh, key hoặc cấu hình riêng. Các bước: đăng nhập/đăng ký → chọn vé → giữ chỗ → hosted QR → tự xác nhận → vé ISSUED → đơn thứ hai/hộp thoại hủy → return còn chờ → API cancel và RELEASED.

## Xác nhận người chuyển khoản

Đã xác nhận **khoản thanh toán cho đúng đơn** bằng mã đơn, số tiền, tiền tệ và giao dịch `APPROVED` từ API SePay. Đã kiểm tra người mở checkout là chủ reservation thông qua JWT và kiểm tra quyền sở hữu tại Payment.

Chưa xác minh được **danh tính chủ tài khoản ngân hàng gửi tiền**. Phản hồi API sandbox không có tên hoặc số tài khoản người gửi. Tên hiển thị trên trang QR thuộc bên nhận tiền; không thể dùng tên đó làm chứng cứ về người chuyển. Người mua vé và người thực hiện chuyển khoản cũng có thể khác nhau.

## Nhánh hủy

Đơn thứ hai: reservation `85e63357-a504-4caa-9330-11e57e7567a2`, invoice `LAMUfb6af1a6c7774fb1bfc83cbb8cee071d`.

- Người dùng đã cho phép riêng việc hủy đơn sandbox này.
- Nút “Hủy giao dịch” trên trang QR hiển thị hộp thoại; liên kết xác nhận đưa về Lamu. API order-detail sau đó vẫn báo `AUTHENTICATION_NOT_NEEDED`, không phải `CANCELLED`.
- Sau khi gọi API hủy từ Payment, SePay trả chấp nhận hủy và order-detail báo `CANCELLED`. Polling nhận trạng thái đó, Payment phát kết quả thất bại, Registration nhả chỗ, giao diện hiển thị chỗ đã được giải phóng.
- Không coi tham số URL quay về là bằng chứng đã trả tiền hay đã hủy.

## Ưu điểm

- Luồng thành công đi xuyên qua các service thật và được đối chiếu với API nhà cung cấp, thay vì chỉ thay đổi giao diện.
- Người mua thấy QR kèm số tiền và nội dung chuyển khoản; không cần tải biên lai để được phát vé.
- Key ở phía máy chủ. Gateway xác thực JWT, Payment kiểm tra chủ reservation; kết quả tiền lấy từ SePay, không lấy từ URL quay về.
- Mã đơn ổn định khi mở checkout lại. Biên nhận có khóa giao dịch duy nhất để tránh ghi nhận một giao dịch vào hai payment.
- Tiền về trễ hoặc sau khi hủy sự kiện được ghi sổ và tạo `PENDING_MANUAL`; không phát vé sai và không tuyên bố đã hoàn tiền trước khi ops thực hiện.
- Hợp đồng, migration, test DB thật, kiểm tra hoàn tiền và test chống giả mạo danh tính đã được bổ sung.

## Nhược điểm và giới hạn

- Sandbox không chứng minh tiền đã chuyển qua ngân hàng thật. Chưa có bằng chứng production, và không có dữ liệu xác minh tên người gửi.
- Polling có độ trễ (chu kỳ cấu hình 5 giây cộng thời gian xử lý/queue), tốn lượt gọi; batch tuần tự 20 đơn có thể chậm hơn khi nhà cung cấp phản hồi chậm.
- Hủy trên trang SePay chưa hủy đơn ngay ở backend; hiện cần API hủy hoặc chờ hết thời hạn giữ chỗ. Người mua có thể thấy trạng thái chờ dù vừa chọn hủy.
- Giao diện sự kiện chưa khôi phục đầy đủ trạng thái giữ chỗ sau reload/back. Trang quay về có polling nhưng chưa có thao tác tiếp tục thanh toán ngay tại đó.
- Ngân hàng chuyển khoản không có API hoàn tiền trong tích hợp này. Ops vẫn phải trả tiền bên ngoài rồi xác nhận; cần công cụ đối soát và theo dõi các khoản chờ hoàn.
- Chưa có nghiệm thu tải lớn, rate limit SePay production, outage dài hoặc người dùng thật xác nhận checklist bàn giao.

## Phương án cải thiện

| Ưu tiên | Việc thực hiện | Điều kiện nghiệm thu |
|---|---|---|
| P0 — trước dùng tiền thật | Kiểm chứng từng trường phản hồi production, chữ ký, trạng thái, điều kiện hủy và khả năng lấy dữ liệu người gửi với SePay/ngân hàng | Một checklist production được duyệt; không suy đoán tên người gửi từ tên merchant |
| P0 | Trang theo dõi khoản nhận sau hủy/hết hạn và danh sách `PENDING_MANUAL`; nhật ký người xác nhận hoàn, thời điểm và mã chuyển trả | Không bỏ sót khoản nhận; một giao dịch không xác nhận hai lần; đối soát tổng tiền |
| P1 | Luồng “Hủy thanh toán” có chủ sở hữu qua Gateway và backend gọi SePay, kiểm tra lại kết quả | Cancel/payment race không mất tiền; chỉ nhả chỗ khi có kết quả phù hợp; không tin query string |
| P1 | Khôi phục reservation đang HELD sau refresh/back; trang return có nút kiểm tra lại/tiếp tục thanh toán | Reload không tạo reservation mới; người dùng tiếp tục đúng đơn |
| P1 | Backoff có jitter, giới hạn song song, giới hạn lượt gọi, regression test cho timeout body chậm; theo dõi backlog và tuổi đơn | SePay lỗi không tạo vòng lặp nóng; không làm chậm các đơn khác vô hạn |
| P1 | Cảnh báo tiền chờ đối soát, chờ hoàn, DLQ và lỗi provider; retry an toàn theo giao dịch | Dashboard/cảnh báo có người xử lý và runbook rõ |
| P2 | Bổ sung IPN đã xác thực nếu cần rút ngắn độ trễ; polling tiếp tục làm đối soát | IPN trùng/đảo thứ tự vẫn chỉ ghi một lần, không HTTP trong khóa DB |
| P2 | Kiểm thử tải và toàn bộ saga free/failed/expiry/cancel/refund qua Gateway | Bằng chứng tải, không oversell; không tự nhận sandbox thành production-ready |

## Kiểm chứng kỹ thuật

Gate trước phiên này: checkout 705 test, DB 669 test; contract, typecheck, format, diff PASS. Review bổ sung tìm thấy lỗi mất khoản nhận sau hủy và hủy chưa xác nhận; đã thêm test RED và sửa GREEN (25 test tập trung PASS). Lượt review đọc mã tiếp theo không còn HIGH/CRITICAL trong các đường được rà.

Gates cuối 12/12/2026 (tuần tự, source trước mutation và khôi phục nguyên vẹn sau mutation): checkout 52 suites/709 test PASS, coverage Payment 95.43/92.29/96.21/96.26; DB 47 suites/673 PASS; contracts, workspace typecheck, format, frontend typecheck/build (real+sepay), Event PASS. test:m1: 95 suites PASS, 1 suite bỏ qua từ trước; 944 PASS/3 skipped; coverage global 90.61/86.54/87.55/91.60. Frontend unit lượt đầu bị áp NEXT_PUBLIC_AUTH_MODE=real (48 PASS/11 FAIL với fixture mock); gỡ hai biến NEXT_PUBLIC_AUTH_MODE/NEXT_PUBLIC_PAYMENT_PROVIDER và chạy lại nguyên test: 59/59 PASS, không sửa test. Mutation mới R1..R5: 5/5 bị bắt bằng assertion failure; khôi phục rồi focused GREEN 46/46. Audit: 0 critical, 3 high, 18 moderate, 1 low (Prisma/effect HIGH còn mở).

Project thử đã dọn: 0 container/network/volume có label lamu-pay20-spike; giữ .env của người dùng. Bộ ảnh gồm 11 ảnh thật; ảnh số 06 trùng thời điểm trước redirect không dùng làm bằng chứng riêng.

Probe bổ sung 12/12: HTTP stub trả headers rồi giữ body chưa hoàn tất; SepayHttpClient timeout 100 ms đã ngắt đọc sau khoảng 107 ms. Nhận xét timeout không bao trùm body ở bản ghi nháp là không đúng; phần cần bổ sung là regression test tự động và backoff. Không thay mã runtime.
