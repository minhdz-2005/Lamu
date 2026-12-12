import {
  isolatedDatabase,
  coreMigration,
  migration,
  fixture,
  snapshot,
  afterSepayMigration,
  prisma,
  payment,
} from "./payment-database-helpers";

describe("PAY-03 additive hardening of the populated initial Payment schema", () => {
  const db = isolatedDatabase();
  beforeAll(async () => {
    await db.create();
    await db.pool.query(migration(coreMigration));
  });
  afterAll(async () => {
    await db.close();
  });
  it("preserves financial rows, due/origin IDs, full envelopes and tombstones through deploy", async () => {
    await fixture(db.pool);
    const before = await snapshot(db.pool);
    // This baseline is exactly our first migration, not a fictional legacy release.
    prisma(db.url, ["migrate", "resolve", "--applied", coreMigration]);
    prisma(db.url, ["migrate", "deploy"]);
    expect(await snapshot(db.pool)).toEqual(afterSepayMigration(before));
    prisma(db.url, [
      "migrate",
      "diff",
      "--from-config-datasource",
      "--to-schema",
      "prisma/schema.prisma",
      "--exit-code",
    ]);
    await expect(payment(db.pool, "0")).rejects.toMatchObject({
      code: "23514",
    });
  }, 60000);
});

describe("PAY-03 rejects invalid existing data without a partial hardening migration", () => {
  const db = isolatedDatabase();
  beforeAll(async () => {
    await db.create();
    await db.pool.query(migration(coreMigration));
  });
  afterAll(async () => {
    await db.close();
  });
  it("rolls back CHECK installation and preserves the invalid fixture for explicit repair", async () => {
    const id = await payment(db.pool);
    await db.pool.query(
      "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,'0','SUCCEEDED','invalid legacy fixture')",
      [id],
    );
    const before = await snapshot(db.pool);
    prisma(db.url, ["migrate", "resolve", "--applied", coreMigration]);
    // Payments hardening succeeds before invalid refunds fail the next ALTER.
    // Exercise the real engine, not a single implicit-transaction SQL batch.
    // Prisma 7 may surface 25P02 while recording a CHECK failure in our explicit TX.
    expect(() => prisma(db.url, ["migrate", "deploy"])).toThrow(
      /refunds_amount_check|current transaction is aborted/,
    );
    expect(
      (
        await db.pool.query(
          "SELECT finished_at FROM _prisma_migrations WHERE migration_name=$1",
          ["202612010002_payment_constraints"],
        )
      ).rows,
    ).toEqual([{ finished_at: null }]);
    expect(await snapshot(db.pool)).toEqual(before);
    expect(
      (
        await db.pool.query(
          "SELECT amount::text FROM refunds WHERE payment_id=$1",
          [id],
        )
      ).rows[0].amount,
    ).toBe("0.00");
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int AS count FROM pg_constraint WHERE conname='payments_amount_check'",
        )
      ).rows[0].count,
    ).toBe(0);
  }, 60000);
});
