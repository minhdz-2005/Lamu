# Chờ checkout và thử lại — 13/12/2026

Giao diện hiện giải thích lúc thanh toán chưa sẵn sàng, thử lại có giới hạn và giữ nguyên reservation. Đã chạy trên stack PostgreSQL/RabbitMQ thật và SePay sandbox. Không dùng endpoint simulate của Payment hay chuyển tiền ngân hàng production.

## Hành vi mới

- Checkout trả 404 được thử lại tối đa 6 lần. Các khoảng chờ là 0,5 / 1 / 2 / 3 / 4 giây; ngân sách tổng cho POST và chờ là 12 giây. Sáu là giới hạn tối đa, không hứa luôn gửi đủ sáu lần nếu request chậm.
- Thông báo “Đang chuẩn bị thanh toán…” có tiến trình và vùng thông báo hỗ trợ trình đọc màn hình. Hết lượt hoặc hết ngân sách thì có nút thử lại cùng giữ chỗ, không dùng thông báo “không tìm thấy dữ liệu”.
- Nút Thử lại sau khi hết lượt/ngân sách và đường khôi phục chuyển trang đọc GET reservation trước. Lỗi mạng hoặc form không hợp lệ hiển thị BookingError; nút thanh toán thông thường có thể chuẩn bị lại mà không có GET preflight riêng. GET này có timeout client hiện hữu 10 giây và nằm ngoài ngân sách 12 giây của helper. Không tạo reservation mới hoặc chuyển sang DELETE khi checkout lỗi.
- Chỉ helper readiness tự retry 404. Các lỗi khác không bị helper gửi lại; cơ chế refresh đăng nhập hiện hữu của API client vẫn độc lập, nên không tuyên bố mọi 401 chỉ có một HTTP request.
- Khi server báo terminal, checkout bị vô hiệu và hủy ngay trước khi đợi tải vé. Hết hạn theo đồng hồ client chỉ dừng mở checkout; không tự quyết định RELEASED hoặc xóa con trỏ giữ chỗ.
- Sau khi gửi form, chặn thao tác song song trong lúc chuyển trang. Nếu trang còn mở sau 5 giây, người dùng có đường khôi phục bằng GET trước khi thử lại. Quay lại bằng lịch sử trình duyệt cũng phải kiểm tra lại trạng thái.

Đường hủy SePay trước đó không đổi chính sách retry: tối đa 3 lần với tổng thời gian chờ 900 ms. Không thêm backend API, migration hoặc tác vụ retry bền vững.

## Bằng chứng thực tế: hai lượt dữ liệu riêng

| Lượt                               | Kết quả quan sát                                                                                                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker Payment tạm dừng            | Reservation `4a8d61da-6d71-4a48-85a0-4140bd611b94`. Hai chu kỳ có sáu 404 mỗi chu kỳ, cùng một ID. Nút hủy bị khóa khi đang chuẩn bị; hết lượt vẫn giữ đơn và cho thử lại.                                                                         |
| Worker khởi động chậm              | Lượt thử tiếp theo hết ngân sách trước khi worker sẵn sàng. Không tăng timeout để ép thành công. Sau đó lúc chuyển sang nhà cung cấp gặp `ERR_NETWORK_CHANGED`; chưa có ảnh QR hoặc bằng chứng trả tiền cho lượt này.                              |
| Khoảng gián đoạn phiên             | Browser runtime và dịch vụ bị dừng; buffer sự kiện cũ mất. Sau phục hồi, GET reservation xác nhận RELEASED do hết hạn. Payment vẫn PENDING, 0 capture/refund; API SePay không tìm thấy order. Đây là kết quả riêng, không gộp với lượt thành công. |
| Đơn mới sau khi đơn cũ đã RELEASED | Reservation `9016f210-8d40-4f6a-bc3e-bf3d9968b462`. Worker đang hoạt động; một POST reservation và một checkout trả 200 ngay. Không tuyên bố lượt mới có 404 rồi tự thành công.                                                                    |
| QR và đối soát                     | Invoice `LAMU2c3c82c25e404152b12cf9e6207814f3`, 2.000 VND. SePay trước trả tiền: AUTHENTICATION_NOT_NEEDED. Nút giả lập của SePay → CAPTURED; Payment SUCCEEDED, một capture, một PaymentSucceeded đã publish, không refund.                       |
| Vé và tồn kho                      | Reservation mới CONFIRMED, một vé ISSUED; capacity 3, sold 1, reserved 0, available 2. Lượt mới không có DELETE reservation.                                                                                                                       |

16 ảnh trình duyệt thật nằm trong gallery. Bảy ảnh kiểm thử giao diện với phản hồi điều khiển được đặt riêng trong `controlled/`; chúng không phải bằng chứng giao dịch SePay. Buffer HTTP của lượt cũ mất khi runtime dừng: `interrupted-observations.json` ghi rõ các số liệu quan sát từ tool output trước đó; không dựng lại một trace đầy đủ giả. `live-network.json` là trace đã lọc, được lưu liên tục cho lượt mới, không có token, key hoặc form ký.

