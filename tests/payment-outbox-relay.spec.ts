import { randomUUID } from "node:crypto";
import type {
  OutboxRepository,
  OutboxRow,
} from "../services/payment-service/src/infrastructure/outbox.repository";
import {
  startOutboxRelay,
  type OutboxPublisher,
  type PublishOutcome,
  type RelayFailure,
} from "../services/payment-service/src/messaging/outbox.worker";
import type { Publication } from "../services/payment-service/src/messaging/contracts";
import { eventFixture } from "./payment-event-fixtures";

// Ordering / mark-after-confirm rules of the PAY-10 relay. Real broker and
// database behaviour is covered by payment-outbox-broker.spec.ts.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await sleep(5);
  }
}
function row(
  id: number,
  type:
    | "PaymentSucceeded"
    | "PaymentFailed"
    | "RefundCompleted" = "PaymentSucceeded",
): OutboxRow {
  const event = { ...eventFixture(type), event_id: randomUUID() };
  return {
    id: String(id),
    eventId: event.event_id,
    envelope: event,
    correlationId: "corr-" + id,
    causationId: randomUUID(),
  };
}

class FakeRepository implements OutboxRepository {
  rows: OutboxRow[] = [];
  published: string[] = [];
  limits: number[] = [];
  failPoll = 0;
  failMark = new Set<string>();
  async unpublished(limit: number) {
    this.limits.push(limit);
    if (this.failPoll > 0) {
      this.failPoll--;
      throw new Error("db down");
    }
    return this.rows
      .filter((r) => !this.published.includes(r.id))
      .slice(0, limit);
  }
  async markPublished(id: string) {
    if (this.failMark.has(id)) {
      this.failMark.delete(id);
      throw new Error("connection lost");
    }
    if (this.published.includes(id)) return false;
    this.published.push(id);
    return true;
  }
}

class FakePublisher implements OutboxPublisher {
  sent: { publication: Publication; content: Buffer }[] = [];
  outcomes: (PublishOutcome | Error)[] = [];
  active = 0;
  maxActive = 0;
  gate?: Promise<void>;
  async publish(publication: Publication, content: Buffer) {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      await this.gate;
      this.sent.push({ publication, content });
      const outcome = this.outcomes.shift() ?? "ROUTED";
      if (outcome instanceof Error) throw outcome;
      return outcome;
    } finally {
      this.active--;
    }
  }
}

function relay(
  repository: FakeRepository,
  publisher: FakePublisher,
  reports: RelayFailure[] = [],
) {
  return startOutboxRelay(repository, publisher, {
    intervalMs: 5,
    batchSize: 10,
    report: (failure) => reports.push(failure),
  });
}

