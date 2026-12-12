import amqp from "amqplib";
import { randomUUID } from "node:crypto";

const RABBITMQ_URL =
    process.env.RABBITMQ_URL ?? "amqp://luma:local_dev_only@rabbitmq:5672";
const SERVICE_URL = process.env.SERVICE_URL ?? "http://localhost:8080";
const EXCHANGE = "luma.registration";
const DLQ_QUEUE = "notification.email.dlq";

async function run() {
    const conn = await amqp.connect(RABBITMQ_URL);
    const ch = await conn.createChannel();

    // 1. Đếm số tin đang có sẵn trong DLQ trước khi test
    const before = await ch.checkQueue(DLQ_QUEUE);
    console.log(`DLQ "${DLQ_QUEUE}" before: ${before.messageCount} message(s)`);

    // 2. Bắn 1 event hợp lệ với UUID mới tinh (khi Mailpit đang tắt)
    const eventId = randomUUID();
    const recipientEmail = `dlq-${eventId.slice(0, 8)}@luma.dev`;
    const body = {
        event_id: eventId,
        event_type: "TicketIssued",
        version: 1,
        occurred_at: new Date().toISOString(),
        aggregate_type: "ticket",
        aggregate_id: eventId,
        producer: "registration",
        payload: {
            ticket_id: eventId,
            code: "LUMA-DLQ1-TEST",
            registration_id: randomUUID(),
            event_id: randomUUID(),
            ticket_type_name: "VIP",
            recipient_email: recipientEmail,
            event_title: "Test SMTP DLQ",
            event_starts_at: "2026-12-20T12:00:00Z",
        },
    };

    ch.publish(EXCHANGE, "ticket.issued.v1", Buffer.from(JSON.stringify(body)), {
        messageId: eventId,
        type: "TicketIssued",
        deliveryMode: 2,
        contentType: "application/json",
    });
    console.log(`Published event_id=${eventId} to=${recipientEmail}`);
    console.log("Waiting up to 45s for 3 SMTP retries (DNS timeout + 1s + 5s)...");
    let after = before;
    let matched = null;

    for (let i = 0; i < 23; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        after = await ch.checkQueue(DLQ_QUEUE);
        const res = await fetch(
            `${SERVICE_URL}/internal/notifications?status=FAILED&limit=10&offset=0`,
        );
        const json = await res.json();
        matched = json.items?.find((item) => item.recipient_email === recipientEmail);
        if (after.messageCount > before.messageCount && matched?.attempts === 3) {
            break;
        }
    }

    console.log(`DLQ "${DLQ_QUEUE}" after:  ${after.messageCount} message(s)`);
    console.log("\nMatched FAILED job in DB:", matched ?? "NOT FOUND");

    await ch.close();
    await conn.close();

    if (
        after.messageCount > before.messageCount &&
        matched?.status === "FAILED" &&
        matched?.attempts === 3
    ) {
        console.log(
            "\n✅ PASS: SMTP failed 3 times -> DB marked FAILED -> message landed in DLQ!",
        );
    } else {
        console.error(
            "\n❌ FAIL: Check that mailpit is stopped and notification-service is rebuilt.",
        );
        process.exit(1);
    }
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});