import { EventEmitter } from "node:events";
import { connect } from "amqplib";
import { paymentConfig } from "../services/payment-service/src/config";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresPaymentRepository } from "../services/payment-service/src/infrastructure/payment.repository";
import { createPaymentHandler } from "../services/payment-service/src/application/create-payment";
import { declarePaymentTopology } from "../services/payment-service/src/messaging/topology";
import { consumePaymentQueue } from "../services/payment-service/src/messaging/consumer";
import { startPaymentCheckoutWorker } from "../services/payment-service/src/messaging/checkout-worker";
import { startOutboxRelay } from "../services/payment-service/src/messaging/outbox.worker";
import { confirmPublisher } from "../services/payment-service/src/messaging/confirm-publisher";
import { PostgresOutboxRepository } from "../services/payment-service/src/infrastructure/outbox.repository";
import { PostgresCancellationRepository } from "../services/payment-service/src/infrastructure/cancellation.repository";
import { createCancellationHandler } from "../services/payment-service/src/application/cancel-event-payments";

jest.mock("amqplib", () => ({ connect: jest.fn() }));
jest.mock("../services/payment-service/src/infrastructure/database", () => ({
  createPaymentDatabase: jest.fn(),
}));
jest.mock(
  "../services/payment-service/src/infrastructure/payment.repository",
  () => ({ PostgresPaymentRepository: jest.fn() }),
);
jest.mock("../services/payment-service/src/application/create-payment", () => ({
  createPaymentHandler: jest.fn(),
}));
jest.mock("../services/payment-service/src/messaging/topology", () => ({
  declarePaymentTopology: jest.fn(),
}));
jest.mock("../services/payment-service/src/messaging/consumer", () => ({
  consumePaymentQueue: jest.fn(),
}));
jest.mock("../services/payment-service/src/messaging/outbox.worker", () => ({
  startOutboxRelay: jest.fn(),
}));
jest.mock(
  "../services/payment-service/src/messaging/confirm-publisher",
  () => ({
    confirmPublisher: jest.fn(),
  }),
);
jest.mock(
  "../services/payment-service/src/infrastructure/outbox.repository",
  () => ({ PostgresOutboxRepository: jest.fn() }),
);
jest.mock(
  "../services/payment-service/src/infrastructure/cancellation.repository",
  () => ({ PostgresCancellationRepository: jest.fn() }),
);
jest.mock(
  "../services/payment-service/src/application/cancel-event-payments",
  () => ({ createCancellationHandler: jest.fn() }),
);

const config = () =>
  paymentConfig({
    DATABASE_URL: "postgresql://host/payment_test",
    RABBITMQ_URL: "amqp://host",
    IDENTITY_URL: "http://identity-service:8080",
    PAYMENT_SIMULATE_HMAC_SECRET: "fixture-hmac-value-".repeat(3),
  });

function setup() {
  const order: string[] = [];
  const database = {
    $connect: jest.fn(async () => {
      order.push("db-connect");
    }),
    $disconnect: jest.fn(async () => {
      order.push("db-close");
    }),
  };
  const channel = Object.assign(new EventEmitter(), {
    close: jest.fn(async () => {
      order.push("channel-close");
    }),
  });
  // PAY-15: EventCancelled has its own consumer channel.
  const cancelChannel = Object.assign(new EventEmitter(), {
    close: jest.fn(async () => {
      order.push("cancel-channel-close");
    }),
  });
  const relayChannel = Object.assign(new EventEmitter(), {
    close: jest.fn(async () => {
      order.push("relay-channel-close");
    }),
  });
  const relay = {
    stop: jest.fn(async () => {
      order.push("relay-stop");
    }),
  };
  const publisher = { publish: jest.fn() };
  const connection = Object.assign(new EventEmitter(), {
    createChannel: jest
      .fn()
      .mockResolvedValueOnce(channel)
      .mockResolvedValueOnce(cancelChannel),
    createConfirmChannel: jest.fn(async () => relayChannel),
    close: jest.fn(async () => {
      order.push("connection-close");
    }),
  });
  const subscription = {
    stop: jest.fn(async () => {
      order.push("drain");
    }),
  };
  const cancelSubscription = {
    stop: jest.fn(async () => {
      order.push("drain-cancel");
    }),
  };
  const handler = jest.fn(async () => {});
  const cancelHandler = jest.fn(async () => {});
  jest
    .mocked(createPaymentDatabase)
    .mockReturnValue(
      database as unknown as ReturnType<typeof createPaymentDatabase>,
    );
  jest.mocked(connect).mockResolvedValue(connection as never);
  jest.mocked(createPaymentHandler).mockReturnValue(handler);
  jest
    .mocked(consumePaymentQueue)
    .mockImplementation(async (_channel, queue) =>
      queue === "payment.checkout" ? subscription : cancelSubscription,
    );
  jest.mocked(createCancellationHandler).mockReturnValue(cancelHandler);
  jest.mocked(declarePaymentTopology).mockResolvedValue(undefined);
  jest.mocked(confirmPublisher).mockReturnValue(publisher);
  jest.mocked(startOutboxRelay).mockReturnValue(relay);
  return {
    database,
    channel,
    cancelChannel,
    relayChannel,
    relay,
    publisher,
    connection,
    subscription,
    cancelSubscription,
    handler,
    cancelHandler,
    order,
  };
}

