import {
  OutboxWorker,
  retryDelay,
} from "../services/event-service/src/messaging/outbox.worker";
import { DeliveryError } from "../services/event-service/src/messaging/confirm.publisher";
import type {
  Claim,
  OutboxRepository,
} from "../services/event-service/src/messaging/outbox.repository";

const envelope = {
  event_id: "10000000-0000-4000-8000-0000000000e1",
  event_type: "EventPublished",
  version: 1,
  occurred_at: "2026-11-23T00:00:00.000000Z",
  aggregate_type: "event",
  aggregate_id: "50000000-0000-4000-8000-000000000001",
  producer: "event-service",
  payload: {
    event_id: "50000000-0000-4000-8000-000000000001",
    organization_id: "30000000-0000-4000-8000-000000000001",
    slug: "hoi-thao",
    title: "Hội thảo",
    status: "PUBLISHED",
    starts_at: "2026-12-20T02:00:00.000Z",
    ends_at: "2026-12-20T10:00:00.000Z",
  },
};
const claim = (overrides: Partial<Claim> = {}): Claim => ({
  event_id: envelope.event_id,
  claim_token: "20000000-0000-4000-8000-000000000001",
  attempt_count: 1,
  correlation_id: null,
  envelope,
  ...overrides,
});

function setup(claims: Claim[], publish: () => Promise<void> = async () => {}) {
  const finish = jest.fn(async () => true);
  const repository = {
    claim: jest.fn(async () => claims),
    finish,
  } as unknown as OutboxRepository;
  const publisher = {
    ready: true,
    ensure: async () => {},
    publish: jest.fn(publish),
    close: async () => {},
  };
  return { worker: new OutboxWorker(repository, publisher), finish, publisher };
}

describe("Event outbox worker", () => {
  it("confirmed publish -> SENT", async () => {
    const { worker, finish } = setup([claim()]);
    await worker.runOnce();
    expect(finish).toHaveBeenCalledWith(expect.anything(), "SENT", null, 0);
  });

  it("broker failure -> PENDING with backoff, keeps the error code", async () => {
    const { worker, finish } = setup([claim()], async () => {
      throw new DeliveryError("RETURNED");
    });
    await worker.runOnce();
    expect(finish).toHaveBeenCalledWith(
      expect.anything(),
      "PENDING",
      "RETURNED",
      expect.any(Number),
    );
  });

  it("failure on the last allowed attempt -> PARKED", async () => {
    const { worker, finish } = setup(
      [claim({ attempt_count: 20 })],
      async () => {
        throw new Error("down");
      },
    );
    await worker.runOnce();
    expect(finish).toHaveBeenCalledWith(
      expect.anything(),
      "PARKED",
      "PUBLISH_FAILED",
      0,
    );
  });

  it("an envelope that breaks the schema is PARKED and never published", async () => {
    const broken = claim({
      envelope: { ...envelope, payload: { ...envelope.payload, extra: 1 } },
    });
    const { worker, finish, publisher } = setup([broken]);
    await worker.runOnce();
    expect(publisher.publish).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(
      expect.anything(),
      "PARKED",
      "INVALID_SCHEMA",
    );
  });

  it("aggregate_id must equal payload.event_id", async () => {
    const mismatched = claim({
      envelope: {
        ...envelope,
        aggregate_id: "50000000-0000-4000-8000-000000000002",
      },
    });
    const { worker, finish } = setup([mismatched]);
    await worker.runOnce();
    expect(finish).toHaveBeenCalledWith(
      expect.anything(),
      "PARKED",
      "INVALID_SCHEMA",
    );
  });

  it("retry delay grows exponentially, capped at five minutes, with jitter", () => {
    expect(retryDelay(1, () => 1)).toBe(1000);
    expect(retryDelay(3, () => 1)).toBe(4000);
    expect(retryDelay(30, () => 1)).toBe(300000);
    expect(retryDelay(3, () => 0)).toBe(2000);
  });
});
