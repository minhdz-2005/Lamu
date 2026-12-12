import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { parseNotificationEvent } from "../dist/domain/notification-event.js";
import { renderEmailTemplate } from "../dist/domain/email-templates.js";
import {
  EmailDeliveryFailedError,
  NotificationIngestService,
} from "../dist/application/notification-ingest.service.js";
import { HealthController } from "../dist/api/health.controller.js";
import { UserNotificationsController } from "../dist/api/user-notifications.controller.js";

function makeEnvelope(overrides = {}) {
  const eventId = overrides.event_id ?? randomUUID();
  return {
    event_id: eventId,
    event_type: "TicketIssued",
    version: 1,
    occurred_at: "2026-12-12T10:00:00Z",
    aggregate_type: "ticket",
    aggregate_id: randomUUID(),
    producer: "registration",
    payload: {
      ticket_id: randomUUID(),
      code: "LUMA-7F3A-91C4",
      registration_id: randomUUID(),
      event_id: randomUUID(),
      ticket_type_name: "VIP",
      recipient_email: "Khach@Luma.Dev",
      recipient_user_id: randomUUID(),
      event_title: "Lamu Tech Summit",
      event_starts_at: "2026-12-20T12:00:00Z",
    },
    ...overrides,
  };
}

// ============================================================================
// 1. Domain: parseNotificationEvent (Validate hợp đồng & chặn Poison Pill)
// ============================================================================
test("parseNotificationEvent: parses all 4 MUST event types and normalizes email", () => {
  const expected = [
    ["RegistrationConfirmed", "registration_confirmed"],
    ["TicketIssued", "ticket_issued"],
    ["ReservationReleased", "reservation_released"],
    ["BookingCancelled", "booking_cancelled"],
  ];

  for (const [eventType, templateKey] of expected) {
    const env = makeEnvelope({ event_type: eventType });
    const parsed = parseNotificationEvent(JSON.stringify(env), env.event_id);

    assert.equal(parsed.messageId, env.event_id);
    assert.equal(parsed.eventType, eventType);
    assert.equal(parsed.templateKey, templateKey);
    assert.equal(parsed.recipientEmail, "khach@luma.dev");
    assert.equal(parsed.recipientUserId, env.payload.recipient_user_id);
  }
});

test("parseNotificationEvent: sets recipientUserId to null when missing or not UUID", () => {
  const env = makeEnvelope();
  env.payload.recipient_user_id = "not-a-uuid";
  const parsed = parseNotificationEvent(JSON.stringify(env), env.event_id);
  assert.equal(parsed.recipientUserId, null);
});

test("parseNotificationEvent: rejects invalid JSON, bad UUID, mismatched message_id, unknown event_type, missing email", () => {
  assert.throws(() => parseNotificationEvent("{broken json"), /Invalid JSON/);

  const badUuid = makeEnvelope({ event_id: "abc-123" });
  assert.throws(
    () => parseNotificationEvent(JSON.stringify(badUuid)),
    /Invalid or missing event_id/,
  );

  const mismatched = makeEnvelope();
  assert.throws(
    () => parseNotificationEvent(JSON.stringify(mismatched), randomUUID()),
    /does not match envelope event_id/,
  );

  const unsupported = makeEnvelope({ event_type: "PaymentSucceeded" });
  assert.throws(
    () => parseNotificationEvent(JSON.stringify(unsupported), unsupported.event_id),
    /Unsupported event_type/,
  );

  const noEmail = makeEnvelope();
  delete noEmail.payload.recipient_email;
  assert.throws(
    () => parseNotificationEvent(JSON.stringify(noEmail), noEmail.event_id),
    /Missing or invalid payload\.recipient_email/,
  );
});

// ============================================================================
// 2. Domain: renderEmailTemplate (4 mẫu email + 4 lý do + chống XSS)
// ============================================================================
test("renderEmailTemplate: renders all 4 templates with expected content", () => {
  const confirmed = renderEmailTemplate("registration_confirmed", {
    event_title: "Lamu Night",
    event_starts_at: "2026-12-20T12:00:00Z",
    total_amount: "150000.00",
  });
  assert.match(confirmed.subject, /Xác nhận đăng ký/);
  assert.match(confirmed.text, /150000\.00 VND/);

  const ticket = renderEmailTemplate("ticket_issued", {
    event_title: "Lamu Night",
    event_starts_at: "2026-12-20T12:00:00Z",
    code: "LUMA-9F2C-44A1",
    ticket_type_name: "Early Bird",
  });
  assert.match(ticket.subject, /LUMA-9F2C-44A1/);
  assert.match(ticket.html, /LUMA-9F2C-44A1/);
  assert.match(ticket.text, /Early Bird/);

  const cancelled = renderEmailTemplate("booking_cancelled", {
    event_title: "Lamu Night",
    event_starts_at: "2026-12-20T12:00:00Z",
    cancelled_reason: "Thời tiết xấu",
  });
  assert.match(cancelled.subject, /hủy sự kiện/i);
  assert.match(cancelled.text, /Thời tiết xấu/);
  assert.match(cancelled.html, /hoàn tiền 100%/);
});

