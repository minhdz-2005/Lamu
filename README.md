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

## Chạy full stack 4 service local
Copy `.env.example` thành `.env` rồi điền secret (bắt buộc: `JWT_SECRET` ≥ 32 byte; identity còn cần `PASSWORD_RESET_OTP_HMAC_KEY` + `MAIL_JOB_ENCRYPTION_KEY` mỗi key 64-hex và 6 `CLOUDINARY_*`). Một lệnh dựng cả stack qua profiles:

```bash
docker compose --profile m1 --profile m3 --profile event up --build -d --wait
```

`payment-db` nằm sẵn trong compose nhưng chưa có service nào dùng — chủ sở hữu branch payment kích hoạt sau. Hướng dẫn từng milestone: [Identity README](services/identity-service/README.md), [Event README](services/event-service/README.md).

Identity/Gateway M1 đã có backend và hướng dẫn chạy tại [Identity README](services/identity-service/README.md), kết quả tại [báo cáo M1](services/identity-service/report/REPORT_M1_AUTH_GATEWAY_01.md). Các service nghiệp vụ khác và tích hợp frontend vẫn theo mốc sau trong kế hoạch.


