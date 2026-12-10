import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { ChannelModel, ConfirmChannel, Options } from "amqplib";
import { ConfirmPublisher } from "../services/event-service/src/messaging/confirm.publisher";
import type { StoredEnvelope } from "../services/event-service/src/messaging/outbox.repository";
import { decodePaymentDelivery } from "../services/payment-service/src/messaging/contracts";
import { deliveryFixture } from "./payment-event-fixtures";

it("accepts the Event publisher's user-caused cancellation without fabricating causation", async () => {
  const envelope: StoredEnvelope = JSON.parse(
    readFileSync(
      "shared/contracts/events/fixtures/event-cancelled.v1.json",
      "utf8",
    ),
  );
  const attempt = "20000000-0000-4000-8000-000000000001";
  let sent!: {
    exchange: string;
    routingKey: string;
    content: Buffer;
    properties: Options.Publish;
  };
  const connection = Object.assign(new EventEmitter(), {
    close: jest.fn(async () => {}),
  });
  const channel = Object.assign(new EventEmitter(), {
    close: jest.fn(async () => {}),
    publish: jest.fn(
      (
        exchange: string,
        routingKey: string,
        content: Buffer,
        properties: Options.Publish,
        confirm: (error: Error | null) => void,
      ) => {
        sent = { exchange, routingKey, content, properties };
        queueMicrotask(() => confirm(null));
        return true;
      },
    ),
  });
  const publisher = new ConfirmPublisher("amqp://127.0.0.1");
  publisher.attach(
    connection as unknown as ChannelModel,
    channel as unknown as ConfirmChannel,
  );
  try {
    await publisher.publish({
      event_id: envelope.event_id,
      claim_token: attempt,
      attempt_count: 1,
      correlation_id: "request-context",
      envelope,
    });
    const fixture = deliveryFixture("EventCancelled");
    const delivery = decodePaymentDelivery("payment.event-cancelled", {
      ...fixture,
      content: sent.content,
      fields: {
        ...fixture.fields,
        exchange: sent.exchange,
        routingKey: sent.routingKey,
      },
      properties: {
        ...fixture.properties,
        ...sent.properties,
        // AMQP encodes the publisher's persistent flag as delivery mode 2.
        deliveryMode: sent.properties.persistent ? 2 : 1,
      },
    });
    expect(delivery.event).toEqual(envelope);
    expect(delivery.correlationId).toBe("request-context");
    expect(delivery.causationId).toBeUndefined();
    expect(sent.properties.headers).not.toHaveProperty("causation_id");
    expect(sent.properties.headers).toMatchObject({
      schema_version: 1,
      "x-publish-attempt-id": attempt,
    });
    expect(channel.publish).toHaveBeenCalledTimes(1);
  } finally {
    await publisher.close();
  }
});
