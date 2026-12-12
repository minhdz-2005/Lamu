# Architecture Decision Records (ADR)

Lưu các quyết định kiến trúc có ảnh hưởng dài hạn theo dạng ADR, gồm bối cảnh, quyết định và hệ quả.

| ADR                                                    | Tiêu đề                                                                  | Trạng thái |
| ------------------------------------------------------ | ------------------------------------------------------------------------ | ---------- |
| [0001](0001-database-per-service.md)                   | Database-per-Service                                                     | Chấp nhận  |
| [0002](0002-m1-auth-gateway.md)                        | M1 Auth & Gateway Token Boundary                                         | Chấp nhận  |
| [0003](0003-m2-p5-organization-rbac.md)                | M2 P5 Organization & RBAC Permission Matrix                              | Chấp nhận  |
| [0004](0004-m2-p6-invitations.md)                      | M2 P6 Organization Invitations                                           | Chấp nhận  |
| [0005](0005-m3-outbox-delivery.md)                     | M3 Outbox Delivery (Identity)                                            | Chấp nhận  |
| [0006](0006-media-password-recovery.md)                | Media Direct Upload & Password Recovery                                  | Chấp nhận  |
| [0007](0007-backend-tech-stack-nestjs-prisma.md)       | Thống nhất Tech Stack Backend (NestJS + TypeScript + Prisma)             | Chấp nhận  |
| [0008](0008-messaging-dlq-and-late-refund.md)          | Chuẩn hóa RabbitMQ DLQ (`luma.dead`) và Chính sách Hoàn tiền Muộn        | Chấp nhận  |
| [0009](0009-payment-service-decisions.md)              | Payment Service Architectural & Contract Decisions (`DEC-01` – `DEC-11`) | Chấp nhận  |
| [0010](0010-payment-reliability-and-data-decisions.md) | Payment Reliability & Data Decisions (`DEC-12` – `DEC-21`)               | Chấp nhận  |
| [0011](0011-vnpay-sandbox-provider.md)                 | Cổng thanh toán VNPAY sandbox (`DEC-22` – `DEC-32`)                      | Đề xuất    |

| [0012](0012-sepay-sandbox-provider.md) | SePay sandbox, polling, checkout và refund thủ công (DEC-33..44) | Chấp nhận phạm vi sandbox |
