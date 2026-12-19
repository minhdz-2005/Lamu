// PAY-21 demo helpers, kept apart from the Docker-driven demo so they can be
// unit tested: contract-shaped messages built from the Payment catalog, and
// simulate signatures that follow DEC-05. Pure apart from node:crypto.
const { createHmac, randomUUID } = require("node:crypto");
const catalog = require("../shared/contracts/events/payment.catalog.v1.json");

const seconds = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

function reservationCreated(options = {}) {
  const now = options.now ?? new Date();
  const reservationId = options.reservationId ?? randomUUID();
  const holdMs = (options.holdSeconds ?? 600) * 1000;
  return {
    event_id: options.messageId ?? randomUUID(),
    event_type: "ReservationCreated",
    version: 1,
    occurred_at: seconds(now),
    aggregate_type: "reservation",
    aggregate_id: reservationId,
    producer: "registration",
    payload: {
      reservation_id: reservationId,
      event_id: options.eventId ?? randomUUID(),
      organization_id: options.organizationId ?? randomUUID(),
      user_id: options.userId ?? randomUUID(),
      total_amount: options.amount ?? "150000.00",
      currency: "VND",
      expires_at: seconds(new Date(now.getTime() + holdMs)),
    },
  };
}

function eventCancelled(options) {
  const now = options.now ?? new Date();
  const day = 24 * 3600 * 1000;
  return {
    event_id: options.messageId ?? randomUUID(),
    event_type: "EventCancelled",
    version: 1,
    occurred_at: seconds(now),
    aggregate_type: "event",
    aggregate_id: options.eventId,
    producer: "event",
    payload: {
      event_id: options.eventId,
      organization_id: options.organizationId,
      slug: "pay21-demo-event",
      title: "PAY-21 demo event",
      status: "CANCELLED",
      starts_at: seconds(new Date(now.getTime() + 7 * day)),
      ends_at: seconds(new Date(now.getTime() + 7 * day + 8 * 3600 * 1000)),
      cancelled_reason: options.reason ?? "PAY-21 demo cancellation",
    },
  };
}

function publication(event, correlationId) {
  const entry = catalog.events.find((e) => e.eventType === event.event_type);
  if (!entry) throw new Error("Event type is not in the Payment catalog");
  return {
    exchange: entry.exchange,
    routingKey: entry.routingKey,
    content: JSON.stringify(event),
    options: {
      persistent: true,
      contentType: "application/json",
      messageId: event.event_id,
      type: event.event_type,
      timestamp: Math.floor(Date.parse(event.occurred_at) / 1000),
      correlationId,
    },
  };
}

// DEC-05: HMAC-SHA256 over "<timestamp>.<paymentId>.<outcome>".
function simulateHeaders(secret, paymentId, outcome, nowSeconds) {
  const timestamp = String(nowSeconds);
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.${paymentId}.${outcome}`)
    .digest("hex");
  return {
    "x-lamu-timestamp": timestamp,
    "x-lamu-signature": "sha256=" + digest,
  };
}

// Names (never values) of the secrets found in a text.
const secretsIn = (text, secrets) =>
  Object.entries(secrets)
    .filter(([, value]) => text.includes(value))
    .map(([name]) => name);

// Masks every secret value in a text (for error hints from Docker).
const redact = (text, secrets) =>
  Object.values(secrets).reduce(
    (out, value) => (value ? out.split(value).join("***") : out),
    text,
  );

module.exports = {
  redact,
  reservationCreated,
  eventCancelled,
  publication,
  simulateHeaders,
  secretsIn,
};
