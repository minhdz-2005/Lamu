# Hợp nhất Hủy giữ chỗ với SePay — 13/12/2026

Đã chạy giao diện thật qua Gateway, PostgreSQL, RabbitMQ và SePay sandbox bằng key phía máy chủ. Không dùng endpoint simulate của Payment, không chuyển tiền ngân hàng production. 20 ảnh là ảnh trình duyệt thật; ảnh tổng hợp log sẽ được ghi nhãn riêng.

## Kết quả thực tế

| Trường hợp                                            | Kết quả                                                                                                                                                                          |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hủy trước khi mở checkout                             | Nút Hủy giữ chỗ → xác nhận → POST payments/cancel trả 200; Payment FAILED, một PaymentFailed đã publish; Registration RELEASED. Không invoice, capture hoặc refund.              |
| Mở QR, quay lại và reload sự kiện                     | Khôi phục đúng reservation đang HELD; không tạo giữ chỗ mới. Dữ liệu tiền và trạng thái lấy lại từ server.                                                                       |
| Đóng hộp xác nhận                                     | Không phát lệnh hủy; giữ nguyên chỗ.                                                                                                                                             |
| Hủy đơn đã mở QR từ trang sự kiện                     | Trước lệnh: SePay AUTHENTICATION_NOT_NEEDED, Payment PENDING. Sau lệnh: SePay CANCELLED, Payment FAILED/PROVIDER_CANCELLED, một PaymentFailed đã publish, Registration RELEASED. |
| Đơn đối chứng thanh toán thử thành công               | QR → nút giả lập của SePay → CAPTURED → một receipt, PaymentSucceeded đã publish → CONFIRMED và một vé ISSUED.                                                                   |
| Gọi backend hủy đơn đã trả                            | 409 PAYMENT_NOT_PENDING; receipt/vé giữ nguyên, không refund sai.                                                                                                                |
| Tồn kho cuối                                          | capacity 3, sold 1, reserved 0, available 2.                                                                                                                                     |
| Giao diện gọi DELETE reservation trong các lượt SePay | 0 lần.                                                                                                                                                                           |

ID và kết quả đối chiếu trong `browser-evidence.json`, `final-api.json`, `local-before/after.json`, `qr-before/after.json`, `paid-after.json`. Không lưu access token, key hoặc form ký trong bằng chứng.

## Ưu điểm

- Người mua dùng cùng một nút hủy tại sự kiện trước và sau checkout, có xác nhận và chặn thao tác thanh toán/hủy đồng thời.
- Hủy trước checkout được ghi nguyên tử, chặn tạo form sau khi hủy. Nếu checkout thắng cuộc đua, backend chuyển sang đối soát provider.
- Không nhả chỗ dựa trên phản hồi mơ hồ, URL quay về hoặc lỗi mạng. GET reservation vẫn quyết định trạng thái cuối.
- Quay lại/reload không làm mất đơn đang giữ. Con trỏ chỉ chứa ID, gắn với phiên, sự kiện và tab; dữ liệu tiền lấy từ server.
- Capture thắng hủy được giữ đúng; sự kiện thất bại không bị phát trùng khi retry.

## Nhược điểm và phương án cải thiện