beforeEach(() => jest.resetAllMocks());

// PAY-18: every console.error call is one JSON log line; drop the clock.
function logged(log: jest.SpyInstance): Record<string, unknown>[] {
  return log.mock.calls.map((call) => {
    expect(call).toHaveLength(1);
    const { time, ...rest } = JSON.parse(String(call[0]));
    expect(time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    return rest;
  });
}

describe("PAY-05 checkout worker composition", () => {
  it("connects the real handler only to checkout and drains it before releasing owned resources", async () => {
    const dependencies = setup(),
      settings = config();
    const worker = await startPaymentCheckoutWorker(settings);
    expect(connect).toHaveBeenCalledWith(settings.rabbitUrl, {
      timeout: settings.probeTimeoutMs,
    });
    expect(declarePaymentTopology).toHaveBeenCalledWith(dependencies.channel);
    expect(PostgresPaymentRepository).toHaveBeenCalledWith(
      dependencies.database,
    );
    expect(createPaymentHandler).toHaveBeenCalledWith(
      expect.any(PostgresPaymentRepository),
      settings,
    );
    expect(consumePaymentQueue).toHaveBeenCalledTimes(2);
    expect(consumePaymentQueue).toHaveBeenCalledWith(
      dependencies.channel,
      "payment.checkout",
      dependencies.handler,
      { report: expect.any(Function) },
    );
    // PAY-15: EventCancelled on its own channel, same database pool.
    expect(PostgresCancellationRepository).toHaveBeenCalledWith(
      dependencies.database,
    );
    expect(createCancellationHandler).toHaveBeenCalledWith(
      expect.any(PostgresCancellationRepository),
    );
    expect(consumePaymentQueue).toHaveBeenCalledWith(
      dependencies.cancelChannel,
      "payment.event-cancelled",
      dependencies.cancelHandler,
      { report: expect.any(Function) },
    );
    expect(PostgresOutboxRepository).toHaveBeenCalledWith(
      dependencies.database,
    );
    expect(confirmPublisher).toHaveBeenCalledWith(dependencies.relayChannel, {
      confirmTimeoutMs: 10_000,
    });
    expect(startOutboxRelay).toHaveBeenCalledTimes(1);
    expect(startOutboxRelay).toHaveBeenCalledWith(
      expect.any(PostgresOutboxRepository),
      dependencies.publisher,
      { intervalMs: 500, batchSize: 100, report: expect.any(Function) },
    );
    await Promise.all([worker.stop(), worker.stop()]);
    expect(await worker.completion).toBe("stopped");
    expect(dependencies.relay.stop).toHaveBeenCalledTimes(1);
    expect(dependencies.order).toEqual([
      "db-connect",
      "relay-stop",
      "drain",
      "drain-cancel",
      "relay-channel-close",
      "cancel-channel-close",
      "channel-close",
      "connection-close",
      "db-close",
    ]);
    expect(dependencies.subscription.stop).toHaveBeenCalledTimes(1);
    expect(dependencies.cancelSubscription.stop).toHaveBeenCalledTimes(1);
  });

  it.each([
    "db",
    "rabbit",
    "channel",
    "topology",
    "consumer",
    "cancel-channel",
    "cancel-consumer",
    "relay",
  ])(
    "cleans up partial startup at %s without exposing credentials",
    async (failure) => {
      const dependencies = setup();
      const error = new Error("postgresql://secret:credential@private/db");
      if (failure === "db")
        dependencies.database.$connect.mockRejectedValue(error);
      if (failure === "rabbit") jest.mocked(connect).mockRejectedValue(error);
      if (failure === "channel")
        dependencies.connection.createChannel
          .mockReset()
          .mockRejectedValue(error);
      if (failure === "topology")
        jest.mocked(declarePaymentTopology).mockRejectedValue(error);
      if (failure === "consumer" || failure === "cancel-consumer")
        jest
          .mocked(consumePaymentQueue)
          .mockImplementation(async (_channel, queue) => {
            if (failure === "consumer" || queue === "payment.event-cancelled")
              throw error;
            return dependencies.subscription;
          });
      if (failure === "cancel-channel")
        dependencies.connection.createChannel
          .mockReset()
          .mockResolvedValueOnce(dependencies.channel)
          .mockRejectedValueOnce(error);
      if (failure === "relay")
        dependencies.connection.createConfirmChannel.mockRejectedValue(error);
      await expect(startPaymentCheckoutWorker(config())).rejects.toThrow(
        "Payment checkout worker startup failed",
      );
      expect(dependencies.database.$disconnect).toHaveBeenCalledTimes(1);
      const after = (...names: string[]) => (names.includes(failure) ? 1 : 0);
      expect(dependencies.connection.close).toHaveBeenCalledTimes(
        after(
          "channel",
          "topology",
          "consumer",
          "cancel-channel",
          "cancel-consumer",
          "relay",
        ),
      );
      expect(dependencies.channel.close).toHaveBeenCalledTimes(
        after(
          "topology",
          "consumer",
          "cancel-channel",
          "cancel-consumer",
          "relay",
        ),
      );
      expect(dependencies.cancelChannel.close).toHaveBeenCalledTimes(
        after("cancel-consumer", "relay"),
      );
      expect(consumePaymentQueue).toHaveBeenCalledTimes(
        after("consumer", "cancel-channel") +
          2 * after("cancel-consumer", "relay"),
      );
      expect(dependencies.subscription.stop).toHaveBeenCalledTimes(
        after("cancel-channel", "cancel-consumer", "relay"),
      );
      expect(dependencies.cancelSubscription.stop).toHaveBeenCalledTimes(
        after("relay"),
      );
      expect(startOutboxRelay).not.toHaveBeenCalled();
    },
  );

  it.each(["connection", "channel", "cancelChannel", "relayChannel"] as const)(
    "stops fail-closed after %s transport loss",
    async (transport) => {
      const dependencies = setup();
      const worker = await startPaymentCheckoutWorker(config());
      dependencies[transport].emit("error", new Error("secret"));
      dependencies[transport].emit("close");
      expect(await worker.completion).toBe("transport");
      expect(dependencies.relay.stop).toHaveBeenCalledTimes(1);
      expect(dependencies.subscription.stop).toHaveBeenCalledTimes(1);
      expect(dependencies.cancelSubscription.stop).toHaveBeenCalledTimes(1);
      expect(dependencies.database.$disconnect).toHaveBeenCalledTimes(1);
      await worker.stop();
    },
  );

  it("still releases the database if draining or closing another resource fails", async () => {
    const dependencies = setup();
    dependencies.subscription.stop.mockRejectedValue(new Error("private"));
    dependencies.channel.close.mockRejectedValue(new Error("closed"));
    const worker = await startPaymentCheckoutWorker(config());
    await expect(worker.stop()).rejects.toThrow(
      "Payment checkout worker shutdown failed",
    );
    expect(await worker.completion).toBe("cleanup-failed");
    expect(dependencies.connection.close).toHaveBeenCalledTimes(1);
    expect(dependencies.database.$disconnect).toHaveBeenCalledTimes(1);
  });

  it.each(["cancelled", "transport"] as const)(
    "fails closed on a consumer %s even while the channel is open",
    async (kind) => {
      const dependencies = setup();
      const log = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        const worker = await startPaymentCheckoutWorker(config());
        const report =
          jest.mocked(consumePaymentQueue).mock.calls[0][3]?.report;
        expect(report).toEqual(expect.any(Function));
        report!({ queue: "payment.checkout", kind });
        expect(await worker.completion).toBe("transport");
        expect(dependencies.subscription.stop).toHaveBeenCalledTimes(1);
        expect(logged(log)).toContainEqual({
          level: "error",
          service: "payment-worker",
          event: "consumer_failure",
          queue: "payment.checkout",
          kind,
        });
      } finally {
        log.mockRestore();
      }
    },
  );

  it.each(["cancelled", "transport"] as const)(
    "fails closed on an EventCancelled consumer %s",
    async (kind) => {
      const dependencies = setup();
      const log = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        const worker = await startPaymentCheckoutWorker(config());
        const report =
          jest.mocked(consumePaymentQueue).mock.calls[1][3]?.report;
        report!({ queue: "payment.event-cancelled", kind });
        expect(await worker.completion).toBe("transport");
        expect(dependencies.cancelSubscription.stop).toHaveBeenCalledTimes(1);
        expect(logged(log)).toContainEqual({
          level: "error",
          service: "payment-worker",
          event: "consumer_failure",
          queue: "payment.event-cancelled",
          kind,
        });
      } finally {
        log.mockRestore();
      }
    },
  );

  it("keeps consuming after an EventCancelled delivery is dead-lettered", async () => {
    const dependencies = setup();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const worker = await startPaymentCheckoutWorker(config());
      const report = jest.mocked(consumePaymentQueue).mock.calls[1][3]?.report;
      report!({
        queue: "payment.event-cancelled",
        kind: "rejected",
        attempts: 4,
      });
      expect(dependencies.cancelSubscription.stop).not.toHaveBeenCalled();
      await worker.stop();
      expect(await worker.completion).toBe("stopped");
    } finally {
      log.mockRestore();
    }
  });

  it("logs consumer and relay failures as JSON lines (PAY-18)", async () => {
    setup();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const worker = await startPaymentCheckoutWorker(config());
      jest.mocked(consumePaymentQueue).mock.calls[0][3]!.report!({
        queue: "payment.checkout",
        kind: "rejected",
        attempts: 4,
        message_id: "10000000-0000-4000-8000-000000000001",
        correlation_id: "corr-1",
      });
      jest.mocked(startOutboxRelay).mock.calls[0][2].report!({
        kind: "publish-failed",
        outbox_id: "7",
      } as never);
      const all = logged(log);
      // The mock settlement poller runs for real here; its lines are JSON too.
      for (const line of all.filter(
        (entry) => entry.event === "mock_settlement_failure",
      ))
        expect(line).toEqual({
          level: "error",
          service: "payment-worker",
          event: "mock_settlement_failure",
          kind: "poll-failed",
        });
      expect(
        all.filter((entry) => entry.event !== "mock_settlement_failure"),
      ).toEqual([
        {
          level: "error",
          service: "payment-worker",
          event: "consumer_failure",
          queue: "payment.checkout",
          kind: "rejected",
          attempts: 4,
          message_id: "10000000-0000-4000-8000-000000000001",
          correlation_id: "corr-1",
        },
        {
          level: "error",
          service: "payment-worker",
          event: "outbox_relay_failure",
          kind: "publish-failed",
          outbox_id: "7",
        },
      ]);
      await worker.stop();
    } finally {
      log.mockRestore();
    }
  });

  it("keeps consuming after a delivery is rejected to its DLQ", async () => {
    const dependencies = setup();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const worker = await startPaymentCheckoutWorker(config());
      const report = jest.mocked(consumePaymentQueue).mock.calls[0][3]?.report;
      report!({ queue: "payment.checkout", kind: "rejected", attempts: 4 });
      expect(dependencies.subscription.stop).not.toHaveBeenCalled();
      await worker.stop();
      expect(await worker.completion).toBe("stopped");
    } finally {
      log.mockRestore();
    }
  });

  it("logs relay failures as static JSON without stopping the worker", async () => {
    const dependencies = setup();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const worker = await startPaymentCheckoutWorker(config());
      const report = jest.mocked(startOutboxRelay).mock.calls[0][2].report;
      report({ kind: "unroutable", outbox_id: "7" });
      expect(logged(log)).toContainEqual({
        level: "error",
        service: "payment-worker",
        event: "outbox_relay_failure",
        kind: "unroutable",
        outbox_id: "7",
      });
      expect(dependencies.relay.stop).not.toHaveBeenCalled();
      await worker.stop();
      expect(await worker.completion).toBe("stopped");
    } finally {
      log.mockRestore();
    }
  });

  it("does not announce startup success when its transport closes during topology setup", async () => {
    const dependencies = setup();
    jest.mocked(declarePaymentTopology).mockImplementation(async () => {
      dependencies.channel.emit("close");
    });
    await expect(startPaymentCheckoutWorker(config())).rejects.toThrow(
      "Payment checkout worker startup failed",
    );
    expect(consumePaymentQueue).not.toHaveBeenCalled();
    expect(dependencies.database.$disconnect).toHaveBeenCalledTimes(1);
  });
});
