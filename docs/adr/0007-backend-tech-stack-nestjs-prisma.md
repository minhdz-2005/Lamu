# ADR 0007: Thống nhất Tech Stack Backend (NestJS + TypeScript + Prisma)

- **Trạng thái:** Chấp nhận (tiếp nối ADR-0002..0006 trên `main`)
- **Ngày:** 2026-11-26
- **Bối cảnh:** Trên nhánh `main` (`d538e33`), `gateway`, `identity-service`, `@lamu/runtime` và `event-service` sử dụng Node.js 24, TypeScript, NestJS và Prisma trong npm workspaces, trong khi nhánh thử nghiệm `service/registration` khởi tạo khung Java / Spring Boot / Maven. Việc duy trì hai hệ sinh thái ngôn ngữ khác nhau làm nhân đôi chi phí Dockerfile, CI, validation, error envelope và ngăn dùng chung thư viện kỹ thuật `@lamu/runtime`.
- **Quyết định:** Toàn bộ 5 core microservices (`identity-service`, `event-service`, `registration-service`, `payment-service`, `notification-service`) và `gateway` thống nhất sử dụng **TypeScript + NestJS + Prisma** quản lý qua **npm workspaces** ở thư mục gốc, dùng chung `@lamu/runtime` cho các tiện ích kỹ thuật thuần (error envelope, correlation ID, health/readiness, HTTP header parsing).
- **Hệ quả:**
  - Mỗi service vẫn sở hữu database PostgreSQL, `prisma/schema.prisma` và `migrations/` riêng biệt ([ADR-0001](0001-database-per-service.md)).
  - Có thể kiểm tra type, build, contract và test toàn hệ thống từ root workspace.
  - Đánh số `0007` để tránh xung đột với `0002..0006` của `identity-service` trên `main` (`DEC-11`).
