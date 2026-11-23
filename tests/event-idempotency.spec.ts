import { HttpException } from "@nestjs/common";
import { fingerprint, runIdempotent } from "../services/event-service/src/application/idempotency";
import type { Database } from "../services/event-service/src/infrastructure/database";

const request = { userId: "u1", key: "k1", operation: "POST /events", body: { a: 1, b: 2 } };

function fakeDb(
  existing: Record<string, unknown> | null,
  insert: () => Promise<unknown> = async () => ({}),
) {
  const store = { row: existing };
  const tx = {
    idempotencyKey: {
      deleteMany: jest.fn(async () => ({ count: 0 })),
      create: jest.fn(insert),
      update: jest.fn(async () => ({})),
    },
  };
  const db = {
    idempotencyKey: { findUnique: jest.fn(async () => store.row) },
    $transaction: jest.fn(async (work: (t: typeof tx) => unknown) => work(tx)),
  };
  return { db: db as unknown as Database, tx, store };
}

const stored = (body: unknown, overrides: Record<string, unknown> = {}) => ({
  operation: request.operation,
  request_hash: fingerprint(request.operation, request.body),
  response_body: body,
  expires_at: new Date(Date.now() + 60000),
  ...overrides,
});

describe("Idempotency-Key", () => {
  it("fingerprint ignores key order but not values, dates included", () => {
    expect(fingerprint("op", { a: 1, b: 2 })).toBe(fingerprint("op", { b: 2, a: 1 }));
    expect(fingerprint("op", { a: 1 })).not.toBe(fingerprint("op", { a: 2 }));
    expect(fingerprint("op", { t: new Date(0) })).not.toBe(fingerprint("op", { t: new Date(1) }));
    expect(fingerprint("op1", {})).not.toBe(fingerprint("op2", {}));
  });

  it("first call runs the work once and stores its result in the same transaction", async () => {
    const { db, tx } = fakeDb(null);
    const work = jest.fn(async () => ({ event_id: "e1", version: 1 }));
    await expect(runIdempotent(db, request, work)).resolves.toEqual({ event_id: "e1", version: 1 });
    expect(work).toHaveBeenCalledTimes(1);
    expect(tx.idempotencyKey.create).toHaveBeenCalledTimes(1);
    expect(tx.idempotencyKey.update).toHaveBeenCalledTimes(1);
  });

  it("a retry with the same request replays without running the work", async () => {
    const { db } = fakeDb(stored({ event_id: "e1" }));
    const work = jest.fn();
    await expect(runIdempotent(db, request, work)).resolves.toEqual({ event_id: "e1" });
    expect(work).not.toHaveBeenCalled();
  });

  it("the same key with a different request is a 409 CONFLICT", async () => {
    const { db } = fakeDb(stored({ event_id: "e1" }, { request_hash: "0".repeat(64) }));
    await expect(runIdempotent(db, request, jest.fn())).rejects.toMatchObject({ status: 409 });
  });

  it("an expired key runs the work again", async () => {
    const { db } = fakeDb(stored({ event_id: "old" }, { expires_at: new Date(0) }));
    const work = jest.fn(async () => ({ event_id: "new" }));
    await expect(runIdempotent(db, request, work)).resolves.toEqual({ event_id: "new" });
  });

  it("a concurrent duplicate (unique violation on the key) replays the winner", async () => {
    const env = fakeDb(null, async () => {
      env.store.row = stored({ event_id: "winner" });
      throw Object.assign(new Error("dup"), { code: "P2002" });
    });
    const work = jest.fn();
    await expect(runIdempotent(env.db, request, work)).resolves.toEqual({ event_id: "winner" });
    expect(work).not.toHaveBeenCalled();
  });

  it("a failed use case stores nothing and propagates its error", async () => {
    const { db, tx } = fakeDb(null);
    const boom = new HttpException({ code: "SLUG_TAKEN" }, 409);
    await expect(runIdempotent(db, request, async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(tx.idempotencyKey.update).not.toHaveBeenCalled();
  });
});