describe("PAY-10 outbox relay", () => {
  it("publishes in id order with the contract metadata and marks each row after its confirm", async () => {
    const repository = new FakeRepository();
    repository.rows = [
      row(1),
      row(2, "PaymentFailed"),
      row(3, "RefundCompleted"),
    ];
    const publisher = new FakePublisher();
    const worker = relay(repository, publisher);
    await until(() => repository.published.length === 3);
    await worker.stop();
    expect(repository.published).toEqual(["1", "2", "3"]);
    expect(publisher.sent.map((s) => s.publication.routingKey)).toEqual([
      "payment.succeeded.v1",
      "payment.failed.v1",
      "refund.completed.v1",
    ]);
    const first = publisher.sent[0];
    expect(JSON.parse(first.content.toString())).toEqual(
      repository.rows[0].envelope,
    );
    expect(first.publication).toMatchObject({
      exchange: "luma.payment",
      options: {
        messageId: repository.rows[0].eventId,
        correlationId: "corr-1",
        headers: { causation_id: repository.rows[0].causationId },
        persistent: true,
        mandatory: true,
      },
    });
    expect(publisher.sent[2].publication.options.mandatory).toBe(false);
  });

  it("does not mark an unroutable event and stops the pass to keep order; retries with the same event_id", async () => {
    const repository = new FakeRepository();
    repository.rows = [row(1), row(2)];
    const publisher = new FakePublisher();
    publisher.outcomes = ["UNROUTABLE"];
    const reports: RelayFailure[] = [];
    const worker = relay(repository, publisher, reports);
    await until(() => repository.published.length === 2);
    await worker.stop();
    const ids = publisher.sent.map((s) => s.publication.options.messageId);
    expect(ids).toEqual([
      repository.rows[0].eventId,
      repository.rows[0].eventId,
      repository.rows[1].eventId,
    ]);
    expect(reports[0]).toEqual({ kind: "unroutable", outbox_id: "1" });
  });

  it("does not mark when the broker rejects or the confirm is lost, then republishes", async () => {
    const repository = new FakeRepository();
    repository.rows = [row(1)];
    const publisher = new FakePublisher();
    publisher.outcomes = [new Error("nack: amqp://user:secret@host")];
    const reports: RelayFailure[] = [];
    const worker = relay(repository, publisher, reports);
    await until(() => repository.published.length === 1);
    await worker.stop();
    expect(publisher.sent).toHaveLength(2);
    expect(reports[0]).toEqual({ kind: "publish-failed", outbox_id: "1" });
    expect(JSON.stringify(reports)).not.toContain("secret");
  });

  it("republishes the same event when marking fails after the confirm (at-least-once)", async () => {
    const repository = new FakeRepository();
    repository.rows = [row(1), row(2)];
    repository.failMark.add("1");
    const publisher = new FakePublisher();
    const reports: RelayFailure[] = [];
    const worker = relay(repository, publisher, reports);
    await until(() => repository.published.length === 2);
    await worker.stop();
    const ids = publisher.sent.map((s) => s.publication.options.messageId);
    expect(ids.slice(0, 2)).toEqual([
      repository.rows[0].eventId,
      repository.rows[0].eventId,
    ]);
    expect(reports[0]).toEqual({ kind: "mark-failed", outbox_id: "1" });
  });

  it("reports and skips an envelope that violates the contract without blocking the rest", async () => {
    const repository = new FakeRepository();
    const broken = { ...row(1), envelope: { event_type: "PaymentSucceeded" } };
    repository.rows = [broken, row(2)];
    const publisher = new FakePublisher();
    const reports: RelayFailure[] = [];
    const worker = relay(repository, publisher, reports);
    await until(() => repository.published.includes("2"));
    await worker.stop();
    expect(repository.published).not.toContain("1");
    expect(
      publisher.sent.every(
        (s) => s.publication.options.messageId !== broken.eventId,
      ),
    ).toBe(true);
    expect(reports).toContainEqual({ kind: "invalid-event", outbox_id: "1" });
  });

  it("reports a failed poll and recovers", async () => {
    const repository = new FakeRepository();
    repository.failPoll = 1;
    repository.rows = [row(1)];
    const reports: RelayFailure[] = [];
    const worker = relay(repository, new FakePublisher(), reports);
    await until(() => repository.published.length === 1);
    await worker.stop();
    expect(reports[0]).toEqual({ kind: "poll-failed" });
  });

  it("never publishes concurrently, and stop() waits for the in-flight confirm", async () => {
    const repository = new FakeRepository();
    repository.rows = [row(1), row(2)];
    const publisher = new FakePublisher();
    let open!: () => void;
    publisher.gate = new Promise((resolve) => {
      open = resolve;
    });
    const worker = relay(repository, publisher);
    await until(() => publisher.active === 1);
    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await sleep(30);
    expect(stopped).toBe(false);
    open();
    await stopping;
    expect(publisher.maxActive).toBe(1);
    expect(repository.published).toEqual(["1"]);
    const polls = repository.limits.length;
    await sleep(30);
    expect(repository.limits).toHaveLength(polls);
  });

  it.each([
    [{ intervalMs: 0, batchSize: 1 }],
    [{ intervalMs: 10, batchSize: 0 }],
    [{ intervalMs: 10, batchSize: 1001 }],
  ])("rejects invalid options %j", (options) => {
    expect(() =>
      startOutboxRelay(new FakeRepository(), new FakePublisher(), {
        ...options,
        report: () => undefined,
      }),
    ).toThrow("Invalid outbox relay options");
  });
});
