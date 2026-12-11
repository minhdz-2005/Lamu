import { EventEmitter } from "node:events";
import type { GetMessage } from "amqplib";
import {
  DlqReplayError,
  parseReplayArgs,
  replayDeadLetters,
  type ReplayChannel,
} from "../services/payment-service/src/messaging/dlq-replay";
import { deliveryFixture } from "./payment-event-fixtures";

type Confirm = "ack" | "nack" | "return" | "later";

function deadLetter(
  type = "ReservationCreated",
  queue = "payment.checkout",
  overrides: Partial<GetMessage["properties"]> = {},
): GetMessage {
  const message = deliveryFixture(type);
  return {
    content: message.content,
    fields: {
      deliveryTag: 7,
      redelivered: false,
      exchange: "luma.dead",
      routingKey: queue,
      messageCount: 0,
    },
    properties: {
      ...message.properties,
      headers: {
        causation_id: "10000000-0000-4000-8000-0000000000c1",
        "x-death": [{ queue, reason: "rejected", count: 1 }],
        "x-first-death-queue": queue,
        "x-first-death-reason": "rejected",
        "x-first-death-exchange": "luma.registration",
        "x-last-death-queue": queue,
        "x-last-death-reason": "rejected",
        "x-last-death-exchange": "luma.registration",
      },
      ...overrides,
    },
  } as GetMessage;
}

class FakeChannel extends EventEmitter {
  readonly order: string[] = [];
  confirm: Confirm = "ack";
  pending: (() => void) | undefined;
  constructor(readonly dlq: GetMessage[]) {
    super();
  }
  get = jest.fn(async (_queue: string, _options?: unknown) => {
    this.order.push("get");
    return this.dlq.shift() ?? false;
  });
  ack = jest.fn((_message: GetMessage) => {
    this.order.push("ack");
  });
  publish = jest.fn(
    (
      _exchange: string,
      _routingKey: string,
      _content: Buffer,
      options: { messageId?: string },
      callback: (error: unknown) => void,
    ) => {
      this.order.push("publish");
      const settle = () => {
        this.order.push("confirm");
        if (this.confirm === "return")
          this.emit("return", { properties: { messageId: options.messageId } });
        callback(this.confirm === "nack" ? new Error("nack") : null);
      };
      if (this.confirm === "later") this.pending = settle;
      else settle();
      return true;
    },
  );
  asChannel() {
    return this as unknown as ReplayChannel;
  }
}

const options = { confirmTimeoutMs: 1000 };

