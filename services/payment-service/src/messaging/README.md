# Messaging layer

PAY-04 technical foundation **VERIFIED**: catalog-backed five-schema validation, transport metadata/properties, durable topology và dedicated-channel prefetch=1/manual-ACK consumer nhận injected handler. [Evidence](../../docs/PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01).

Retry decode/handler failures 1s/5s/25s rồi NACK requeue=false sau bốn attempts; ACK send error không rerun resolved handler trong cùng delivery. CorrelationId wire <=255 UTF-8 bytes, DB TEXT giữ nguyên; reject oversize/no truncate, present inbound null causation reject.

**PAY-17 (2026-12-11):** `dlq-replay.ts` + `dlq-replay.main.ts` (`npm run dlq:replay -w @lamu/payment -- --queue <q> [--count N]`): replay thủ công từng dead letter về exchange/routing key gốc với cùng `message_id`, ACK khỏi DLQ chỉ sau confirm đã route. `payment-no-requeue.spec.ts` chặn mọi `nack` khác `(message, false, false)` và `requeue: true`. PAY-15 thêm consumer `payment.event-cancelled` trên channel riêng của checkout worker.

**PAY-05 (2026-12-10):** `checkout-worker.ts` nối consumer với `createPaymentHandler` + `PostgresPaymentRepository` chỉ cho `payment.checkout`; `worker.main.ts` là entrypoint CJS (`npm run worker -w @lamu/payment`), logic vòng đời process và thông điệp tĩnh nằm ở `worker-process.ts`. Handler resolve giờ là business commit-before-ACK (marker + payment cùng transaction). `consumer.stop()` luôn drain handler đang chạy kể cả khi cancel lỗi. [Evidence](../../docs/PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Câu dưới đây là trạng thái PAY-04 (lịch sử).

Chưa worker startup wiring/domain handlers, processed_messages/dedupe, settlement/refund hoặc Outbox relay. Handler resolve là future commit-before-ACK seam, chưa business transaction proof; broker redelivery vẫn cần DB dedupe. Stage 2/PAY-05 chưa hoàn tất/mở thêm. Người dùng đã cho phép commit/push PAY-04; snapshot trước push theo [checkpoint hiện hành](../../docs/PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02).

EventCancelled producer là `event` (tên ngắn theo messaging §5, nhóm chốt Option A ngày 2026-12-02 trên main); catalog và type Payment đồng bộ khi merge main 2026-12-10, aggregate_type vẫn `event`. Bản ghi `event-service` sau merge main@19d8530 là lịch sử. Không nhận producer alias hoặc nới strict schema.
