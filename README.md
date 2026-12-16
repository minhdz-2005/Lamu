# Lamu

Nền tảng quản lý sự kiện theo Microservices: tổ chức, sự kiện, RBAC đa cấp và đăng ký vé có kiểm soát đồng thời.

Hào - identity service,
Ngân - event service,
Hậu - notification service,
Thảo - payment service,
minh - registration service,

## Tài liệu
- [Kiến trúc và kế hoạch tổng thể](architecture.md)
- [Danh mục API năm service](docs/api/catalog.md)
- [Hợp đồng thông báo: exchange, queue, routing key](docs/api/messaging.md)
- [Quy tắc nghiệp vụ và định dạng field](docs/business-rules.md)
- [Tài liệu giao diện — 5 trang MUST](docs/ui/README.md)
- [Tài liệu dự án](docs/README.md)

## Nguyên tắc kiến trúc
- Mọi request từ frontend đi qua API Gateway.
- Năm core services chạy độc lập và sở hữu database PostgreSQL riêng.
- Không chia sẻ database, không có khóa ngoại giữa service; chỉ dùng ID tham chiếu.
- REST cho truy vấn/lệnh cần phản hồi ngay; RabbitMQ cho sự kiện nghiệp vụ bất đồng bộ.
- Chạy hạ tầng local từ `docker-compose.yml` ở thư mục gốc.

## Chạy full stack 5 service local
Copy `.env.example` thành `.env` rồi điền secret (bắt buộc: `JWT_SECRET` ≥ 32 byte; identity còn cần `PASSWORD_RESET_OTP_HMAC_KEY` + `MAIL_JOB_ENCRYPTION_KEY` mỗi key 64-hex và 6 `CLOUDINARY_*`; payment cần `PAYMENT_SIMULATE_HMAC_SECRET` ≥ 32 byte). `node scripts/init-local-env.cjs` sinh sẵn các key ngẫu nhiên này khi tạo `.env` mới. Chạy cả stack (gồm profile `m1`, `m3`, `event`, `payment`):

```bash
npm run stack:up
```

Lệnh Compose tương đương nếu chạy trực tiếp:

```bash
docker compose --profile m1 --profile m3 --profile event --profile payment up --build -d --wait
```

Các service thuộc milestone được gắn `profiles` để chỉ bật khi cần (và để test/smoke từng milestone chỉ dựng đúng nhóm container của nó); service không gắn profile như `registration-service`, `notification-service` và các DB/RabbitMQ/Mailpit luôn bật. Có thể chạy theo tên service trực tiếp (Compose tự bật profile của service được chỉ định), nhưng liệt kê hết tên sẽ dài hơn dùng `npm run stack:up`. Các lệnh phụ: `npm run stack:ps`, `npm run stack:logs`, `npm run stack:down`.

Profile `payment` dựng thêm `payment-migrate` → `payment-service` → `payment-worker` trên `payment-db` sẵn có; bỏ `--profile payment` khi chỉ chạy không có thanh toán. Hướng dẫn từng milestone: [Identity README](services/identity-service/README.md), [Event README](services/event-service/README.md).

Identity/Gateway M1 đã có backend và hướng dẫn chạy tại [Identity README](services/identity-service/README.md), kết quả tại [báo cáo M1](services/identity-service/report/REPORT_M1_AUTH_GATEWAY_01.md). Các service nghiệp vụ khác và tích hợp frontend vẫn theo mốc sau trong kế hoạch.


