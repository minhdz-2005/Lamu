import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ConfirmChannel, Options } from "amqplib";
import { consumePaymentQueue } from "../services/payment-service/src/messaging/consumer";
import { paymentPublication } from "../services/payment-service/src/messaging/contracts";
import { declarePaymentTopology } from "../services/payment-service/src/messaging/topology";
import { PAYMENT_CATALOG } from "../services/payment-service/src/messaging/catalog";
import {
  eventually,
  getEventually,
  IsolatedPaymentBroker,
} from "./payment-broker-helpers";

const cases = [
  [
    "payment.checkout",
    "luma.registration",
    "reservation.created.v1",
    "reservation-created.v1.json",
  ],
  [
    "payment.event-cancelled",
    "luma.event",
    "event.cancelled.v1",
    "event-cancelled.v1.json",
  ],
] as const;
const correlation = "c".repeat(255);
const causation = "60000000-0000-4000-8000-000000000101";

function fixture(name: string): { bytes: Buffer; properties: Options.Publish } {
  const bytes = readFileSync(
    resolve(__dirname, "../shared/contracts/events/fixtures", name),
  );
  const event = JSON.parse(bytes.toString());
  return {
    bytes,
    properties: {
      persistent: true,
      messageId: event.event_id,
      type: event.event_type,
      timestamp: Date.parse(event.occurred_at) / 1000,
      correlationId: correlation,
      headers: { causation_id: causation },
    },
  };
}

function latch(): { promise: Promise<void>; release(): void } {
  let release!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  return { promise, release };
}

