// Publisher confirms + mandatory routing, ported from Identity M3
// (services/identity-service/src/messaging/confirm.publisher.ts). A message is
// SENT only after the broker confirms it AND routed it to at least one queue;
// a return (unroutable) or nack leaves the row for retry.
import {
  connect,
  type ChannelModel,
  type ConfirmChannel,
  type Message,
} from "amqplib";
import {
  CONSUMER_QUEUES,
  DEAD_LETTER_EXCHANGE,
  EXCHANGE,
  PRODUCER,
  ROUTES,
} from "./event-messages";
import type { Claim } from "./outbox.repository";

export class DeliveryError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
interface Attempt {
  eventId: string;
  returned: boolean;
  settle: (error?: DeliveryError) => void;
}
export class ConfirmPublisher {
  private connection?: ChannelModel;
  private channel?: ConfirmChannel;
  private generation = 0;
  private attempts = new Map<string, Attempt>();
  private blocked = false;
  private writable = true;
  private connecting?: Promise<void>;
  private closed = false;
  constructor(
    private readonly url: string,
    private readonly confirmMs = 10000,
  ) {}
  get ready() {
    return !!this.channel && !this.blocked && this.writable && !this.closed;
  }

  async ensure(): Promise<void> {
    if (this.closed) throw new DeliveryError("SHUTDOWN");
    if (this.connecting) return this.connecting;
    if (this.channel) return;
    const operation = this.open();
    this.connecting = operation;
    try {
      await operation;
    } finally {
      if (this.connecting === operation) this.connecting = undefined;
    }
  }
  // A queue an older release created rejects changed arguments with a channel
  // error, so every attempt gets its own channel: the confirm channel the outbox
  // publishes on must never be the one that dies. Retries keep the arguments the
  // queue really has (dead-letter config) and give up only on the newer one (TTL).
  private async declareQueue(
    connection: ChannelModel,
    name: string,
    args: Record<string, unknown>,
  ) {
    const { "x-message-ttl": _ttl, ...withoutTtl } = args;
    for (const [index, arguments_] of [args, withoutTtl, {}].entries()) {
      const channel = await connection.createChannel();
      // Without a channel error listener amqplib re-routes a 406 onto the
      // connection, which would close the confirm channel with it.
      channel.on("error", () => {});
      try {
        await channel.assertQueue(name, {
          durable: true,
          arguments: arguments_,
        });
        if (index)
          process.stderr.write(
            `WARN ${name} keeps the arguments it was created with; ` +
              `delete it to apply ${JSON.stringify(args)}\n`,
          );
        await channel.close();
        return;
      } catch (error) {
        await channel.close().catch(() => {});
        if (!index) continue;
        throw error;
      }
    }
  }
  private async open() {
    // setup timeout closes this generation; late RPC completion cannot resurrect it.
    let connection: ChannelModel | undefined;
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      if (connection) this.invalidate("SETUP_TIMEOUT");
    }, 5000);
    try {
      const url = new URL(this.url);
      url.searchParams.set("heartbeat", "10");
      connection = await connect(url.toString(), { timeout: 5000 });
      connection.on("error", () => {});
      if (expired || this.closed) {
        await connection.close();
        throw new DeliveryError("SETUP_TIMEOUT");
      }
      this.connection = connection;
      connection.on("close", () => {
        if (this.connection === connection)
          this.invalidate("CONNECTION_CLOSED");
      });
      const channel = await connection.createConfirmChannel();
      this.attach(connection, channel);
      await channel.assertExchange(EXCHANGE, "topic", {
        durable: true,
        autoDelete: false,
      });
      await channel.assertExchange(DEAD_LETTER_EXCHANGE, "direct", {
        durable: true,
        autoDelete: false,
      });
      for (const queue of CONSUMER_QUEUES) {
        await this.declareQueue(connection, queue.name, {
          "x-dead-letter-exchange": DEAD_LETTER_EXCHANGE,
          "x-dead-letter-routing-key": queue.name,
          ...("ttlMs" in queue ? { "x-message-ttl": queue.ttlMs } : {}),
        });
        await this.declareQueue(connection, queue.name + ".dlq", {});
      }
      const binder = await connection.createChannel();
      try {
        for (const queue of CONSUMER_QUEUES) {
          await binder.bindQueue(
            queue.name + ".dlq",
            DEAD_LETTER_EXCHANGE,
            queue.name,
          );
          for (const route of queue.routes)
            await binder.bindQueue(queue.name, EXCHANGE, route);
          const { consumerCount } = await binder.checkQueue(queue.name);
          if (!consumerCount)
            process.stderr.write(
              `WARN ${queue.name} has no consumer; messages wait` +
                ("ttlMs" in queue ? " until their TTL expires" : "") +
                "\n",
            );
        }
      } finally {
        await binder.close().catch(() => {});
      }
      if (expired || this.closed || this.channel !== channel)
        throw new DeliveryError("SETUP_FAILED");
    } catch (e) {
      this.invalidate("CONNECT_FAILED");
      if (connection) void connection.close().catch(() => {});
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Bound per channel generation; exposed for transport fault tests. */
  attach(connection: ChannelModel, channel: ConfirmChannel) {
    this.connection = connection;
    this.channel = channel;
    this.blocked = false;
    this.writable = true;
    const generation = ++this.generation;
    const current = () => generation === this.generation;
    const fail = (code: string) => {
      if (current()) this.invalidate(code);
    };
    channel.on("return", (msg: Message) => {
      if (!current()) return;
      const token = msg.properties.headers?.["x-publish-attempt-id"];
      const attempt =
        typeof token === "string" ? this.attempts.get(token) : undefined;
      if (!attempt || attempt.eventId !== msg.properties.messageId) {
        fail("RETURN_CORRELATION");
        return;
      }
      // Must remain synchronous: basic.return precedes publisher confirm.
      attempt.returned = true;
    });
    channel.on("error", () => fail("CHANNEL_ERROR"));
    channel.on("close", () => fail("CHANNEL_CLOSED"));
    channel.on("handler-error", () => fail("HANDLER_ERROR"));
    channel.on("drain", () => {
      if (current()) this.writable = true;
    });
    connection.on("error", () => fail("CONNECTION_ERROR"));
    connection.on("close", () => fail("CONNECTION_CLOSED"));
    connection.on("handler-error", () => fail("HANDLER_ERROR"));
    connection.on("blocked", () => {
      if (current()) this.blocked = true;
    });
    connection.on("unblocked", () => {
      if (current()) this.blocked = false;
    });
  }

  async publish(claim: Claim): Promise<void> {
    const deadline = Date.now() + this.confirmMs;
    while (this.channel && !this.ready && !this.closed && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 5));
    const channel = this.channel;
    if (!channel || !this.ready) throw new DeliveryError("NOT_READY");
    const generation = this.generation;
    if (this.attempts.has(claim.claim_token))
      throw new DeliveryError("DUPLICATE_ATTEMPT");
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          if (generation === this.generation)
            this.invalidate("CONFIRM_TIMEOUT");
        },
        Math.max(1, deadline - Date.now()),
      );
      const attempt: Attempt = {
        eventId: claim.envelope.event_id,
        returned: false,
        settle: (error) => {
          if (this.attempts.get(claim.claim_token) !== attempt) return;
          clearTimeout(timer);
          this.attempts.delete(claim.claim_token);
          if (error) reject(error);
          else resolve();
        },
      };
      this.attempts.set(claim.claim_token, attempt);
      try {
        const envelope = claim.envelope;
        this.writable = channel.publish(
          EXCHANGE,
          ROUTES[envelope.event_type as keyof typeof ROUTES],
          Buffer.from(JSON.stringify(envelope)),
          {
            messageId: envelope.event_id,
            contentType: "application/json",
            contentEncoding: "utf-8",
            persistent: true,
            mandatory: true,
            type: envelope.event_type,
            appId: PRODUCER,
            // messaging.md §5: correlation_id = X-Request-Id of the request
            // that caused the change; timestamp = occurred_at.
            ...(claim.correlation_id ? { correlationId: claim.correlation_id } : {}),
            timestamp: Math.floor(Date.parse(envelope.occurred_at) / 1000),
            headers: {
              // User-caused Event messages have no causal message ID.
              // Omit causation_id instead of sending a non-UUID placeholder.
              schema_version: envelope.version,
              "x-publish-attempt-id": claim.claim_token,
            },
          },
          (error) => {
            if (generation !== this.generation) return;
            attempt.settle(
              error
                ? new DeliveryError("NACK_OR_CLOSED")
                : attempt.returned
                  ? new DeliveryError("RETURNED")
                  : undefined,
            );
          },
        );
      } catch {
        this.invalidate("PUBLISH_ERROR");
      }
    });
  }
  private invalidate(code: string) {
    ++this.generation;
    const channel = this.channel,
      connection = this.connection;
    this.channel = undefined;
    this.connection = undefined;
    for (const attempt of this.attempts.values())
      attempt.settle(new DeliveryError(code));
    if (channel) void channel.close().catch(() => {});
    if (connection) void connection.close().catch(() => {});
  }
  async close() {
    this.closed = true;
    this.invalidate("SHUTDOWN");
  }
}
