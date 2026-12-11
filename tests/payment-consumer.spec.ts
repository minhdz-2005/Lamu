import { EventEmitter } from "node:events";
import type { Channel, ConsumeMessage } from "amqplib";
import { consumePaymentQueue } from "../services/payment-service/src/messaging/consumer";
import type { PaymentDelivery } from "../services/payment-service/src/messaging/contracts";
import { deliveryFixture } from "./payment-event-fixtures";

class TestChannel extends EventEmitter {
  receive: ((message: ConsumeMessage | null) => void) | undefined;
  prefetch = jest.fn(async () => {});
  consume = jest.fn(async (_queue, receive, _options) => {
    this.receive = receive;
    return { consumerTag: "payment-test" };
  });
  ack = jest.fn();
  nack = jest.fn();
  cancel = jest.fn(async () => ({ consumerTag: "payment-test" }));
}
const channel = (test: TestChannel) => test as unknown as Channel;
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until(done: () => boolean) {
  for (let n = 0; n < 100; n++) {
    if (done()) return;
    await tick();
  }
  throw new Error("Consumer outcome did not complete");
}

describe("PAY-04 manual-ACK consumer foundation without domain handlers", () => {
  it("uses one channel credit and ACKs only after the injected handler resolves", async () => {
    const test = new TestChannel(),
      report = jest.fn();
    let release!: () => void;
    const handle = jest.fn(
      (_delivery: PaymentDelivery) =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.checkout",
      handle,
      { report },
    );
    const message = deliveryFixture();
    test.receive!(message);
    await tick();
    expect(test.prefetch).toHaveBeenCalledWith(1, false);
    expect(test.consume).toHaveBeenCalledWith(
      "payment.checkout",
      expect.any(Function),
      { noAck: false },
    );
    expect(handle.mock.calls[0][0]).toMatchObject({
      messageId: message.properties.messageId,
    });
    expect(test.ack).not.toHaveBeenCalled();
    release();
    await until(() => test.ack.mock.calls.length === 1);
    expect(test.ack).toHaveBeenCalledWith(message);
    expect(test.nack).not.toHaveBeenCalled();
    await Promise.all([subscription.stop(), subscription.stop()]);
    expect(test.cancel).toHaveBeenCalledTimes(1);
  });

  it("still drains an in-flight handler when cancelling the consumer fails", async () => {
    const test = new TestChannel();
    let release!: () => void;
    let settled = false;
    const handle = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    test.cancel.mockImplementation(() => {
      throw new Error("channel already closing");
    });
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.checkout",
      handle,
      { report: jest.fn() },
    );
    test.receive!(deliveryFixture());
    await until(() => handle.mock.calls.length === 1);
    const stopping = subscription.stop().finally(() => {
      settled = true;
    });
    stopping.catch(() => {});
    for (let n = 0; n < 10; n++) await tick();
    expect(settled).toBe(false);
    release();
    await expect(stopping).rejects.toThrow("channel already closing");
    expect(test.ack).toHaveBeenCalledTimes(1);
  });

  it("keeps malformed messages out of the handler through all four attempts, then dead-letters", async () => {
    const test = new TestChannel(),
      handle = jest.fn(),
      sleep = jest.fn(async (_milliseconds: number) => {}),
      report = jest.fn();
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.checkout",
      handle,
      { sleep, report },
    );
    const message = {
      ...deliveryFixture(),
      content: Buffer.from("private malformed payload"),
    };
    test.receive!(message);
    await until(() => test.nack.mock.calls.length === 1);
    expect(handle).not.toHaveBeenCalled();
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([
      1000, 5000, 25000,
    ]);
    expect(test.nack).toHaveBeenCalledWith(message, false, false);
    expect(test.ack).not.toHaveBeenCalled();
    // PAY-18: a dead letter is traceable by its message and correlation IDs.
    expect(report).toHaveBeenCalledWith({
      queue: "payment.checkout",
      kind: "rejected",
      attempts: 4,
      message_id: message.properties.messageId,
      correlation_id: message.properties.correlationId,
    });
    expect(JSON.stringify(report.mock.calls)).not.toContain("private");
    await subscription.stop();
  });

  it.each([
    ["missing", undefined],
    ["non-string", 42],
    ["empty", ""],
    ["control characters", "evil\nforged log line"],
    ["over 255 characters", "x".repeat(256)],
  ])(
    "leaves a %s message or correlation ID out of the DLQ report",
    async (_name, value) => {
      const test = new TestChannel(),
        report = jest.fn();
      const subscription = await consumePaymentQueue(
        channel(test),
        "payment.checkout",
        jest.fn(),
        { sleep: async () => {}, report },
      );
      const fixture = deliveryFixture();
      test.receive!({
        ...fixture,
        content: Buffer.from("malformed"),
        properties: {
          ...fixture.properties,
          messageId: value,
          correlationId: value,
        },
      } as typeof fixture);
      await until(() => report.mock.calls.length === 1);
      expect(report).toHaveBeenCalledWith({
        queue: "payment.checkout",
        kind: "rejected",
        attempts: 4,
      });
      await subscription.stop();
    },
  );

  it("retries a failed handler without ACK and preserves the immutable input", async () => {
    const test = new TestChannel(),
      seen: unknown[] = [],
      sleep = jest.fn(async (_milliseconds: number) => {}),
      report = jest.fn();
    const handle = jest.fn(async (delivery) => {
      seen.push(delivery);
      throw new Error("secret upstream credentials");
    });
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.event-cancelled",
      handle,
      { sleep, report },
    );
    test.receive!(deliveryFixture("EventCancelled"));
    await until(() => test.nack.mock.calls.length === 1);
    expect(handle).toHaveBeenCalledTimes(4);
    expect(seen).toEqual(Array(4).fill(seen[0]));
    expect(test.ack).not.toHaveBeenCalled();
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([
      1000, 5000, 25000,
    ]);
    expect(JSON.stringify(report.mock.calls)).not.toContain("secret");
    await subscription.stop();
  });

  it("can succeed on a later attempt and never retries a successful ACK", async () => {
    const test = new TestChannel(),
      sleep = jest.fn(async () => {}),
      report = jest.fn();
    const handle = jest
      .fn()
      .mockRejectedValueOnce(new Error("retry"))
      .mockResolvedValue(undefined);
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.checkout",
      handle,
      { sleep, report },
    );
    test.receive!(deliveryFixture());
    await until(() => test.ack.mock.calls.length === 1);
    expect(handle).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(test.nack).not.toHaveBeenCalled();
    await subscription.stop();
  });

  it("does not re-run a completed handler when sending ACK fails", async () => {
    const test = new TestChannel(),
      handle = jest.fn(async () => {}),
      sleep = jest.fn(async () => {}),
      report = jest.fn();
    test.ack.mockImplementation(() => {
      throw new Error("closed secret channel");
    });
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.checkout",
      handle,
      { sleep, report },
    );
    test.receive!(deliveryFixture());
    await until(() => report.mock.calls.length === 1);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(test.nack).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith({
      queue: "payment.checkout",
      kind: "transport",
    });
    await subscription.stop();
  });

  it("leaves unfinished delivery unacknowledged after channel loss", async () => {
    const test = new TestChannel(),
      report = jest.fn();
    let release!: () => void;
    const handle = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.checkout",
      handle,
      { report },
    );
    test.receive!(deliveryFixture());
    await tick();
    test.emit("close");
    release();
    await subscription.stop();
    expect(test.ack).not.toHaveBeenCalled();
    expect(test.nack).not.toHaveBeenCalled();
    expect(test.cancel).not.toHaveBeenCalled();
  });

  it("handles broker cancellation and channel errors without leaking internal error values", async () => {
    const test = new TestChannel(),
      handle = jest.fn(),
      report = jest.fn();
    const subscription = await consumePaymentQueue(
      channel(test),
      "payment.checkout",
      handle,
      { report },
    );
    test.receive!(null);
    test.emit("error", new Error("secret"));
    expect(handle).not.toHaveBeenCalled();
    expect(report.mock.calls).toEqual([
      [{ queue: "payment.checkout", kind: "cancelled" }],
      [{ queue: "payment.checkout", kind: "transport" }],
    ]);
    await subscription.stop();
  });

  it("reports a failed NACK and a failed retry delay without ACKing", async () => {
    for (const fail of ["nack", "sleep"]) {
      const test = new TestChannel(),
        report = jest.fn(),
        handle = jest.fn(async () => {
          throw new Error("handler");
        });
      if (fail === "nack")
        test.nack.mockImplementation(() => {
          throw new Error("lost");
        });
      const sleep = jest.fn(async () => {
        if (fail === "sleep") throw new Error("timer");
      });
      const subscription = await consumePaymentQueue(
        channel(test),
        "payment.checkout",
        handle,
        { sleep, report },
      );
      test.receive!(deliveryFixture());
      await until(() =>
        report.mock.calls.some((call) => call[0].kind === "transport"),
      );
      expect(test.ack).not.toHaveBeenCalled();
      await subscription.stop();
    }
  });
});