describe("PAY-04 isolated RabbitMQ topology and delivery", () => {
  const broker = new IsolatedPaymentBroker();
  let channel: ConfirmChannel;

  beforeAll(async () => {
    await broker.start();
    channel = await (await broker.connection()).createConfirmChannel();
    await declarePaymentTopology(channel);
  }, 120000);

  beforeEach(async () => {
    for (const [queue] of cases) {
      await channel.purgeQueue(queue);
      await channel.purgeQueue(`${queue}.dlq`);
    }
  });

  afterAll(async () => {
    await broker.dispose();
  }, 30000);

  it("declares idempotent exact Payment-owned durable topology", async () => {
    await declarePaymentTopology(channel);
    const exchanges = (await broker.management("/api/exchanges/%2F")) as Array<
      Record<string, unknown>
    >;
    expect(
      exchanges
        .filter((item) => String(item.name).startsWith("luma."))
        .map((item) => ({
          name: item.name,
          type: item.type,
          durable: item.durable,
          auto_delete: item.auto_delete,
        }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
    ).toEqual([
      { name: "luma.dead", type: "direct", durable: true, auto_delete: false },
      { name: "luma.event", type: "topic", durable: true, auto_delete: false },
      {
        name: "luma.payment",
        type: "topic",
        durable: true,
        auto_delete: false,
      },
      {
        name: "luma.registration",
        type: "topic",
        durable: true,
        auto_delete: false,
      },
    ]);
    const queues = (await broker.management("/api/queues/%2F")) as Array<
      Record<string, unknown>
    >;
    expect(queues.map((item) => item.name).sort()).toEqual(
      cases.flatMap(([queue]) => [queue, `${queue}.dlq`]).sort(),
    );
    for (const [queue, exchange, key] of cases) {
      const ttlMs = PAYMENT_CATALOG.queues.find(
        (entry) => entry.name === queue,
      )?.ttlMs;
      const declaredArguments = {
        "x-dead-letter-exchange": "luma.dead",
        "x-dead-letter-routing-key": queue,
        ...(ttlMs === undefined ? {} : { "x-message-ttl": ttlMs }),
      };
      expect(queues.find((item) => item.name === queue)).toMatchObject({
        durable: true,
        auto_delete: false,
        exclusive: false,
        arguments: declaredArguments,
      });
      expect(queues.find((item) => item.name === queue)?.arguments).toEqual({
        ...declaredArguments,
        // RabbitMQ 4.4 records its selected default type even when the client omits it.
        "x-queue-type": queues.find((item) => item.name === queue)?.type,
      });
      expect(queues.find((item) => item.name === `${queue}.dlq`)).toMatchObject(
        {
          durable: true,
          auto_delete: false,
          exclusive: false,
          arguments: {},
        },
      );
      expect(
        queues.find((item) => item.name === `${queue}.dlq`)?.arguments,
      ).toEqual({
        "x-queue-type": queues.find((item) => item.name === `${queue}.dlq`)
          ?.type,
      });
      const bindings = (await broker.management(
        `/api/queues/%2F/${queue}/bindings`,
      )) as Array<Record<string, unknown>>;
      expect(
        bindings
          .filter((item) => item.source !== "")
          .map((item) => [item.source, item.routing_key]),
      ).toEqual([[exchange, key]]);
      const deadBindings = (await broker.management(
        `/api/queues/%2F/${queue}.dlq/bindings`,
      )) as Array<Record<string, unknown>>;
      expect(
        deadBindings
          .filter((item) => item.source !== "")
          .map((item) => [item.source, item.routing_key]),
      ).toEqual([["luma.dead", queue]]);
    }
  });

  it.each(cases)(
    "%s uses prefetch one and acknowledges only after handler completion",
    async (queue, exchange, key, file) => {
      const consumerChannel = await (await broker.connection()).createChannel();
      const entered = latch();
      const release = latch();
      let calls = 0;
      const handler = jest.fn(async () => {
        calls += 1;
        if (calls === 1) {
          entered.release();
          await release.promise;
        }
      });
      const consumer = await consumePaymentQueue(
        consumerChannel,
        queue,
        handler,
      );
      try {
        const message = fixture(file);
        channel.publish(exchange, key, message.bytes, message.properties);
        channel.publish(exchange, key, message.bytes, message.properties);
        await channel.waitForConfirms();
        await entered.promise;
        expect((await channel.checkQueue(queue)).messageCount).toBe(1);
        expect(handler).toHaveBeenCalledTimes(1);
        // The management database samples consumer metadata; AMQP delivery is already live.
        const registered = await eventually(async () => {
          const consumers = (await broker.management(
            "/api/consumers/%2F",
          )) as Array<{ queue: { name: string } }>;
          return consumers.find((entry) => entry.queue.name === queue);
        });
        expect(registered).toMatchObject({
          ack_required: true,
          prefetch_count: 1,
        });
        release.release();
        await eventually(async () =>
          handler.mock.calls.length === 2 ? true : undefined,
        );
        await eventually(async () =>
          (await channel.checkQueue(queue)).messageCount === 0
            ? true
            : undefined,
        );
      } finally {
        release.release();
        await consumer.stop();
        await consumerChannel.close();
      }
      expect((await channel.checkQueue(queue)).messageCount).toBe(0);
    },
  );

  it("publishes all three Payment wire fixtures through catalog routes with canonical metadata", async () => {
    const observer = await (await broker.connection()).createChannel();
    const { queue } = await observer.assertQueue("", {
      exclusive: true,
      autoDelete: true,
    });
    const outbound = [
      ["payment-succeeded.v1.json", "payment.succeeded.v1"],
      ["payment-failed.v1.json", "payment.failed.v1"],
      ["refund-completed.v1.json", "refund.completed.v1"],
    ] as const;
    try {
      for (const [file, route] of outbound) {
        await observer.bindQueue(queue, "luma.payment", route);
        const message = fixture(file);
        const publication = paymentPublication(
          JSON.parse(message.bytes.toString()),
          {
            correlationId: correlation,
            causationId: causation,
          },
        );
        channel.publish(
          publication.exchange,
          publication.routingKey,
          message.bytes,
          publication.options,
        );
        await channel.waitForConfirms();
        const delivered = await getEventually(observer, queue);
        expect(delivered.content).toEqual(message.bytes);
        expect(delivered.fields).toMatchObject({
          exchange: "luma.payment",
          routingKey: route,
        });
        expect(delivered.properties).toMatchObject({
          messageId: message.properties.messageId,
          type: message.properties.type,
          deliveryMode: 2,
          timestamp: message.properties.timestamp,
          correlationId: correlation,
          headers: { causation_id: causation },
        });
        observer.ack(delivered);
      }
      expect(() =>
        paymentPublication(
          JSON.parse(fixture("payment-succeeded.v1.json").bytes.toString()),
          { correlationId: "c".repeat(256) },
        ),
      ).toThrow();
    } finally {
      await observer.close();
    }
  });

  it("retries malformed input for the actual 1s/5s/25s policy then preserves it in its DLQ", async () => {
    const consumerChannel = await (await broker.connection()).createChannel();
    const handler = jest.fn(async () => undefined);
    const reports: unknown[] = [];
    const consumer = await consumePaymentQueue(
      consumerChannel,
      "payment.checkout",
      handler,
      {
        report: (failure) => {
          reports.push(failure);
        },
      },
    );
    const bytes = Buffer.from('{"invalid":"must retain original bytes"}');
    const { properties } = fixture("reservation-created.v1.json");
    const started = Date.now();
    try {
      channel.publish(
        "luma.registration",
        "reservation.created.v1",
        bytes,
        properties,
      );
      await channel.waitForConfirms();
      const dead = await getEventually(channel, "payment.checkout.dlq", 45000);
      expect(Date.now() - started).toBeGreaterThanOrEqual(31000);
      expect(handler).not.toHaveBeenCalled();
      expect(reports).toHaveLength(1);
      expect(reports[0]).toEqual({
        queue: "payment.checkout",
        kind: "rejected",
        attempts: 4,
        message_id: properties.messageId,
        correlation_id: correlation,
      });
      expect(dead.content).toEqual(bytes);
      expect(dead.properties).toMatchObject({
        messageId: properties.messageId,
        correlationId: correlation,
        headers: {
          causation_id: causation,
          "x-death": [
            expect.objectContaining({
              queue: "payment.checkout",
              reason: "rejected",
              count: 1,
              exchange: "luma.registration",
              "routing-keys": ["reservation.created.v1"],
            }),
          ],
        },
      });
      channel.ack(dead);
    } finally {
      await consumer.stop();
      await consumerChannel.close();
    }
  }, 60000);

  it.each(cases)(
    "%s routes exhausted handler failures to only its own DLQ",
    async (queue, exchange, key, file) => {
      const consumerChannel = await (await broker.connection()).createChannel();
      const handler = jest.fn(async () => {
        throw new Error("transaction rejected");
      });
      const report = jest.fn();
      const consumer = await consumePaymentQueue(
        consumerChannel,
        queue,
        handler,
        { sleep: async () => undefined, report },
      );
      try {
        const message = fixture(file);
        channel.publish(exchange, key, message.bytes, message.properties);
        await channel.waitForConfirms();
        const dead = await getEventually(channel, `${queue}.dlq`);
        expect(handler).toHaveBeenCalledTimes(4);
        expect(report).toHaveBeenCalledWith({
          queue,
          kind: "rejected",
          attempts: 4,
          message_id: message.properties.messageId,
          correlation_id: message.properties.correlationId,
        });
        expect(dead.content).toEqual(message.bytes);
        expect(dead.properties.headers).toMatchObject({
          causation_id: causation,
          "x-death": [
            expect.objectContaining({ queue, reason: "rejected", count: 1 }),
          ],
        });
        const other = cases.find(([name]) => name !== queue)![0];
        expect((await channel.checkQueue(`${other}.dlq`)).messageCount).toBe(0);
        channel.ack(dead);
      } finally {
        await consumer.stop();
        await consumerChannel.close();
      }
    },
  );

  it("retains confirmed persistent envelopes and topology across a real broker restart", async () => {
    for (const [, exchange, key, file] of cases) {
      const message = fixture(file);
      channel.publish(exchange, key, message.bytes, message.properties);
    }
    await channel.waitForConfirms();
    await broker.restart();
    channel = await (await broker.connection()).createConfirmChannel();
    for (const [queue, , , file] of cases) {
      const recovered = await getEventually(channel, queue);
      const expected = fixture(file);
      expect(recovered.content).toEqual(expected.bytes);
      expect(recovered.properties).toMatchObject({
        messageId: expected.properties.messageId,
        deliveryMode: 2,
        type: expected.properties.type,
        timestamp: expected.properties.timestamp,
        correlationId: correlation,
        headers: { causation_id: causation },
      });
      channel.ack(recovered);
    }
    await declarePaymentTopology(channel);
  }, 120000);
});
