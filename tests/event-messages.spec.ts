import Ajv from "ajv";
import formats from "ajv-formats";
import fs from "node:fs";
import {
  eventCancelled,
  eventPublished,
  eventUpdated,
  CONSUMER_QUEUES,
  EXCHANGE,
  ROUTES,
} from "../services/event-service/src/messaging/event-messages";

// The builders must produce exactly what shared/contracts/events promises.
const ajv = new Ajv({ strict: true });
formats(ajv);
const schema = (file: string) =>
  ajv.compile(
    JSON.parse(
      fs.readFileSync(`shared/contracts/events/${file}.v1.schema.json`, "utf8"),
    ),
  );
const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

const row = {
  id: "50000000-0000-4000-8000-000000000001",
  organization_id: "30000000-0000-4000-8000-000000000001",
  slug: "hoi-thao",
  title: "Hội thảo",
  status: "PUBLISHED",
  starts_at: new Date("2026-12-20T02:00:00Z"),
  ends_at: new Date("2026-12-20T10:00:00Z"),
  cancelled_reason: null as string | null,
};
const at = new Date("2026-11-23T00:00:00Z");

describe("Event message builders", () => {
  it("EventPublished matches its schema; aggregate_id equals payload.event_id", () => {
    const message = wire(eventPublished(row, at));
    expect(schema("event-published")(message)).toBe(true);
    expect(message.aggregate_id).toBe(message.payload.event_id);
  });

  it("EventUpdated has no organization_id", () => {
    const message = wire(eventUpdated(row, at));
    expect(schema("event-updated")(message)).toBe(true);
    expect(message.payload).not.toHaveProperty("organization_id");
  });

  it("EventCancelled carries the reason", () => {
    const message = wire(
      eventCancelled(
        { ...row, status: "CANCELLED", cancelled_reason: "Diễn giả ốm" },
        at,
      ),
    );
    expect(schema("event-cancelled")(message)).toBe(true);
    expect(message.payload.cancelled_reason).toBe("Diễn giả ốm");
  });

  it("every message type has a routing key and a fresh event_id", () => {
    expect(Object.keys(ROUTES).sort()).toEqual([
      "EventCancelled",
      "EventPublished",
      "EventUpdated",
    ]);
    expect(eventPublished(row, at).event_id).not.toBe(
      eventPublished(row, at).event_id,
    );
  });

  it("topology follows docs/api/messaging.md §1–§3", () => {
    expect(EXCHANGE).toBe("luma.event");
    expect(ROUTES).toEqual({
      EventPublished: "event.published.v1",
      EventUpdated: "event.updated.v1",
      EventCancelled: "event.cancelled.v1",
    });
    // Routing key derives from event_type: <aggregate>.<action>.v<version>.
    for (const [type, key] of Object.entries(ROUTES))
      expect(key).toBe(`event.${type.slice(5).toLowerCase()}.v1`);
    expect(CONSUMER_QUEUES.map((q) => q.name)).toEqual([
      "registration.event-snapshot",
      "payment.event-cancelled",
    ]);
  });
  it("declares consumer queues with only the §3 arguments, so Payment's own declaration matches", () => {
    // messaging.md §3: durable + x-dead-letter-exchange + x-dead-letter-routing-key.
    // An extra x-message-ttl makes RabbitMQ reject Payment's assertQueue
    // (precondition_failed) when Event declares the queue first.
    for (const queue of CONSUMER_QUEUES)
      expect(Object.keys(queue).sort()).toEqual(["name", "routes"]);
  });
});
