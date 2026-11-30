import amqp from "amqplib";
import { randomUUID } from "node:crypto";

const RABBITMQ_URL =
    process.env.RABBITMQ_URL ?? "amqp://luma:local_dev_only@rabbitmq:5672";
const SERVICE_URL = process.env.SERVICE_URL ?? "http://localhost:8080";

const EXCHANGE = "luma.registration";
const now = new Date().toISOString();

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
                recipient_email: "khach@luma.dev",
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
                recipient_email: "khach@luma.dev",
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
                recipient_email: "khach@luma.dev",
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
                recipient_email: "khach@luma.dev",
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
                recipient_email: "khach@luma.dev",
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
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});