describe("PAY-17 DLQ replay", () => {
  it("republishes a dead letter to its catalog route with the same message ID, then ACKs it (TC-PAY-22)", async () => {
    const message = deadLetter();
    const channel = new FakeChannel([message]);
    const report = await replayDeadLetters(
      channel.asChannel(),
      "payment.checkout",
      5,
      options,
    );
    expect(report).toEqual({
      queue: "payment.checkout",
      replayed: 1,
      stopped: "EMPTY",
      message_ids: [message.properties.messageId],
    });
    expect(channel.get).toHaveBeenCalledWith("payment.checkout.dlq", {
      noAck: false,
    });
    expect(channel.publish).toHaveBeenCalledTimes(1);
    const [exchange, routingKey, content, published] =
      channel.publish.mock.calls[0];
    expect([exchange, routingKey]).toEqual([
      "luma.registration",
      "reservation.created.v1",
    ]);
    expect(content).toBe(message.content);
    expect(published).toEqual({
      persistent: true,
      contentType: "application/json",
      messageId: message.properties.messageId,
      type: "ReservationCreated",
      timestamp: message.properties.timestamp,
      correlationId: message.properties.correlationId,
      // Broker death bookkeeping is dropped; causation is kept (DEC-17).
      headers: { causation_id: "10000000-0000-4000-8000-0000000000c1" },
      mandatory: true,
    });
    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(channel.order).toEqual(["get", "publish", "confirm", "ack", "get"]);
  });

  it("does not ACK the dead letter before the publisher confirm arrives", async () => {
    const channel = new FakeChannel([deadLetter()]);
    channel.confirm = "later";
    const running = replayDeadLetters(
      channel.asChannel(),
      "payment.checkout",
      1,
      options,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(channel.publish).toHaveBeenCalledTimes(1);
    expect(channel.ack).not.toHaveBeenCalled();
    channel.confirm = "ack";
    channel.pending!();
    expect((await running).replayed).toBe(1);
    expect(channel.ack).toHaveBeenCalledTimes(1);
  });

  it("stops after the requested count and leaves the rest in the DLQ", async () => {
    const channel = new FakeChannel([deadLetter(), deadLetter(), deadLetter()]);
    const report = await replayDeadLetters(
      channel.asChannel(),
      "payment.checkout",
      2,
      options,
    );
    expect(report).toMatchObject({ replayed: 2, stopped: "DONE" });
    expect(channel.get).toHaveBeenCalledTimes(2);
    expect(channel.dlq).toHaveLength(1);
  });

  it("routes an EventCancelled dead letter back through luma.event", async () => {
    const message = deadLetter("EventCancelled", "payment.event-cancelled");
    const channel = new FakeChannel([message]);
    await replayDeadLetters(
      channel.asChannel(),
      "payment.event-cancelled",
      1,
      options,
    );
    expect(channel.get).toHaveBeenCalledWith("payment.event-cancelled.dlq", {
      noAck: false,
    });
    expect(channel.publish.mock.calls[0].slice(0, 2)).toEqual([
      "luma.event",
      "event.cancelled.v1",
    ]);
  });

  it.each([
    ["an event of another queue", deadLetter("EventCancelled")],
    [
      "an unknown type",
      deadLetter("ReservationCreated", "payment.checkout", { type: "Nope" }),
    ],
    [
      "no type",
      deadLetter("ReservationCreated", "payment.checkout", { type: undefined }),
    ],
    [
      "no message ID",
      deadLetter("ReservationCreated", "payment.checkout", {
        messageId: undefined,
      }),
    ],
    [
      "an empty message ID",
      deadLetter("ReservationCreated", "payment.checkout", { messageId: "" }),
    ],
  ])("leaves %s in the DLQ without publishing", async (_name, message) => {
    const channel = new FakeChannel([message, deadLetter()]);
    const report = await replayDeadLetters(
      channel.asChannel(),
      "payment.checkout",
      5,
      options,
    );
    expect(report).toEqual({
      queue: "payment.checkout",
      replayed: 0,
      stopped: "UNREPLAYABLE",
      message_ids: [],
    });
    expect(channel.publish).not.toHaveBeenCalled();
    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.get).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["UNROUTABLE", "return"],
    ["NOT_CONFIRMED", "nack"],
  ] as const)(
    "stops as %s and keeps that message in the DLQ",
    async (stopped, confirm) => {
      const first = deadLetter();
      const channel = new FakeChannel([first, deadLetter(), deadLetter()]);
      let calls = 0;
      const publish = channel.publish.getMockImplementation()!;
      channel.publish.mockImplementation((...args) => {
        channel.confirm = ++calls === 2 ? confirm : "ack";
        return publish(...args);
      });
      const report = await replayDeadLetters(
        channel.asChannel(),
        "payment.checkout",
        5,
        options,
      );
      expect(report).toEqual({
        queue: "payment.checkout",
        replayed: 1,
        stopped,
        message_ids: [first.properties.messageId],
      });
      expect(channel.ack).toHaveBeenCalledTimes(1);
      expect(channel.dlq).toHaveLength(1);
    },
  );

  it("treats a confirm that never arrives as NOT_CONFIRMED", async () => {
    const channel = new FakeChannel([deadLetter()]);
    channel.confirm = "later";
    const report = await replayDeadLetters(
      channel.asChannel(),
      "payment.checkout",
      1,
      { confirmTimeoutMs: 20 },
    );
    expect(report.stopped).toBe("NOT_CONFIRMED");
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it.each([
    ["payment.checkout.dlq", 1, "UNKNOWN_QUEUE"],
    ["registration.saga", 1, "UNKNOWN_QUEUE"],
    ["payment.checkout", 0, "INVALID_COUNT"],
    ["payment.checkout", 101, "INVALID_COUNT"],
    ["payment.checkout", 1.5, "INVALID_COUNT"],
  ])(
    "rejects queue %s with count %s as %s before touching the broker",
    async (queue, count, code) => {
      const channel = new FakeChannel([deadLetter()]);
      await expect(
        replayDeadLetters(channel.asChannel(), queue, count, options),
      ).rejects.toEqual(new DlqReplayError(code as "UNKNOWN_QUEUE"));
      expect(channel.get).not.toHaveBeenCalled();
    },
  );
});

describe("PAY-17 DLQ replay arguments", () => {
  it("defaults to one message", () => {
    expect(parseReplayArgs(["--queue", "payment.checkout"])).toEqual({
      queue: "payment.checkout",
      count: 1,
    });
  });

  it("reads an explicit count in either order", () => {
    expect(
      parseReplayArgs(["--count", "3", "--queue", "payment.event-cancelled"]),
    ).toEqual({ queue: "payment.event-cancelled", count: 3 });
  });

  it.each([
    [[], "USAGE"],
    [["--queue"], "USAGE"],
    [["--count", "2"], "USAGE"],
    [["--queue", "payment.checkout", "--all"], "USAGE"],
    [["--queue", "payment.checkout", "extra"], "USAGE"],
    [["--queue", "a", "--queue", "b"], "USAGE"],
    [["--queue", "payment.checkout", "--count", "abc"], "INVALID_COUNT"],
    [["--queue", "payment.checkout", "--count", "1e2"], "INVALID_COUNT"],
    [["--queue", "payment.checkout", "--count", "0"], "INVALID_COUNT"],
  ])("rejects %j as %s", (argv, code) => {
    expect(() => parseReplayArgs(argv as string[])).toThrow(
      new DlqReplayError(code as "USAGE"),
    );
  });
});
