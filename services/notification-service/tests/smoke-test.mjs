import amqp from "amqplib";
import { randomUUID } from "node:crypto";

const RABBITMQ_URL =
    process.env.RABBITMQ_URL ?? "amqp://luma:local_dev_only@rabbitmq:5672";
const SERVICE_URL = process.env.SERVICE_URL ?? "http://localhost:8080";

const EXCHANGE = "luma.registration";
const now = new Date().toISOString();

// Cùng một người nhận cho cả năm message: `recipient_user_id` là khóa để
// GET /users/me/notifications lọc hộp thư theo chủ nhân.
const recipientUserId = randomUUID();
const recipientEmail = "khach@luma.dev";
const ticketEventId = randomUUID();
const events = [
    {
        routingKey: "registration.confirmed.v1",
        body: {
            event_id: randomUUID(),
            event_type: "RegistrationConfirmed",
            version: 1,
            occurred_at: now,
            aggregate_type: "registration",
            aggregate_id: randomUUID(),
            producer: "registration",
            payload: {
                registration_id: randomUUID(),
                reservation_id: randomUUID(),
                event_id: randomUUID(),
                recipient_email: recipientEmail,
                recipient_user_id: recipientUserId,
                event_title: "Lamu Tech Summit 2026",
                event_starts_at: "2026-12-15T02:00:00Z",
                total_amount: "150000.00",
            },
        },
    },
    {
        routingKey: "ticket.issued.v1",
        body: {
            event_id: ticketEventId,
            event_type: "TicketIssued",
            version: 1,
            occurred_at: now,
            aggregate_type: "ticket",
            aggregate_id: randomUUID(),
            producer: "registration",
            payload: {
                ticket_id: randomUUID(),
                code: "LUMA-A1B2-C3D4",
                registration_id: randomUUID(),
                event_id: randomUUID(),
                ticket_type_name: "Early Bird",
                recipient_email: recipientEmail,
                recipient_user_id: recipientUserId,
                event_title: "Lamu Tech Summit 2026",
                event_starts_at: "2026-12-15T02:00:00Z",
            },
        },
    },
    // Gửi lặp đúng ticketEventId để test Idempotency (phải bị bỏ qua!)
    {
        routingKey: "ticket.issued.v1",
        body: {
            event_id: ticketEventId,
            event_type: "TicketIssued",
            version: 1,
            occurred_at: now,
            aggregate_type: "ticket",
            aggregate_id: randomUUID(),
            producer: "registration",
            payload: {
                ticket_id: randomUUID(),
                code: "LUMA-A1B2-C3D4",
                registration_id: randomUUID(),
                event_id: randomUUID(),
                ticket_type_name: "Early Bird",
                recipient_email: recipientEmail,
                recipient_user_id: recipientUserId,
                event_title: "Lamu Tech Summit 2026",
                event_starts_at: "2026-12-15T02:00:00Z",
            },
        },
    },
    {
        routingKey: "reservation.released.v1",
        body: {
            event_id: randomUUID(),
            event_type: "ReservationReleased",
            version: 1,
            occurred_at: now,
            aggregate_type: "reservation",
            aggregate_id: randomUUID(),
            producer: "registration",
            payload: {
                reservation_id: randomUUID(),
                event_id: randomUUID(),
                recipient_email: recipientEmail,
                recipient_user_id: recipientUserId,
                event_title: "Lamu Tech Summit 2026",
                event_starts_at: "2026-12-15T02:00:00Z",
                reason: "EXPIRED",
            },
        },
    },
    {
        routingKey: "booking.cancelled.v1",
        body: {
            event_id: randomUUID(),
            event_type: "BookingCancelled",
            version: 1,
            occurred_at: now,
            aggregate_type: "registration",
            aggregate_id: randomUUID(),
            producer: "registration",
            payload: {
                registration_id: randomUUID(),
                event_id: randomUUID(),
                recipient_email: recipientEmail,
                recipient_user_id: recipientUserId,
                event_title: "Lamu Tech Summit 2026",
                event_starts_at: "2026-12-15T02:00:00Z",
                cancelled_reason: "Thời tiết xấu, dời lịch tổ chức",
            },
        },
    },
];

async function run() {
    const conn = await amqp.connect(RABBITMQ_URL);
    const ch = await conn.createChannel();

    for (const ev of events) {
        ch.publish(
            EXCHANGE,
            ev.routingKey,
            Buffer.from(JSON.stringify(ev.body)),
            {
                messageId: ev.body.event_id,
                type: ev.body.event_type,
                deliveryMode: 2,
                contentType: "application/json",
            },
        );
        console.log(`Published ${ev.routingKey} (event_id=${ev.body.event_id})`);
    }

    await ch.close();
    await conn.close();

    // Chờ 2 giây để consumer xử lý và gửi qua Mailpit
    await new Promise((r) => setTimeout(r, 2000));

    const res = await fetch(`${SERVICE_URL}/internal/notifications?status=SENT&limit=20&offset=0`);
    const json = await res.json();
    console.log("\nGET /internal/notifications?status=SENT:");
    console.log(JSON.stringify(json, null, 2));

    // Hộp thư của người dùng: không có X-User-Id thì phải bị từ chối.
    const anonymous = await fetch(`${SERVICE_URL}/users/me/notifications`);
    if (anonymous.status !== 401) {
        throw new Error(`GET /users/me/notifications không header trả ${anonymous.status}, kỳ vọng 401`);
    }
    console.log(`\nGET /users/me/notifications (không X-User-Id): ${anonymous.status} ${(await anonymous.json()).error.code}`);

    // Năm message publish ra bốn bản lưu (một bản trùng bị chặn) của user này.
    let inbox;
    for (let attempt = 1; attempt <= 20; attempt++) {
        inbox = await (await fetch(`${SERVICE_URL}/users/me/notifications?limit=20&offset=0`, {
            headers: { "x-user-id": recipientUserId },
        })).json();
        if (inbox.total >= 4) break;
        await new Promise((r) => setTimeout(r, 500));
    }
    console.log(`\nGET /users/me/notifications: total=${inbox.total} unread=${inbox.unread}`);
    console.log(inbox.items.map((i) => `${i.event_type} ${i.status} read_at=${i.read_at}`).join("\n"));
    if (inbox.total !== 4 || inbox.unread !== 4) {
        throw new Error(`Hộp thư phải có 4 bản chưa đọc, đo total=${inbox.total} unread=${inbox.unread}`);
    }

    const readRes = await fetch(`${SERVICE_URL}/users/me/notifications/read`, {
        method: "POST",
        headers: { "x-user-id": recipientUserId },
    });
    // 200 chứ không phải 201 mặc định của Nest: hợp đồng gateway-notification
    // chỉ khai báo 200 cho route này.
    if (readRes.status !== 200) {
        throw new Error(`POST /users/me/notifications/read phải trả 200, đo ${readRes.status}`);
    }
    const read = await readRes.json();
    const after = await (await fetch(`${SERVICE_URL}/users/me/notifications?limit=20&offset=0`, {
        headers: { "x-user-id": recipientUserId },
    })).json();
    console.log(`\nPOST /users/me/notifications/read: marked_read=${read.marked_read}, unread còn ${after.unread}`);
    if (read.marked_read !== 4 || after.unread !== 0) {
        throw new Error("Đánh dấu đã đọc không hội tụ: " + JSON.stringify(read) + " / unread=" + after.unread);
    }
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});