import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import amqp, { Channel, ChannelModel, ConsumeMessage } from "amqplib";
import { NotificationIngestService, EmailDeliveryFailedError } from "../application/notification-ingest.service";
import { parseNotificationEvent } from "../domain/notification-event";

const SOURCE_EXCHANGE = "luma.registration";
const DEAD_EXCHANGE = "luma.dead";
const MAIN_QUEUE = "notification.email";
const DLQ_QUEUE = "notification.email.dlq";
const PREFETCH_COUNT = 10;

const BINDING_KEYS = [
  "registration.confirmed.v1",
  "ticket.issued.v1",
  "reservation.released.v1",
  "booking.cancelled.v1",
] as const;

const DEFAULT_RETRY_DELAYS_MS = [1000, 5000, 25000];
const CONNECT_RETRY_DELAY_MS = 2000;
const MAX_INITIAL_CONNECT_ATTEMPTS = 10;

@Injectable()
export class RabbitMqConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMqConsumer.name);
  private consumerTag: string | null = null;
  private readonly inFlight = new Set<Promise<void>>();
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private closing = false;
  private reconnecting = false;
  private readonly retryDelaysMs: number[];

  constructor(private readonly ingestService: NotificationIngestService) {
    const fromEnv = process.env.CONSUMER_RETRY_DELAYS_MS;
    this.retryDelaysMs = fromEnv
      ? fromEnv.split(",").map((v) => Number(v.trim())).filter((n) => n >= 0)
      : DEFAULT_RETRY_DELAYS_MS;
  }
  isReady(): boolean{
    return Boolean(
      this.connection && this.channel && !this.closing && !this.reconnecting
    );
  }
  async onModuleInit() {
    await this.connectWithRetry(MAX_INITIAL_CONNECT_ATTEMPTS);
  }
  async onModuleDestroy() {
    this.closing = true;
    try {
      // 1. Báo RabbitMQ ngừng đẩy thêm tin MỚI vào consumer này
      if (this.channel && this.consumerTag) {
        await this.channel.cancel(this.consumerTag);
      }
      // 2. Chờ các tin đang gửi dở (in-flight) xử lý & ack xong hẳn
      if (this.inFlight.size > 0) {
        this.logger.log(
          `Draining ${this.inFlight.size} in-flight message(s) before shutdown...`,
        );
        await Promise.allSettled([...this.inFlight]);
      }
      // 3. Mới đóng channel và TCP connection gọn gàng
      await this.channel?.close();
      await this.connection?.close();
      this.logger.log("RabbitMQ consumer shut down cleanly");
    } catch (err) {
      this.logger.warn(`Error closing RabbitMQ connection: ${String(err)}`);
    }
  }

  private async connectWithRetry(maxAttempts: number) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.closing) return;
      try {
        await this.connectAndConsume();
        return;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `RabbitMQ connect attempt ${attempt}/${maxAttempts} failed: ${errMsg}`,
        );
        if (attempt === maxAttempts) {
          throw err;
        }
        await this.sleep(CONNECT_RETRY_DELAY_MS);
      }
    }
  }

  private scheduleReconnect() {
    if (this.closing || this.reconnecting) return;
    this.reconnecting = true;
    this.connection = null;
    this.channel = null;

    void (async () => {
      while (!this.closing) {
        try {
          this.logger.warn("Attempting to reconnect to RabbitMQ...");
          await this.connectAndConsume();
          this.reconnecting = false;
          return;
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`RabbitMQ reconnect failed: ${errMsg}`);
          await this.sleep(CONNECT_RETRY_DELAY_MS);
        }
      }
      this.reconnecting = false;
    })();
  }

  private async connectAndConsume() {
    const url =
      process.env.RABBITMQ_URL ?? "amqp://luma:local_dev_only@rabbitmq:5672";

    const connection = await amqp.connect(url);
    connection.on("error", (err) => {
      if (!this.closing) {
        this.logger.error(`RabbitMQ connection error: ${err.message}`);
      }
    });
    connection.on("close", () => {
      if (!this.closing) {
        this.logger.warn("RabbitMQ connection closed unexpectedly");
        this.scheduleReconnect();
      }
    });

    const channel = await connection.createChannel();
    channel.on("error", (err) => {
      if (!this.closing) {
        this.logger.error(`RabbitMQ channel error: ${err.message}`);
      }
    });

    this.connection = connection;
    this.channel = channel;

    // 1. Khai báo Exchanges (durable = true, autoDelete = false)
    await this.channel.assertExchange(SOURCE_EXCHANGE, "topic", {
      durable: true,
      autoDelete: false,
    });
    await this.channel.assertExchange(DEAD_EXCHANGE, "direct", {
      durable: true,
      autoDelete: false,
    });

    // 2. Khai báo DLQ và bind vào luma.dead bằng đúng tên queue chính
    await this.channel.assertQueue(DLQ_QUEUE, { durable: true });
    await this.channel.bindQueue(DLQ_QUEUE, DEAD_EXCHANGE, MAIN_QUEUE);

    // 3. Khai báo queue chính gắn dead-letter args
    await this.channel.assertQueue(MAIN_QUEUE, {
      durable: true,
      arguments: {
        "x-dead-letter-exchange": DEAD_EXCHANGE,
        "x-dead-letter-routing-key": MAIN_QUEUE,
      },
    });

    // 4. Bind 4 routing keys từ luma.registration
    for (const key of BINDING_KEYS) {
      await this.channel.bindQueue(MAIN_QUEUE, SOURCE_EXCHANGE, key);
    }

    // 5. Đặt prefetch = 10 theo messaging.md §3
    await this.channel.prefetch(PREFETCH_COUNT);

    this.logger.log(
      `RabbitMQ topology ready. Consuming queue="${MAIN_QUEUE}" (prefetch=${PREFETCH_COUNT})`,
    );

    const { consumerTag } = await this.channel.consume(
      MAIN_QUEUE,
      (msg) => {
        if (!msg) return;
        const task = this.handleWithRetry(msg).finally(() => {
          this.inFlight.delete(task);
        });
        this.inFlight.add(task);
      },
      { noAck: false },
    );
    this.consumerTag = consumerTag;
  }

  private async handleWithRetry(msg: ConsumeMessage) {
    const ch = this.channel;
    if (!ch) return;

    const rawBody = msg.content.toString("utf-8");
    const amqpMessageId = msg.properties.messageId as string | undefined;
    const correlationId = msg.properties.correlationId as string | undefined;

    for (let attempt = 1; attempt <= this.retryDelaysMs.length; attempt++) {
      try {
        const event = parseNotificationEvent(rawBody, amqpMessageId);
        await this.ingestService.ingest(event, correlationId);

        // Chỉ ack SAU KHI DB transaction đã commit thành công
        ch.ack(msg);
        return;
      } catch (err) {
        if (err instanceof EmailDeliveryFailedError) {
          this.logger.error(
            `SMTP retries exhausted (routingKey=${msg.fields.routingKey}, correlation_id=${correlationId ?? "-"}), ` +
            `sending message to DLQ "${DLQ_QUEUE}": ${err.message}`,
          );
          ch.nack(msg, false, false);
          return;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Failed attempt ${attempt}/${this.retryDelaysMs.length} ` +
          `(routingKey=${msg.fields.routingKey}, correlation_id=${correlationId ?? "-"}): ${errMsg}`,
        );

        if (attempt < this.retryDelaysMs.length) {
          await this.sleep(this.retryDelaysMs[attempt - 1]);
        } else {
          // Hết 3 lần: nack với requeue=false -> rơi vào luma.dead -> notification.email.dlq
          this.logger.error(
            `Exhausted retries, sending message to DLQ "${DLQ_QUEUE}"`,
          );
          ch.nack(msg, false, false);
        }
      }
    }
  }

  private sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}