test("renderEmailTemplate: maps all 4 reservation_released reasons properly", () => {
  const cases = [
    ["EXPIRED", /Hết thời gian giữ chỗ/],
    ["CANCELLED", /chủ động hủy/],
    ["PAYMENT_FAILED", /Thanh toán không thành công/],
    ["EVENT_CANCELLED", /ban tổ chức hủy/],
  ];
  for (const [reason, pattern] of cases) {
    const out = renderEmailTemplate("reservation_released", {
      event_title: "Lamu Night",
      event_starts_at: "2026-12-20T12:00:00Z",
      reason,
    });
    assert.match(out.text, pattern);
    assert.match(out.html, pattern);
  }
});

test("renderEmailTemplate: escapes HTML special chars to prevent XSS in email body", () => {
  const out = renderEmailTemplate("ticket_issued", {
    event_title: '<script>alert("xss")</script>',
    code: "LUMA-1111-2222",
    ticket_type_name: "VIP",
    event_starts_at: "2026-12-20T12:00:00Z",
  });
  assert.ok(!out.html.includes("<script>"));
  assert.ok(out.html.includes("&lt;script&gt;"));
});

// ============================================================================
// 3. Application: NotificationIngestService (Idempotency, P2002, SMTP->DLQ)
// ============================================================================
function createMockDeps({ existing = false, throwP2002 = false, smtpFail = false } = {}) {
  const updates = [];
  const sentEmails = [];
  const jobId = randomUUID();

  const prisma = {
    $transaction: async (fn) => {
      if (throwP2002) {
        throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "6.19.3",
        });
      }
      const tx = {
        processedMessage: {
          findUnique: async () => (existing ? { messageId: "exists" } : null),
          create: async () => ({ messageId: "created" }),
        },
        notificationJob: {
          create: async (args) => ({ id: jobId, ...args.data }),
        },
      };
      return fn(tx);
    },
    notificationJob: {
      update: async (args) => {
        updates.push(args.data);
        return { id: jobId, ...args.data };
      },
    },
  };

  const emailSender = {
    send: async (input) => {
      sentEmails.push(input);
      if (smtpFail) {
        throw new Error("connect ECONNREFUSED mailpit:1025");
      }
    },
  };

  return { prisma, emailSender, updates, sentEmails, jobId };
}

test("NotificationIngestService: new message sends email once and marks SENT", async () => {
  process.env.CONSUMER_RETRY_DELAYS_MS = "0,0,0";
  const { prisma, emailSender, updates, sentEmails, jobId } = createMockDeps();
  const svc = new NotificationIngestService(prisma, emailSender);

  const env = makeEnvelope();
  const event = parseNotificationEvent(JSON.stringify(env), env.event_id);
  const result = await svc.ingest(event, "corr-123");

  assert.deepEqual(result, { duplicate: false, jobId });
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, "khach@luma.dev");
  assert.deepEqual(updates, [{ status: "SENT", attempts: 1 }]);
});

test("NotificationIngestService: duplicate message in processed_messages skips SMTP", async () => {
  process.env.CONSUMER_RETRY_DELAYS_MS = "0,0,0";
  const { prisma, emailSender, updates, sentEmails } = createMockDeps({ existing: true });
  const svc = new NotificationIngestService(prisma, emailSender);

  const env = makeEnvelope();
  const event = parseNotificationEvent(JSON.stringify(env), env.event_id);
  const result = await svc.ingest(event, "corr-dup");

  assert.deepEqual(result, { duplicate: true });
  assert.equal(sentEmails.length, 0);
  assert.equal(updates.length, 0);
});

test("NotificationIngestService: concurrent duplicate (Prisma P2002) is ignored cleanly", async () => {
  process.env.CONSUMER_RETRY_DELAYS_MS = "0,0,0";
  const { prisma, emailSender, sentEmails } = createMockDeps({ throwP2002: true });
  const svc = new NotificationIngestService(prisma, emailSender);

  const env = makeEnvelope();
  const event = parseNotificationEvent(JSON.stringify(env), env.event_id);
  const result = await svc.ingest(event, "corr-race");

  assert.deepEqual(result, { duplicate: true });
  assert.equal(sentEmails.length, 0);
});

test("NotificationIngestService: SMTP failing 3 times marks FAILED and throws EmailDeliveryFailedError for DLQ", async () => {
  process.env.CONSUMER_RETRY_DELAYS_MS = "0,0,0";
  const { prisma, emailSender, updates, sentEmails } = createMockDeps({ smtpFail: true });
  const svc = new NotificationIngestService(prisma, emailSender);

  const env = makeEnvelope();
  const event = parseNotificationEvent(JSON.stringify(env), env.event_id);

  await assert.rejects(
    () => svc.ingest(event, "corr-dlq"),
    (err) => err instanceof EmailDeliveryFailedError,
  );

  assert.equal(sentEmails.length, 3);
  assert.deepEqual(updates, [
    { status: "PENDING", attempts: 1 },
    { status: "PENDING", attempts: 2 },
    { status: "FAILED", attempts: 3 },
  ]);
});

