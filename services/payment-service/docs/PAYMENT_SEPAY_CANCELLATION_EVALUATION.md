# Hủy thanh toán SePay qua backend — 13/12/2026

Luồng người mua trên trình duyệt đã chạy thành công với key sandbox phía máy chủ. Không dùng Payment simulate và không chuyển tiền production.

## Kết quả đối chiếu

| Bước | Kết quả thực tế |
|---|---|
| Giữ chỗ | Vé 2.000 VND, TTL 900 giây, quota ban đầu 3 |
| Hosted checkout | QR SePay cho invoice LAMUbe56735ddda7469f91ad34e3f21c7d17 |
| Quay về | Hộp thoại SePay nói chỉ chuyển hướng về nhà bán hàng; Lamu vẫn hiển thị HELD |
| Xác nhận hủy tại Lamu | POST /api/payments/cancel có JWT → backend gọi SePay rồi đọc lại → 200 CANCELLED |
| Saga | Payment FAILED/PROVIDER_CANCELLED, đúng một PaymentFailed đã publish; Registration RELEASED/FAILED |
| Quota sau hủy | capacity3/sold0/reserved0/available3; không có vé, capture hoặc refund |
| Gọi hủy lại | 200 CANCELLED, không tạo event hoặc giao dịch mới |
| Đơn đối chứng đã trả | Invoice LAMUe2acbaae0a634a1b952bf646a7879020, CAPTURED/APPROVED, đúng một receipt |
| Hủy sau khi trả | Backend 409 PAYMENT_NOT_PENDING; UI không còn nút hủy; reservation CONFIRMED và vé còn hiệu lực |
| Quota cuối | capacity3/sold1/reserved0/available2 |

Reservation hủy: `2f1ab96b-2f9c-475f-9e1b-02e39e93afb1`. Reservation đối chứng: `ae6a5b6a-db3c-4145-a788-3201c4f6ce12`. Giao dịch đối chứng SePay: `d7f77d42-f65c-11f1-8895-0afffe87053b`.

Bộ ảnh 20 ảnh thật và JSON đối chiếu được gửi riêng trong hội thoại/ZIP, không commit ảnh, key hoặc cấu hình riêng.

## Cách xử lý và bảo đảm

- Chỉ người sở hữu reservation mới được gọi; Gateway xác thực JWT và ghi đè identity headers. Người khác/không tìm thấy → cùng 404, không gọi provider.
- Đây là hủy checkout SePay đã mở. Chưa có invoice → 409 PAYMENT_NOT_READY; không tự chuyển sang luồng hủy giữ chỗ trước checkout.
- 200 CANCELLED chỉ khi provider đã xác nhận hủy và local failure đã commit. UI vẫn chờ GET reservation để biết đã nhả quota.
- 202 PROCESSING là kết quả chưa chắc chắn. Không đóng provider, không chuyển FAILED, không hứa đã nhả chỗ. Người mua có thể thử lại; không có cancellation job/intent bền vững mới.
- Nếu provider hoặc worker xác nhận thu tiền trong cuộc đua, dùng receipt/settlement đã có và trả 409, không làm mất tiền/biên nhận hoặc tự phát lệnh refund sai.
- HTTP ngoài lock; mutation/outbox dùng event lock → payment row lock → decision clock theo protocol có sẵn. Không migration hoặc event schema mới.
- Toàn chu kỳ provider dùng chung deadline 2 giây; Gateway cho route hủy 8 giây, frontend proxy 8 giây, browser 10 giây. Timeout là kết quả chưa biết, cần đọc lại/retry; không coi timeout là đã hủy.

## Ưu điểm

Nút hủy giờ thực sự điều khiển backend/provider; không còn nhầm liên kết quay về là đã hủy. Có xác nhận trước khi gửi, chặn bấm lặp, và vẫn lấy trạng thái vé/quota từ Registration. Chống cuộc đua capture/cancel bằng đối soát và đọc trạng thái đã commit. Retry không tạo nhiều PaymentFailed.

## Hạn chế và cải thiện

