import { randomUUID } from "node:crypto";
import { createPaymentHandler } from "../services/payment-service/src/application/create-payment";
import { PostgresPaymentRepository } from "../services/payment-service/src/infrastructure/payment.repository";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { eventLockKey } from "../services/payment-service/src/infrastructure/event-lock";
import { decodePaymentDelivery } from "../services/payment-service/src/messaging/contracts";
import { deliveryFixture, eventFixture } from "./payment-event-fixtures";
import { isolatedDatabase, prisma } from "./payment-database-helpers";

function reservation(
  overrides: Record<string, unknown> = {},
  messageId = randomUUID(),
) {
  const base = eventFixture("ReservationCreated");
  const reservationId = randomUUID();
  const event = {
    ...base,
    event_id: messageId,
    aggregate_id: reservationId,
    payload: {
      ...base.payload,
      reservation_id: reservationId,
      event_id: randomUUID(),
      expires_at: "2026-12-20T00:00:00.123456Z",
      ...overrides,
    },
  };
  const wire = deliveryFixture();
  const value = decodePaymentDelivery("payment.checkout", {
    ...wire,
    content: Buffer.from(JSON.stringify(event)),
    properties: { ...wire.properties, messageId },
  });
  if (value.event.event_type !== "ReservationCreated")
    throw new Error("Unexpected fixture");
  return { ...value, event: value.event };
}
function replay(
  input: ReturnType<typeof reservation>,
  payload: Record<string, unknown> = {},
  messageId = randomUUID(),
) {
  const wire = deliveryFixture();
  const event = {
    ...input.event,
    event_id: messageId,
    payload: { ...input.event.payload, ...payload },
  };
  return decodePaymentDelivery("payment.checkout", {
    ...wire,
    content: Buffer.from(JSON.stringify(event)),
    properties: { ...wire.properties, messageId },
  });
}