| Ưu tiên          | Quan sát / giới hạn                                                                                                                                                                                | Phương án và tiêu chí nghiệm thu                                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1               | Checkout đơn đối chứng từng trả 404 do Payment chưa nhận xong ReservationCreated. Ba lần thử với tổng thời gian chờ retry 900 ms (chưa tính thời gian request) chưa đủ; bấm lại sau đó thành công. | Hiển thị rõ “Đang chuẩn bị thanh toán”, dùng backoff có giới hạn theo thời gian và nút thử lại; test độ trễ event, không tạo reservation mới hoặc đổi sang DELETE.      |
| P1               | 202 chưa lưu ý định hủy bền vững; đóng trang có thể cần thử lại hoặc chờ expiry.                                                                                                                   | Thiết kế intent/retry job riêng nếu được duyệt migration; test restart, provider outage, capture đến trong khi retry. Không hứa tự hủy trước expiry khi chưa có intent. |
| P1               | Giới hạn provider 2 giây có thể chặt khi mạng chậm.                                                                                                                                                | Đo p95/p99 và tuổi outbox, theo dõi PROCESSING/timeout; điều chỉnh ngân sách theo số đo, giữ nguyên nguyên tắc unknown không nhả chỗ.                                   |
| P2               | Con trỏ phục hồi chỉ trong cùng tab/phiên. Hook mới có test helper và browser flow; chưa có bộ test hook điều phối đầy đủ mọi thứ tự response.                                                     | Bổ sung test hook với poll/restore/cancel/checkout chồng nhau; xác định chính sách phục hồi nhiều tab trước khi mở rộng lưu trữ.                                        |
| Trước production | Đây là tiền thử; chưa xác minh người chuyển khoản, chuyển tiền ngân hàng thật hoặc hoàn tiền ngân hàng E2E. Audit actor/thời điểm ops xác nhận hoàn tiền chưa lưu bền vững từ baseline.            | Review production, audit hoàn tiền và đối soát riêng; không suy danh tính người gửi từ tên nhà bán hàng trên QR.                                                        |

PAY-22 tự động bù trừ toàn bộ trường hợp ReservationReleased và toàn bộ PAY-20 chưa được tuyên bố hoàn tất. Không thêm migration trong lượt hợp nhất này.

## Kiểm chứng và bàn giao

Focused backend GREEN 34/34. Mutation backend: 6/6 bị bắt; hai mutation sống sót ở lượt đầu đã dẫn đến bổ sung test invoice-only trực tiếp và owner thay đổi khi chờ khóa, sau đó đều bị bắt. Frontend mutation 3/3 bị bắt bằng assertion, khôi phục nguyên byte. Kiểm tra source không phát hiện HIGH/CRITICAL trong đường đã rà.

Gates tuần tự PASS: checkout 748, DB 712, m1 989 và frontend 83; contracts, workspace/frontend typecheck, format, diff và build real+sepay PASS. Coverage Payment checkout 95.38 / 92.5 / 96.34 / 96.51; DB 95.25 / 92.18 / 96.34 / 96.37; global m1 90.74 / 86.85 / 87.72 / 91.84. Log m1: 3 skipped, 989 passed, 992 total; 1 skipped, 97 passed, 97 of 98 total. Không hạ ngưỡng hoặc thêm skip. Audit hiện tại: 0 CRITICAL, 3 HIGH, 18 MODERATE, 1 LOW; các cảnh báo phụ thuộc giữ nguyên và chưa được xử lý trong task này. Project thử nghiệm đã dọn sạch: 0 container, network và volume theo `cleanup.json`.

[Bằng chứng chi tiết và checkpoint lịch sử](PAYMENT_TEST_PLAN.md#evidence-pay-23--hợp-nhất-hủy-giữ-chỗ--2026-12-13). Bộ ảnh và JSON được gửi riêng, không commit vào repo.

### Hồi quy phản hồi vé đến muộn

Bổ sung sau lượt gate chính: hai yêu cầu lấy vé cho giữ chỗ cũ được giữ chờ; hoàn tất một yêu cầu, đặt vé miễn phí mới, rồi trả phản hồi cũ còn lại. Lượt RED thực sự thất bại bằng assertion vì vé mới bị ghi đè; sau khi xóa activeReservation và cập nhật phaseRef đồng bộ trước success mới, lượt GREEN PASS. Đây là browser fixture local điều khiển phản hồi, tách khỏi 20 ảnh và dữ liệu SePay sandbox thật. Không dùng nó để tuyên bố toàn bộ free E2E qua các service đã chạy. Backend không đổi sau gate; các kiểm tra frontend sau sửa được lưu riêng.

Sau bản sửa frontend bổ sung: typecheck, 83/83 unit, build real+SePay, contracts, format/diff và 29 kiểm thử runbook/discovery/Gateway đều PASS. Backend không đổi so với lượt gate chính. Browser fixture ban đầu không dựng được CSS trong thư mục tạm; các lỗi setup được tách khỏi lượt RED assertion hợp lệ và GREEN trên frontend local trực tiếp. Log tại Temp/lamu-unified-cancel/post-fix và synthetic-booking-race; không nới timeout/assertion của các suite hiện hữu.
