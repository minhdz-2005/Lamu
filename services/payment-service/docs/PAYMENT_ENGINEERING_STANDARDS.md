# Tiêu Chuẩn Kỹ Thuật & Clean Code — Payment Service

Tuân thủ [AGENTS.md](../../../AGENTS.md) và [CONSTRAINTS.md](../../../CONSTRAINTS.md):

1. **Tách lớp nghiêm ngặt:**
   - `src/domain/`: 100% TypeScript thuần (không `@prisma/client`, `amqplib`, `express`, `@nestjs/*`).
   - Toàn bộ tiền tệ chuyển qua `MoneyMinorUnits` (`bigint`, đơn vị `x100`) khi tính toán và format regex `^\d+\.\d{2}$` khi serialize.
2. **NestJS DI & TypeScript:**
   - Không dùng `import type` cho bất kỳ class nào được inject qua constructor NestJS.
   - Entrypoint production/worker build qua `tsc`, chạy qua `node dist/...`.
   - Cấu hình `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` và dùng `@lamu/runtime` (`ErrorFilter`, `resolveRequestId`, `headerValues`).
3. **Database & Locking:**
   - Mọi query chéo bảng trong một nghiệp vụ (payment + refund + outbox + processed_messages) đặt trong 1 `prisma.$transaction(...)`.
   - Không gọi HTTP hay RabbitMQ trong lúc đang mở transaction hay giữ lock `FOR UPDATE`.
   - Với `FOR UPDATE` trên raw SQL (`$queryRaw`), luôn cast UUID rõ ràng (`$1::uuid`) và giữ giao dịch ngắn.
4. **Messaging Safety:**
   - Không dùng `requeue: true`; dùng in-process retry `1s -> 5s -> 25s` rồi `nack(requeue = false)` sang `luma.dead`.
   - Outbox worker luôn order by `id ASC` và chỉ mark `published_at` sau khi Broker `waitForConfirms()` thành công.
5. **Security:**
   - Không commit `.env` hay secret vào Git; `/simulate` luôn dùng `crypto.timingSafeEqual`; log không chứa `PAYMENT_SIMULATE_HMAC_SECRET` hay stack trace thô trả ra response.
