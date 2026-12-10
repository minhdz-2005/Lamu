import { EventEmitter } from "node:events";
import { connect } from "amqplib";
import { paymentConfig } from "../services/payment-service/src/config";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { PostgresPaymentRepository } from "../services/payment-service/src/infrastructure/payment.repository";
import { createPaymentHandler } from "../services/payment-service/src/application/create-payment";
import { declarePaymentTopology } from "../services/payment-service/src/messaging/topology";
import { consumePaymentQueue } from "../services/payment-service/src/messaging/consumer";
import { startPaymentCheckoutWorker } from "../services/payment-service/src/messaging/checkout-worker";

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
  const connection = Object.assign(new EventEmitter(), {
    createChannel: jest.fn(async () => channel),
    close: jest.fn(async () => {
      order.push("connection-close");
    }),
  });
  const subscription = {
    stop: jest.fn(async () => {
      order.push("drain");
    }),
  };
  const handler = jest.fn(async () => {});
  jest
    .mocked(createPaymentDatabase)
    .mockReturnValue(
      database as unknown as ReturnType<typeof createPaymentDatabase>,
    );
  jest.mocked(connect).mockResolvedValue(connection as never);
  jest.mocked(createPaymentHandler).mockReturnValue(handler);
  jest.mocked(consumePaymentQueue).mockResolvedValue(subscription);
  jest.mocked(declarePaymentTopology).mockResolvedValue(undefined);
  return { database, channel, connection, subscription, handler, order };
}

beforeEach(() => jest.resetAllMocks());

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
    expect(consumePaymentQueue).toHaveBeenCalledTimes(1);
    expect(consumePaymentQueue).toHaveBeenCalledWith(
      dependencies.channel,
      "payment.checkout",
      dependencies.handler,
      { report: expect.any(Function) },
    );
    await Promise.all([worker.stop(), worker.stop()]);
    expect(await worker.completion).toBe("stopped");
    expect(dependencies.order).toEqual([
      "db-connect",
      "drain",
      "channel-close",
      "connection-close",
      "db-close",
    ]);
    expect(dependencies.subscription.stop).toHaveBeenCalledTimes(1);
  });

  it.each(["db", "rabbit", "channel", "topology", "consumer"])(
    "cleans up partial startup at %s without exposing credentials",
    async (failure) => {
      const dependencies = setup();
      const error = new Error("postgresql://secret:credential@private/db");
      if (failure === "db")
        dependencies.database.$connect.mockRejectedValue(error);
      if (failure === "rabbit") jest.mocked(connect).mockRejectedValue(error);
      if (failure === "channel")
        dependencies.connection.createChannel.mockRejectedValue(error);
      if (failure === "topology")
        jest.mocked(declarePaymentTopology).mockRejectedValue(error);
      if (failure === "consumer")
        jest.mocked(consumePaymentQueue).mockRejectedValue(error);
      await expect(startPaymentCheckoutWorker(config())).rejects.toThrow(
        "Payment checkout worker startup failed",
      );
      expect(dependencies.database.$disconnect).toHaveBeenCalledTimes(1);
      expect(dependencies.connection.close).toHaveBeenCalledTimes(
        ["channel", "topology", "consumer"].includes(failure) ? 1 : 0,
      );
      expect(dependencies.channel.close).toHaveBeenCalledTimes(
        ["topology", "consumer"].includes(failure) ? 1 : 0,
      );
      expect(consumePaymentQueue).toHaveBeenCalledTimes(
        failure === "consumer" ? 1 : 0,
      );
    },
  );

  it.each(["connection", "channel"] as const)(
    "stops fail-closed after %s transport loss",
    async (transport) => {
      const dependencies = setup();
      const worker = await startPaymentCheckoutWorker(config());
      dependencies[transport].emit("error", new Error("secret"));
      dependencies[transport].emit("close");
      expect(await worker.completion).toBe("transport");
      expect(dependencies.subscription.stop).toHaveBeenCalledTimes(1);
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
        expect(log).toHaveBeenCalledWith(
          JSON.stringify({ queue: "payment.checkout", kind }),
        );
      } finally {
        log.mockRestore();
      }
    },
  );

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