## Đánh giá

**Ưu điểm:** thông báo đúng trạng thái chuẩn bị, thao tác thử lại có giới hạn, không mất giữ chỗ khi đồng bộ chậm. Chặn bấm lặp và bỏ form về muộn giúp tránh gửi thao tác khi đơn đã chốt. Việc khôi phục luôn đọc lại server, còn kết quả tiền/vé chỉ lấy từ reservation và đối soát backend.

**Hạn chế:** ngân sách 12 giây không thể đảm bảo worker vừa khởi động đã xử lý kịp message; lượt thực tế đã cho thấy phải thử lại. Manual preflight và thời gian chuyển trang là các pha riêng nên tổng thời gian thao tác có thể dài hơn 12 giây. 404 cũng có thể là không tìm thấy/sai chủ sở hữu; thông báo chờ không chứng minh payment chắc chắn sẽ xuất hiện. Hủy trình duyệt không đảo ngược một HTTP request đã tới server. Lượt cũ vẫn có Payment PENDING khi Registration đã hết hạn và provider order chưa được tìm thấy; không coi thay đổi UX này đã giải quyết mọi đối soát/bù trừ PAY-20/PAY-22.

## Phương án cải thiện

| Ưu tiên | Việc tiếp theo                                                                                    | Tiêu chí nghiệm thu                                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| P1      | Đo tuổi outbox, thời gian tạo payment và số lần 404/timeout trước khi điều chỉnh backoff          | Có p95/p99 và phân biệt worker cold start với provider chậm; không tăng giới hạn chỉ để test PASS.                                              |
| P1      | Bổ sung E2E tự động với worker thật tạm dừng/khởi động, không dựa vào thời gian thao tác thủ công | Chứng minh cùng ID, số POST có giới hạn, không DELETE/new hold; có cả khôi phục trong và ngoài ngân sách.                                       |
| P1      | Rà riêng đối soát đơn hết hạn nhưng provider chưa có order, cùng bù trừ nhận tiền muộn            | Không bỏ receipt, không phát vé sau release, không chốt FAILED khi bằng chứng provider còn chưa rõ. Cần task riêng theo giới hạn PAY-20/PAY-22. |
| P2      | Kiểm tra nhiều tab, browser back/forward cache và mạng mất/chập chờn trên nhiều trình duyệt       | Không còn form muộn, không kẹt trạng thái chuyển trang; giữ GET làm nguồn xác nhận.                                                             |

Production, danh tính người gửi và hoàn tiền ngân hàng E2E chưa được xác minh. Tên người nhận trên trang QR không phải bằng chứng danh tính người chuyển khoản.

## Kiểm chứng

Helper: 24 test PASS; coverage statements/branches/functions/lines `100 / 90.74 / 100 / 100`. Mutation cuối 8/8 bị bắt bằng assertion, khôi phục nguyên byte trước format/build. RED có module chưa tồn tại; một test dispatch ban đầu đặt assertion trong callback bị catch nên đã được sửa để kiểm tra call count bên ngoài, sau đó RED đúng `1 != 0` rồi GREEN. Lỗi wait không do deadline cũng có RED đúng rồi sửa phân loại ERROR.

Browser có điều khiển: 7/7 PASS, không page error. RED navigation xác nhận nút hủy còn enabled trước bản sửa. Các lỗi setup CSS/font/parse TypeScript được tách riêng và không gọi là behavioral RED. Review chỉ đọc không phát hiện CRITICAL/HIGH/MEDIUM đáng kể trong diff cuối; kết quả review không thay thế gate.

Các gate tuần tự đã PASS: checkout 748, DB 712, m1 989 và frontend 107; contracts, workspace/frontend typecheck, format/diff và build real+SePay PASS. Coverage Payment checkout 95.38 / 92.5 / 96.34 / 96.51; DB 95.25 / 92.18 / 96.34 / 96.37; global m1 90.74 / 86.85 / 87.72 / 91.84. M1: 3 skipped, 989 passed, 992 total; 1 skipped, 97 passed, 97 of 98 total. Không hạ ngưỡng, thêm skip hoặc nới timeout/assertion. Audit: 0 critical, 3 high, 18 moderate, 1 low; giữ nguyên baseline, chưa xử lý trong task này. Sau cập nhật docs: format:check, git diff --check và 29/29 test runbook/discovery/Gateway PASS. Project thử nghiệm đã được dọn 0 container/network/volume; không tác động project khác, không đọc/in `.env`.

[Bằng chứng chi tiết](PAYMENT_TEST_PLAN.md#evidence-pay-23--chờ-checkout-và-thử-lại--2026-12-13). Ảnh và safe JSON được bàn giao riêng, không commit.
