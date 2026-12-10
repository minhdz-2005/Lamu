import type {
  DueCandidate,
  SettleResult,
  SettlementRepository,
} from "../services/payment-service/src/application/settle-payment";
import type { Settlement } from "../services/payment-service/src/domain/payment";
import { startMockSettlementPoller } from "../services/payment-service/src/messaging/mock-settlement.worker";

// Timing/no-overlap behaviour of the PAY-07 poller. The transaction protocol
// itself is covered on real PostgreSQL by payment-settlement-db.spec.ts.
const candidate = (n: number): DueCandidate => ({
  paymentId: `00000000-0000-4000-8000-00000000000${n}`,
  eventId: "30000000-0000-4000-8000-000000000001",
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await sleep(5);
  }
}

class FakeRepository
  implements Pick<SettlementRepository, "dueCandidates" | "settle">
{
  due: DueCandidate[][] = [];
  limits: number[] = [];
  settled: { candidate: DueCandidate; settlement: Settlement }[] = [];
  active = 0;
  maxActive = 0;
  failSettle = new Set<string>();
  failPoll = 0;
  gate?: Promise<void>;

  async dueCandidates(limit: number) {
    this.limits.push(limit);
    if (this.failPoll > 0) {
      this.failPoll--;
      throw new Error("db down: postgres://secret@host");
    }
    return this.due.shift() ?? [];
  }
  async settle(
    candidate: DueCandidate,
    settlement: Settlement,
  ): Promise<SettleResult> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      await this.gate;
      if (this.failSettle.has(candidate.paymentId))
        throw new Error("statement timeout");
      this.settled.push({ candidate, settlement });
      return "SUCCEEDED";
    } finally {
      this.active--;
    }
  }
}

describe("PAY-07 mock settlement poller", () => {
  it("settles every due candidate with SUCCEEDED, by default outcome (AC: SUCCESS)", async () => {
    const repository = new FakeRepository();
    repository.due = [[candidate(1), candidate(2)]];
    const poller = startMockSettlementPoller(repository, {
      intervalMs: 10,
      batchSize: 7,
      report: () => undefined,
    });
    await until(() => repository.settled.length === 2);
    await poller.stop();
    expect(repository.settled).toEqual([
      { candidate: candidate(1), settlement: { outcome: "SUCCEEDED" } },
      { candidate: candidate(2), settlement: { outcome: "SUCCEEDED" } },
    ]);
    expect(repository.limits.every((limit) => limit === 7)).toBe(true);
  });

  it("keeps polling: a candidate due later is picked up on a later pass", async () => {
    const repository = new FakeRepository();
    repository.due = [[], [], [candidate(3)]];
    const poller = startMockSettlementPoller(repository, {
      intervalMs: 10,
      batchSize: 5,
      report: () => undefined,
    });
    await until(() => repository.settled.length === 1);
    await poller.stop();
    expect(repository.limits.length).toBeGreaterThanOrEqual(3);
  });

  it("never overlaps passes or settles in parallel", async () => {
    const repository = new FakeRepository();
    let open!: () => void;
    repository.gate = new Promise((resolve) => {
      open = resolve;
    });
    repository.due = [[candidate(1), candidate(2)], [candidate(3)]];
    const poller = startMockSettlementPoller(repository, {
      intervalMs: 1,
      batchSize: 5,
      report: () => undefined,
    });
    await sleep(50);
    expect(repository.limits).toHaveLength(1);
    open();
    await until(() => repository.settled.length === 3);
    await poller.stop();
    expect(repository.maxActive).toBe(1);
  });

  it("reports a failed settlement without details and continues with the rest", async () => {
    const repository = new FakeRepository();
    repository.failSettle.add(candidate(1).paymentId);
    repository.due = [[candidate(1), candidate(2)]];
    const reports: unknown[] = [];
    const poller = startMockSettlementPoller(repository, {
      intervalMs: 10,
      batchSize: 5,
      report: (failure) => reports.push(failure),
    });
    await until(() => repository.settled.length === 1);
    await poller.stop();
    expect(repository.settled[0].candidate).toEqual(candidate(2));
    expect(reports).toEqual([
      { kind: "settlement-failed", payment_id: candidate(1).paymentId },
    ]);
  });

  it("reports a failed poll without details and recovers on the next pass", async () => {
    const repository = new FakeRepository();
    repository.failPoll = 1;
    repository.due = [[candidate(1)]];
    const reports: unknown[] = [];
    const poller = startMockSettlementPoller(repository, {
      intervalMs: 10,
      batchSize: 5,
      report: (failure) => reports.push(failure),
    });
    await until(() => repository.settled.length === 1);
    await poller.stop();
    expect(reports).toEqual([{ kind: "poll-failed" }]);
    expect(JSON.stringify(reports)).not.toContain("secret");
  });

  it("stop() waits for the in-flight settlement and starts no new pass", async () => {
    const repository = new FakeRepository();
    let open!: () => void;
    repository.gate = new Promise((resolve) => {
      open = resolve;
    });
    repository.due = [[candidate(1)], [candidate(2)]];
    const poller = startMockSettlementPoller(repository, {
      intervalMs: 1,
      batchSize: 5,
      report: () => undefined,
    });
    await until(() => repository.active === 1);
    let stopped = false;
    const stopping = poller.stop().then(() => {
      stopped = true;
    });
    await sleep(30);
    expect(stopped).toBe(false);
    open();
    await stopping;
    const polls = repository.limits.length;
    await sleep(30);
    expect(repository.limits).toHaveLength(polls);
    expect(repository.settled.map((s) => s.candidate)).toEqual([candidate(1)]);
    await poller.stop();
  });

  it.each([
    [{ intervalMs: 0, batchSize: 1 }],
    [{ intervalMs: 1.5, batchSize: 1 }],
    [{ intervalMs: 10, batchSize: 0 }],
    [{ intervalMs: 10, batchSize: 1001 }],
  ])("rejects invalid options %j", (options) => {
    expect(() =>
      startMockSettlementPoller(new FakeRepository(), {
        ...options,
        report: () => undefined,
      }),
    ).toThrow("Invalid mock settlement poller options");
  });
});