// ============================================================================
// 4. API: HealthController (/readyz) & UserNotificationsController (Auth/Inbox)
// ============================================================================
test("HealthController.ready: returns ready when DB and RabbitMQ are up, throws 503 when RabbitMQ is down", async () => {
  const prismaUp = { $queryRaw: async () => [{ "?column?": 1 }] };
  const rabbitUp = { isReady: () => true };
  const rabbitDown = { isReady: () => false };

  const okController = new HealthController(prismaUp, rabbitUp);
  const res = await okController.ready();
  assert.equal(res.status, "ready");
  assert.deepEqual(res.checks, { db: "up", rabbitmq: "up" });

  const downController = new HealthController(prismaUp, rabbitDown);
  await assert.rejects(
    () => downController.ready(),
    (err) => err instanceof ServiceUnavailableException,
  );
});

test("UserNotificationsController: rejects missing/invalid X-User-Id with 401 and bad status with 400", async () => {
  const prismaStub = {
    $transaction: async () => [[], 0, 0],
    notificationJob: {
      findMany: () => [],
      count: () => 0,
      updateMany: async () => ({ count: 2 }),
    },
  };
  const ctrl = new UserNotificationsController(prismaStub);

  await assert.rejects(() => ctrl.list(undefined), UnauthorizedException);
  await assert.rejects(() => ctrl.list("not-a-uuid"), UnauthorizedException);
  await assert.rejects(() => ctrl.markRead(undefined), UnauthorizedException);

  const validUserId = randomUUID();
  await assert.rejects(
    () => ctrl.list(validUserId, "INVALID_STATUS"),
    BadRequestException,
  );

  const marked = await ctrl.markRead(validUserId);
  assert.deepEqual(marked, { marked_read: 2, unread: 0 });
});

test("NotificationIngestService: DB transient failure on mark SENT retries DB only without re-sending email", async () => {
  process.env.CONSUMER_RETRY_DELAYS_MS = "0,0,0";
  process.env.DB_STATUS_RETRY_DELAYS_MS = "0,0,0";
  process.env.DB_STATUS_UPDATE_TIMEOUT_MS = "200";

  const sentEmails = [];
  let updateCalls = 0;
  const jobId = randomUUID();

  const prisma = {
    $transaction: async (fn) =>
      fn({
        processedMessage: {
          findUnique: async () => null,
          create: async () => ({ messageId: "created" }),
        },
        notificationJob: {
          create: async (args) => ({ id: jobId, ...args.data }),
        },
      }),
    notificationJob: {
      update: async (args) => {
        updateCalls += 1;
        if (updateCalls === 1) {
          throw new Error("DB connection lost");
        }
        return { id: jobId, ...args.data };
      },
    },
  };
  const emailSender = {
    send: async (input) => {
      sentEmails.push(input);
    },
  };

  const svc = new NotificationIngestService(prisma, emailSender);
  const env = makeEnvelope();
  const event = parseNotificationEvent(JSON.stringify(env), env.event_id);
  const result = await svc.ingest(event, "corr-db-flap");

  assert.deepEqual(result, { duplicate: false, jobId });
  assert.equal(sentEmails.length, 1); // Cấm gửi lặp email!
  assert.equal(updateCalls, 2); // DB tự retry lần 2 thành công
});

test("NotificationIngestService: DB timeout on mark SENT stops after bounded retries and never re-sends email", async () => {
  process.env.CONSUMER_RETRY_DELAYS_MS = "0,0,0";
  process.env.DB_STATUS_RETRY_DELAYS_MS = "0,0,0";
  process.env.DB_STATUS_UPDATE_TIMEOUT_MS = "20";

  const sentEmails = [];
  let updateCalls = 0;
  const jobId = randomUUID();

  const prisma = {
    $transaction: async (fn) =>
      fn({
        processedMessage: {
          findUnique: async () => null,
          create: async () => ({ messageId: "created" }),
        },
        notificationJob: {
          create: async (args) => ({ id: jobId, ...args.data }),
        },
      }),
    notificationJob: {
      update: () => {
        updateCalls += 1;
        return new Promise(() => {}); // Giả lập DB treo hẳn -> kích hoạt timeout 20ms
      },
    },
  };
  const emailSender = {
    send: async (input) => {
      sentEmails.push(input);
    },
  };

  const svc = new NotificationIngestService(prisma, emailSender);
  const env = makeEnvelope();
  const event = parseNotificationEvent(JSON.stringify(env), env.event_id);
  const result = await svc.ingest(event, "corr-db-timeout");

  assert.deepEqual(result, { duplicate: false, jobId });
  assert.equal(sentEmails.length, 1); // Chỉ gửi đúng 1 email!
  assert.equal(updateCalls, 3); // Dừng đúng sau 3 lần thử (bounded retry)
});