| Ưu tiên | Hạn chế | Cải thiện / nghiệm thu |
|---|---|---|
| P1 | 202 không lưu ý định hủy bền vững; đóng trang có thể cần chờ expiry hoặc thử lại | Nếu cần tự retry hủy trước expiry sau restart, thiết kế cancellation intent có migration được duyệt; test restart/provider outage |
| P1 | Deadline provider 2s có thể chặt khi mạng chậm; transport timeout vẫn là unknown | Đo p95/p99, bổ sung metric và chính sách retry/backoff; không nhả chỗ dựa trên timeout |
| P1 | Sau RELEASED giao diện dùng thông báo FAILED chung, chưa thể hiện rõ lý do hủy của người mua | Cải thiện copy/nguồn lý do đã được xác minh; reload vẫn hiển thị đúng, không tin URL |
| P1 | Nút Hủy giữ chỗ trên trang sự kiện vẫn là luồng Registration hiện hữu; chưa hợp nhất với hủy SePay trên return page | Thiết kế chung khi có nhu cầu; bảo vệ checkout/cancel race, không làm mất khoản nhận muộn. Không coi task này đã đóng khoảng thu tiền sau ReservationReleased (PAY-22) |
| P0 trước tiền thật | Chưa kiểm chứng production, dữ liệu người gửi và hoàn tiền ngân hàng | Review production riêng, audit hoàn tiền và đối soát; không mở live bằng đổi key/host |

Tranh chấp chính xác capture/cancel, provider lỗi/chờ/missing, recovery closure và concurrent cancels được kiểm bằng app + PostgreSQL thật với provider điều khiển trong test. Sandbox browser chứng minh nhánh hủy pending và từ chối hủy đơn đã trả; không tuyên bố đã tái tạo cuộc đua ngân hàng thật.

## Test và trạng thái bàn giao

Focused GREEN 74 test; frontend 66/66. RED API có 9 failure 404 trước khi nối controller; RED client 5 failure do còn che HTTP401/403/408/429 và bỏ signal; unit RED thiếu use case trước implementation; frontend/Gateway có RED riêng. Mutation C1..C7: 7/7 bị bắt bằng assertion, source khôi phục nguyên byte trước build sandbox. Review đọc mã không có HIGH/CRITICAL trong đường đã rà.

Checkout 54 suites/736 tests PASS (Payment coverage statements/branches/functions/lines 95.43/92.50/96.29/96.41); DB 49 suites/700 tests PASS (95.30/92.17/96.29/96.27). Contracts, workspace typecheck, format, diff, frontend typecheck, frontend 66/66 và build real+sepay PASS. test:m1: 97 suites PASS, một suite skipped từ baseline; 977 PASS/3 skipped (global 90.70/86.76/87.67/91.75). Chạy tuần tự một lượt; không hạ ngưỡng hoặc thêm skip. Audit: 0 CRITICAL, 3 HIGH, 18 MODERATE và 1 LOW; các cảnh báo phụ thuộc vẫn còn mở. Stack sandbox vừa chạy đã dọn 0 container/network/volume đúng project; không xóa .env, không đụng hotel hoặc stack demo.

## Đối chiếu bổ sung trước/sau backend

Một lượt stack mới, chỉ thêm bằng chứng trên cùng mã đã qua gate. Reservation `6ae70654-3eae-428c-b2bd-b86d763d39b0`, invoice `LAMU02d9d5c474924bde82ca6d20b65e6149`:

1. Mở QR SePay rồi đi tới return URL do checkout cung cấp, **không bấm hủy trên SePay**.
2. API trước lệnh: AUTHENTICATION_NOT_NEEDED, Payment PENDING, provider chưa đóng, 0 capture, outbox rỗng.
3. Bấm Xác nhận hủy trên Lamu → POST Gateway → 200 CANCELLED.
4. API sau lệnh: SePay CANCELLED, Payment FAILED/PROVIDER_CANCELLED, provider đóng, 0 capture, đúng một PaymentFailed đã publish; Registration RELEASED/FAILED; quota3/0/0/3.

Bốn ảnh 17–20 và JSON before/after/command/saga bổ sung bằng chứng backend chủ động đổi trạng thái provider, tách khỏi liên kết quay về của SePay. Lượt này có dữ liệu riêng với lượt hai đơn ở trên; không trộn quota của hai lượt.
