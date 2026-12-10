import {
  validatePaymentEvent,
  decodePaymentDelivery,
  paymentPublication,
} from "../services/payment-service/src/messaging/contracts";
import {
  EVENT_CONTRACTS_DIR,
  PAYMENT_CATALOG,
} from "../services/payment-service/src/messaging/catalog";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eventFixture, deliveryFixture } from "./payment-event-fixtures";

describe("PAY-04 canonical event contracts and transport mapping", () => {
  it.each([
    "ReservationCreated",
    "EventCancelled",
    "PaymentSucceeded",
    "PaymentFailed",
    "RefundCompleted",
  ])("accepts the frozen %s fixture without changing it", (type) => {
    const event = eventFixture(type),
      before = structuredClone(event);
    expect(validatePaymentEvent(event)).toBe(true);
    expect(event).toEqual(before);
  });

  it.each(PAYMENT_CATALOG.events.map((entry) => [entry.eventType, entry]))(
    "declares the canonical %s producer from its schema",
    (_type, entry) => {
      const schema = JSON.parse(
        readFileSync(join(EVENT_CONTRACTS_DIR, entry.schema), "utf8"),
      );
      expect(entry.producer).toBe(schema.properties.producer.const);
      expect(eventFixture(entry.eventType).producer).toBe(entry.producer);
    },
  );

  it.each([
    null,
    [],
    "event",
    1,
    { event_type: "__proto__" },
    { event_type: "Unknown" },
  ])("rejects non-contract input %#", (value) => {
    expect(validatePaymentEvent(value)).toBe(false);
  });

  it.each([
    (event: ReturnType<typeof eventFixture>) => ({ ...event, version: 2 }),
    (event: ReturnType<typeof eventFixture>) => ({ ...event, unknown: true }),
    (event: ReturnType<typeof eventFixture>) => ({
      ...event,
      producer: "payment",
    }),
    (event: ReturnType<typeof eventFixture>) => ({
      ...event,
      aggregate_id: "not-a-uuid",
    }),
    (event: ReturnType<typeof eventFixture>) => ({
      ...event,
      occurred_at: "2026-11-27T00:00:00+07:00",
    }),
    (event: ReturnType<typeof eventFixture>) => ({
      ...event,
      payload: { ...event.payload, unexpected: 1 },
    }),
    (event: ReturnType<typeof eventFixture>) => ({
      ...event,
      payload: { ...event.payload, total_amount: 1 },
    }),
    (event: ReturnType<typeof eventFixture>) => ({
      ...event,
      payload: { ...event.payload, total_amount: "1e2" },
    }),
    (event: ReturnType<typeof eventFixture>) => ({
      ...event,
      payload: { ...event.payload, expires_at: "invalid" },
    }),
  ])("rejects schema violation %#", (change) => {
    expect(
      validatePaymentEvent(change(eventFixture("ReservationCreated"))),
    ).toBe(false);
  });

  it.each([
    "ReservationCreated",
    "EventCancelled",
    "PaymentSucceeded",
    "PaymentFailed",
    "RefundCompleted",
  ])("checks aggregate identity for %s in addition to JSON Schema", (type) => {
    const event = eventFixture(type);
    expect(
      validatePaymentEvent({
        ...event,
        aggregate_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      }),
    ).toBe(false);
  });

  it("keeps old timestamps and wire-valid zero money separate from future domain rules", () => {
    const event = eventFixture("ReservationCreated");
    expect(
      validatePaymentEvent({
        ...event,
        event_id: event.payload.event_id,
        payload: { ...event.payload, total_amount: "0.00" },
      }),
    ).toBe(true);
    expect(
      decodePaymentDelivery("payment.checkout", deliveryFixture()).event
        .occurred_at,
    ).toBe(event.occurred_at);
  });

  it("preserves transport context and freezes only its own parsed event", () => {
    const original = deliveryFixture();
    const headers = { causation_id: "10000000-0000-4000-8000-000000000001" };
    const message = {
      ...original,
      properties: { ...original.properties, headers },
    };
    const parsed = decodePaymentDelivery("payment.checkout", message);
    expect(parsed).toMatchObject({
      messageId: message.properties.messageId,
      correlationId: message.properties.correlationId,
      causationId: headers.causation_id,
      timestamp: message.properties.timestamp,
    });
    expect(Object.isFrozen(parsed.event.payload)).toBe(true);
    expect(Object.isFrozen(message.properties)).toBe(false);
  });

  it.each([
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      content: Buffer.from("not JSON secret"),
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      content: Buffer.from([0xff]),
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      properties: { ...message.properties, messageId: undefined },
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      properties: {
        ...message.properties,
        messageId: "10000000-0000-4000-8000-000000000001",
      },
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      properties: { ...message.properties, type: "EventCancelled" },
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      properties: { ...message.properties, timestamp: 1 },
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      properties: { ...message.properties, deliveryMode: 1 },
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      properties: {
        ...message.properties,
        headers: { causation_id: "secret" },
      },
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      fields: { ...message.fields, routingKey: "reservation.created.v2" },
    }),
    (message: ReturnType<typeof deliveryFixture>) => ({
      ...message,
      fields: { ...message.fields, exchange: "luma.event" },
    }),
  ])(
    "rejects malformed content, transport or routing %# without echoing it",
    (change) => {
      expect(() =>
        decodePaymentDelivery("payment.checkout", change(deliveryFixture())),
      ).toThrow(/^Payment event rejected:/);
      try {
        decodePaymentDelivery("payment.checkout", change(deliveryFixture()));
      } catch (error) {
        expect(String(error)).not.toContain("secret");
      }
    },
  );

  it("rejects a valid event on the wrong Payment queue", () => {
    expect(() =>
      decodePaymentDelivery(
        "payment.checkout",
        deliveryFixture("EventCancelled"),
      ),
    ).toThrow();
    expect(
      decodePaymentDelivery(
        "payment.event-cancelled",
        deliveryFixture("EventCancelled"),
      ).event.event_type,
    ).toBe("EventCancelled");
  });

  it.each([null, 12, "not-a-uuid"])(
    "rejects present non-UUID causation %#",
    (causation) => {
      const message = deliveryFixture();
      expect(() =>
        decodePaymentDelivery("payment.checkout", {
          ...message,
          properties: {
            ...message.properties,
            headers: { causation_id: causation },
          },
        }),
      ).toThrow("INVALID_METADATA");
    },
  );

  it.each(["x".repeat(256), "é".repeat(128)])(
    "rejects correlation beyond the AMQP byte limit %#",
    (correlationId) => {
      expect(() =>
        paymentPublication(eventFixture("PaymentSucceeded"), { correlationId }),
      ).toThrow("INVALID_METADATA");
    },
  );

  it.each(["x".repeat(255), "é".repeat(127) + "x"])(
    "preserves a 255-byte correlation %#",
    (correlationId) => {
      expect(
        paymentPublication(eventFixture("PaymentSucceeded"), { correlationId })
          .options.correlationId,
      ).toBe(correlationId);
    },
  );

  it.each(["PaymentSucceeded", "PaymentFailed", "RefundCompleted"])(
    "maps %s publication metadata without publishing",
    (type) => {
      const event = eventFixture(type),
        before = structuredClone(event);
      const result = paymentPublication(event, {
        correlationId: "x".repeat(200),
        causationId: "10000000-0000-4000-8000-000000000001",
      });
      expect(result.exchange).toBe("luma.payment");
      expect(result.options).toMatchObject({
        persistent: true,
        messageId: event.event_id,
        type,
        timestamp: Math.floor(Date.parse(event.occurred_at) / 1000),
        correlationId: "x".repeat(200),
        headers: { causation_id: "10000000-0000-4000-8000-000000000001" },
        mandatory: type !== "RefundCompleted",
      });
      expect(event).toEqual(before);
    },
  );

  it("never fabricates causation/correlation or publishes another service's event", () => {
    const result = paymentPublication(eventFixture("RefundCompleted"));
    expect(result.options.headers).toBeUndefined();
    expect(result.options.correlationId).toBeUndefined();
    expect(() =>
      paymentPublication(eventFixture("ReservationCreated")),
    ).toThrow();
    expect(() =>
      paymentPublication({ ...eventFixture("PaymentFailed"), version: 2 }),
    ).toThrow();
  });
});
