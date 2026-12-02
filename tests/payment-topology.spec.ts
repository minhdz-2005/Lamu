import { declarePaymentTopology } from "../services/payment-service/src/messaging/topology";

describe("Payment-owned RabbitMQ topology", () => {
  it("declares exactly the durable catalog exchanges, queues and dead-letter bindings", async () => {
    const channel = {
      assertExchange: jest.fn().mockResolvedValue({}),
      assertQueue: jest.fn().mockResolvedValue({}),
      bindQueue: jest.fn().mockResolvedValue({}),
    };
    await declarePaymentTopology(channel);
    expect(channel.assertExchange.mock.calls).toEqual([
      ["luma.registration", "topic", { durable: true, autoDelete: false }],
      ["luma.event", "topic", { durable: true, autoDelete: false }],
      ["luma.payment", "topic", { durable: true, autoDelete: false }],
      ["luma.dead", "direct", { durable: true, autoDelete: false }],
    ]);
    const durable = { durable: true, exclusive: false, autoDelete: false };
    expect(channel.assertQueue.mock.calls).toEqual([
      [
        "payment.checkout",
        {
          ...durable,
          arguments: {
            "x-dead-letter-exchange": "luma.dead",
            "x-dead-letter-routing-key": "payment.checkout",
          },
        },
      ],
      ["payment.checkout.dlq", durable],
      [
        "payment.event-cancelled",
        {
          ...durable,
          arguments: {
            "x-dead-letter-exchange": "luma.dead",
            "x-dead-letter-routing-key": "payment.event-cancelled",
          },
        },
      ],
      ["payment.event-cancelled.dlq", durable],
    ]);
    expect(channel.bindQueue.mock.calls).toEqual([
      ["payment.checkout", "luma.registration", "reservation.created.v1"],
      ["payment.checkout.dlq", "luma.dead", "payment.checkout"],
      ["payment.event-cancelled", "luma.event", "event.cancelled.v1"],
      ["payment.event-cancelled.dlq", "luma.dead", "payment.event-cancelled"],
    ]);
  });

  it("propagates broker declaration failures instead of reporting readiness", async () => {
    const failure = new Error("declaration rejected");
    const channel = {
      assertExchange: jest.fn().mockRejectedValue(failure),
      assertQueue: jest.fn().mockResolvedValue({}),
      bindQueue: jest.fn().mockResolvedValue({}),
    };
    await expect(declarePaymentTopology(channel)).rejects.toBe(failure);
    expect(channel.assertQueue).not.toHaveBeenCalled();
  });
});
