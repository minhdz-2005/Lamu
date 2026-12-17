import type { Channel } from "amqplib";
import { PAYMENT_CATALOG } from "./catalog";

type TopologyChannel = Pick<
  Channel,
  "assertExchange" | "assertQueue" | "bindQueue"
>;

export async function declarePaymentTopology(
  channel: TopologyChannel,
): Promise<void> {
  for (const exchange of new Set(
    PAYMENT_CATALOG.events.map((event) => event.exchange),
  )) {
    await channel.assertExchange(exchange, "topic", {
      durable: true,
      autoDelete: false,
    });
  }
  const dead = PAYMENT_CATALOG.deadLetterExchange;
  await channel.assertExchange(dead.name, dead.type, {
    durable: dead.durable,
    autoDelete: false,
  });
  for (const queue of PAYMENT_CATALOG.queues) {
    await channel.assertQueue(queue.name, {
      durable: true,
      exclusive: false,
      autoDelete: false,
      arguments: {
        "x-dead-letter-exchange": dead.name,
        "x-dead-letter-routing-key": queue.name,
        // A consumer queue may be declared first by its producer (event-service
        // does this with a 24h TTL so an unconsumed backlog ages into the DLQ).
        // Queue arguments are immutable, so both sides must use the same value.
        ...(queue.ttlMs === undefined ? {} : { "x-message-ttl": queue.ttlMs }),
      },
    });
    await channel.assertQueue(queue.dlq, {
      durable: true,
      exclusive: false,
      autoDelete: false,
    });
    for (const binding of queue.bindings) {
      await channel.bindQueue(queue.name, binding.exchange, binding.routingKey);
    }
    await channel.bindQueue(queue.dlq, dead.name, queue.name);
  }
}
