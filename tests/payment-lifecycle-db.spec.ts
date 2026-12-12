import { randomUUID } from "node:crypto";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import { finalizePayment } from "../services/payment-service/src/infrastructure/payment-lifecycle";
import type { Settlement } from "../services/payment-service/src/domain/payment";
import {
  coreMigration,
  isolatedDatabase,
  migration,
  payment,
  prisma,
  snapshot,
  afterSepayMigration,
} from "./payment-database-helpers";

describe("PAY-06 single terminal outcome on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  const database = createPaymentDatabase(db.url);
  const finalize = (id: string, settlement: Settlement) =>
    database.$transaction((tx) => finalizePayment(tx, id, settlement), {
      isolationLevel: "ReadCommitted",
    });
  const row = async (id: string) =>
    (
      await db.pool.query(
        "SELECT status, failure_reason FROM payments WHERE id=$1",
        [id],
      )
    ).rows[0];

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

  it("applies the first settlement and reports later ones as already final", async () => {
    const id = await payment(db.pool);
    expect(await finalize(id, { outcome: "SUCCEEDED" })).toBe("APPLIED");
    expect(
      await finalize(id, { outcome: "FAILED", reason: "SIMULATED_FAILURE" }),
    ).toBe("ALREADY_FINAL");
    expect(await finalize(id, { outcome: "SUCCEEDED" })).toBe("ALREADY_FINAL");
    expect(await row(id)).toEqual({
      status: "SUCCEEDED",
      failure_reason: null,
    });
  });

  it("stores the failure reason with FAILED", async () => {
    const id = await payment(db.pool);
    expect(
      await finalize(id, { outcome: "FAILED", reason: "SIMULATED_FAILURE" }),
    ).toBe("APPLIED");
    expect(await row(id)).toEqual({
      status: "FAILED",
      failure_reason: "SIMULATED_FAILURE",
    });
  });

  it.each([randomUUID(), "not-a-uuid"])(
    "reports a missing payment %s without mutating anything",
    async (id) => {
      const other = await payment(db.pool);
      const before = await snapshot(db.pool);
      expect(await finalize(id, { outcome: "SUCCEEDED" })).toBe("NOT_FOUND");
      expect(await snapshot(db.pool)).toEqual(before);
      expect((await row(other)).status).toBe("PENDING");
    },
  );

  it("rejects a malformed settlement before touching the row", async () => {
    const id = await payment(db.pool);
    await expect(
      finalize(id, { outcome: "FAILED", reason: "" } as Settlement),
    ).rejects.toMatchObject({ code: "INVALID_SETTLEMENT" });
    expect((await row(id)).status).toBe("PENDING");
  });

  it("lets exactly one of two concurrent contenders win (TC-PAY-08)", async () => {
    for (let round = 0; round < 10; round++) {
      const id = await payment(db.pool);
      const blocker = await db.pool.connect();
      try {
        // Hold the row so both contenders queue on it and race at release.
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM payments WHERE id=$1 FOR UPDATE", [
          id,
        ]);
        const success = finalize(id, { outcome: "SUCCEEDED" });
        const failure = finalize(id, {
          outcome: "FAILED",
          reason: "SIMULATED_FAILURE",
        });
        await waitForLockWaiters(2);
        await blocker.query("COMMIT");
        const results = await Promise.all([success, failure]);
        expect(results.filter((r) => r === "APPLIED")).toHaveLength(1);
        expect(results.filter((r) => r === "ALREADY_FINAL")).toHaveLength(1);
        const final = await row(id);
        expect(final.status).toBe(
          results[0] === "APPLIED" ? "SUCCEEDED" : "FAILED",
        );
      } finally {
        await blocker.query("ROLLBACK").catch(() => undefined);
        blocker.release();
      }
    }
  }, 60000);

  async function waitForLockWaiters(count: number) {
    const deadline = Date.now() + 10000;
    for (;;) {
      const waiting = (
        await db.pool.query(
          "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
        )
      ).rows[0].count;
      if (waiting >= count) return;
      if (Date.now() > deadline)
        throw new Error("Contenders never queued on the payment row");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it.each([
    ["SUCCEEDED", "status='FAILED'"],
    ["SUCCEEDED", "status='PENDING'"],
    ["FAILED", "status='SUCCEEDED', failure_reason=NULL"],
    ["FAILED", "failure_reason='OVERWRITTEN'"],
  ])(
    "database refuses to rewrite a %s payment with %s",
    async (status, assignment) => {
      const id = await payment(db.pool);
      await db.pool.query(
        "UPDATE payments SET status=$1, failure_reason=$2 WHERE id=$3",
        [status, status === "FAILED" ? "SIMULATED_FAILURE" : null, id],
      );
      const before = await row(id);
      await expect(
        db.pool.query(`UPDATE payments SET ${assignment} WHERE id=$1`, [id]),
      ).rejects.toMatchObject({ code: "23514" });
      expect(await row(id)).toEqual(before);
    },
  );

  it("still allows non-lifecycle columns on a final payment", async () => {
    const id = await payment(db.pool);
    await finalize(id, { outcome: "SUCCEEDED" });
    await db.pool.query(
      "UPDATE payments SET provider_reference='mock-1' WHERE id=$1",
      [id],
    );
    expect(
      (
        await db.pool.query(
          "SELECT provider_reference FROM payments WHERE id=$1",
          [id],
        )
      ).rows[0].provider_reference,
    ).toBe("mock-1");
  });
});

describe("PAY-06 final-status guard migrates populated databases", () => {
  const db = isolatedDatabase();
  beforeAll(async () => {
    await db.create();
    await db.pool.query(migration(coreMigration));
    await db.pool.query(migration("202612010002_payment_constraints"));
  });
  afterAll(async () => {
    await db.close();
  });

  it("keeps existing terminal rows unchanged and guards them after deploy", async () => {
    const succeeded = await payment(db.pool);
    const failed = await payment(db.pool);
    await db.pool.query("UPDATE payments SET status='SUCCEEDED' WHERE id=$1", [
      succeeded,
    ]);
    await db.pool.query(
      "UPDATE payments SET status='FAILED', failure_reason='EVENT_CANCELLED' WHERE id=$1",
      [failed],
    );
    await payment(db.pool);
    const before = await snapshot(db.pool);
    prisma(db.url, ["migrate", "resolve", "--applied", coreMigration]);
    prisma(db.url, [
      "migrate",
      "resolve",
      "--applied",
      "202612010002_payment_constraints",
    ]);
    prisma(db.url, ["migrate", "deploy"]);
    expect(await snapshot(db.pool)).toEqual(afterSepayMigration(before));
    await expect(
      db.pool.query("UPDATE payments SET status='FAILED' WHERE id=$1", [
        succeeded,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    prisma(db.url, [
      "migrate",
      "diff",
      "--from-config-datasource",
      "--to-schema",
      "prisma/schema.prisma",
      "--exit-code",
    ]);
  }, 60000);
});