describe("PAY-05 atomic creation/idempotency on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const handle = createPaymentHandler(new PostgresPaymentRepository(database), {
    providerMode: "mock",
    mockDelaySeconds: 5,
  });
  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
  }, 60000);
  beforeEach(async () => {
    await db.pool.query(
      "TRUNCATE refunds, payments, processed_messages, outbox_events, cancelled_events",
    );
  });
  afterAll(async () => {
    await database.$disconnect();
    await db.close();
  });
  const rows = async () =>
    (
      await db.pool.query(
        "SELECT *, expires_at::text AS precise_expiry FROM payments",
      )
    ).rows;
  const count = async (
    table: "payments" | "processed_messages" | "outbox_events",
  ) =>
    Number(
      (await db.pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count,
    );

  it("stores all context, origin and exact expiry with processing-clock due in one commit", async () => {
    const input = reservation({ expires_at: "2020-01-01T00:00:00.123456Z" });
    await handle(input);
    const [row] = await rows();
    expect(row).toMatchObject({
      reservation_id: input.event.payload.reservation_id,
      event_id: input.event.payload.event_id,
      organization_id: input.event.payload.organization_id,
      user_id: input.event.payload.user_id,
      amount: "300000.00",
      currency: "VND",
      status: "PENDING",
      origin_message_id: input.messageId,
      idempotency_key: input.event.payload.reservation_id,
      correlation_id: input.correlationId,
      precise_expiry: "2020-01-01 00:00:00.123456+00",
    });
    expect(
      (
        await db.pool.query(
          "SELECT settlement_due_at-created_at=interval '5 seconds' AS correct FROM payments",
        )
      ).rows[0].correct,
    ).toBe(true);
    expect(row.created_at.getTime()).toBeGreaterThan(
      Date.parse(input.event.occurred_at),
    );
    expect(await count("processed_messages")).toBe(1);
    expect(await count("outbox_events")).toBe(0);
  });

  it.each(["same", "different"])(
    "concurrent %s message IDs create exactly one payment",
    async (kind) => {
      const input = reservation();
      await Promise.all(
        Array.from({ length: 8 }, () =>
          handle(kind === "same" ? input : replay(input)),
        ),
      );
      expect(await count("payments")).toBe(1);
      expect(await count("processed_messages")).toBe(kind === "same" ? 1 : 8);
    },
  );

  it("handles the reservation unique conflict across different event locks without a second payment", async () => {
    const input = reservation();
    const outcomes = await Promise.allSettled([
      handle(input),
      handle(replay(input, { event_id: randomUUID() })),
    ]);
    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    expect(rejected).toMatchObject({
      reason: { code: "IMMUTABLE_RESERVATION_MISMATCH" },
    });
    expect(await count("payments")).toBe(1);
    expect(await count("processed_messages")).toBe(1);
  });

  it.each(["PENDING", "SUCCEEDED", "FAILED"])(
    "preserves existing %s state, scheduling and origin on benign duplicate",
    async (status) => {
      const input = reservation();
      await handle(input);
      if (status !== "PENDING")
        await db.pool.query(
          "UPDATE payments SET status=$1, provider_reference='original'",
          [status],
        );
      const before = await rows();
      await handle(input);
      await handle(replay(input, { total_amount: "0300000.00" }));
      expect(await rows()).toEqual(before);
      expect(await count("processed_messages")).toBe(2);
    },
  );

  it.each([
    { event_id: randomUUID() },
    { organization_id: randomUUID() },
    { user_id: randomUUID() },
    { total_amount: "300001.00" },
    { expires_at: "2026-12-20T00:00:00.123457Z" },
  ])(
    "quarantines changed immutable payload %# without marker/domain mutation",
    async (change) => {
      const input = reservation();
      await handle(input);
      const before = await rows();
      await expect(handle(replay(input, change))).rejects.toThrow(
        "IMMUTABLE_RESERVATION_MISMATCH",
      );
      expect(await rows()).toEqual(before);
      expect(await count("processed_messages")).toBe(1);
    },
  );

  it("creates no financial record for zero amount and does not schedule manual mode", async () => {
    await handle(reservation({ total_amount: "0.00" }));
    expect(await count("payments")).toBe(0);
    expect(await count("processed_messages")).toBe(1);
    const manual = createPaymentHandler(
      new PostgresPaymentRepository(database),
      { providerMode: "manual", mockDelaySeconds: 5 },
    );
    await manual(reservation());
    expect((await rows())[0]).toMatchObject({
      status: "PENDING",
      settlement_due_at: null,
    });
  });

  it("rejects mismatched tombstone organization and rolls back the marker", async () => {
    const input = reservation();
    await db.pool.query(
      "INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at) VALUES($1,$2,'cancelled',clock_timestamp())",
      [input.event.payload.event_id, randomUUID()],
    );
    await expect(handle(input)).rejects.toThrow(
      "IMMUTABLE_RESERVATION_MISMATCH",
    );
    expect(await count("processed_messages")).toBe(0);
    expect(await count("payments")).toBe(0);
  });

  it("uses the shared event lock and sees a cancellation committed after transaction start", async () => {
    const input = reservation();
    const blocker = await db.pool.connect();
    let pending: Promise<void> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        eventLockKey(input.event.payload.event_id).toString(),
      ]);
      pending = handle(input);
      for (let n = 0; n < 100; n++) {
        const wait = await db.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'",
        );
        if (wait.rowCount) break;
        if (n === 99) throw new Error("Expected advisory-lock waiter");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await blocker.query(
        "INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at) VALUES($1,$2,'cancelled',clock_timestamp())",
        [input.event.payload.event_id, input.event.payload.organization_id],
      );
      await blocker.query("COMMIT");
      await pending;
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(pending ? [pending] : []);
    }
    expect((await rows())[0]).toMatchObject({
      status: "FAILED",
      failure_reason: "EVENT_CANCELLED",
      settlement_due_at: null,
    });
    expect(await count("processed_messages")).toBe(1);
    expect(await count("outbox_events")).toBe(0);
  });

  it("ignores a cancellation fixture that rolls back under the shared event lock", async () => {
    const input = reservation();
    const blocker = await db.pool.connect();
    let pending: Promise<void> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        eventLockKey(input.event.payload.event_id).toString(),
      ]);
      pending = handle(input);
      for (let n = 0; n < 100; n++) {
        const wait = await db.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'",
        );
        if (wait.rowCount) break;
        if (n === 99) throw new Error("Expected advisory-lock waiter");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await blocker.query(
        "INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at) VALUES($1,$2,'cancelled',clock_timestamp())",
        [input.event.payload.event_id, input.event.payload.organization_id],
      );
      await blocker.query("ROLLBACK");
      await pending;
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(pending ? [pending] : []);
    }
    const [row] = await rows();
    expect(row).toMatchObject({ status: "PENDING", failure_reason: null });
    expect(row.settlement_due_at).not.toBeNull();
    expect(await count("processed_messages")).toBe(1);
    expect(
      Number(
        (await db.pool.query("SELECT count(*) FROM cancelled_events")).rows[0]
          .count,
      ),
    ).toBe(0);
  });

  it("aborts a long event-lock wait server-side so no orphan session keeps the lock", async () => {
    const input = reservation();
    const blocker = await db.pool.connect();
    let outcome: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        eventLockKey(input.event.payload.event_id).toString(),
      ]);
      outcome = handle(input).then(
        () => "resolved",
        () => "rejected",
      );
      expect(await outcome).toBe("rejected");
      await blocker.query("COMMIT");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(outcome ? [outcome] : []);
    }
    // Give a server backend abandoned by the client time to acquire the lock.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const leaked = await db.pool.query(
      "SELECT (SELECT count(*)::int FROM pg_locks WHERE locktype='advisory') AS locks, (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND state LIKE 'idle in transaction%') AS idle",
    );
    expect(leaked.rows[0]).toEqual({ locks: 0, idle: 0 });
    expect(await count("payments")).toBe(0);
    expect(await count("processed_messages")).toBe(0);
    await handle(input);
    expect(await count("payments")).toBe(1);
  }, 20000);

  it("starts the scheduling clock after waiting for the event lock, not at transaction start", async () => {
    const input = reservation();
    const blocker = await db.pool.connect();
    let pending: Promise<void> | undefined;
    let releaseTime = new Date(0);
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        eventLockKey(input.event.payload.event_id).toString(),
      ]);
      pending = handle(input);
      for (let n = 0; n < 100; n++) {
        const wait = await db.pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'",
        );
        if (wait.rowCount) break;
        if (n === 99) throw new Error("Expected advisory-lock waiter");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await blocker.query("SELECT pg_sleep(0.15)");
      releaseTime = (await blocker.query("SELECT clock_timestamp() AS at"))
        .rows[0].at;
      await blocker.query("COMMIT");
      await pending;
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(pending ? [pending] : []);
    }
    const [row] = await rows();
    expect(row.created_at.getTime()).toBeGreaterThanOrEqual(
      releaseTime.getTime(),
    );
    expect(row.settlement_due_at.getTime()).toBeGreaterThanOrEqual(
      releaseTime.getTime() + 5000,
    );
  });

  it("rolls back both marker and payment on a deferred commit failure, then accepts redelivery", async () => {
    const input = reservation();
    await db.pool.query(
      "CREATE FUNCTION pay05_fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced commit rollback'; END $$; CREATE CONSTRAINT TRIGGER pay05_fail_commit AFTER INSERT ON payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pay05_fail_commit()",
    );
    try {
      await expect(handle(input)).rejects.toThrow();
      expect(await count("payments")).toBe(0);
      expect(await count("processed_messages")).toBe(0);
    } finally {
      await db.pool.query(
        "DROP TRIGGER pay05_fail_commit ON payments; DROP FUNCTION pay05_fail_commit()",
      );
    }
    await handle(input);
    expect(await count("payments")).toBe(1);
    expect(await count("processed_messages")).toBe(1);
  });

  it("normalizes UUID case in the stable namespaced advisory key", () => {
    const id = randomUUID();
    expect(eventLockKey(id.toUpperCase())).toBe(eventLockKey(id));
    expect(eventLockKey(id)).not.toBe(eventLockKey(randomUUID()));
  });
});
