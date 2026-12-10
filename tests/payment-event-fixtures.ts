import { readFileSync } from "node:fs";
import type { ConsumeMessage } from "amqplib";

const root = "shared/contracts/events/";
export const paymentCatalog = JSON.parse(
  readFileSync(root + "payment.catalog.v1.json", "utf8"),
);

export function eventFixture(type: string) {
  const entry = paymentCatalog.events.find(
    (event: { eventType: string }) => event.eventType === type,
  );
  if (!entry) throw new Error("Unknown test event");
  return JSON.parse(readFileSync(root + entry.fixture, "utf8"));
}

export function deliveryFixture(type = "ReservationCreated"): ConsumeMessage {
  const event = eventFixture(type);
  const entry = paymentCatalog.events.find(
    (item: { eventType: string }) => item.eventType === type,
  );
  return {
    content: Buffer.from(JSON.stringify(event)),
    fields: {
      consumerTag: "test-consumer",
      deliveryTag: 1,
      redelivered: false,
      exchange: entry.exchange,
      routingKey: entry.routingKey,
    },
    properties: {
      contentType: "application/json",
      contentEncoding: undefined,
      headers: {},
      deliveryMode: 2,
      priority: undefined,
      correlationId: "correlation-" + "x".repeat(200),
      replyTo: undefined,
      expiration: undefined,
      messageId: event.event_id,
      timestamp: Math.floor(Date.parse(event.occurred_at) / 1000),
      type: event.event_type,
      userId: undefined,
      appId: undefined,
      clusterId: undefined,
    },
  };
}
