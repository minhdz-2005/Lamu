import { Pool, type PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

// Shared resolver for the npm CLI: the test runner may start without
// npm_execpath and hosted runners keep npm outside dirname(process.execPath).
const { runNpm } = require("../scripts/npm-cli.cjs") as {
  runNpm: (
    args: string[],
    options?: { env?: NodeJS.ProcessEnv; timeout?: number },
  ) => { status: number | null; stdout: string; stderr: string };
};

export const coreMigration = "202612010001_payment_core";
export const tables = [
  "payments",
  "refunds",
  "processed_messages",
  "outbox_events",
  "cancelled_events",
] as const;

async function waitForDisconnect(admin: Pool, name: string) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const connections = await admin.query(
      "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1",
      [name],
    );
    if (connections.rows[0].count === 0) return;
    if (Date.now() >= deadline)
      throw new Error("Owned Payment test database connections did not drain");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export function isolatedDatabase() {
  const source = new URL(process.env.DATABASE_URL ?? "http://invalid");
  if (
    !["127.0.0.1", "localhost"].includes(source.hostname) ||
    !["/identity_test", "/payment_test"].includes(source.pathname)
  )
    throw new Error(
      "Payment database tests require the disposable test DB runner",
    );
  const name = "payment03_" + randomUUID().replaceAll("-", "");
  const admin = new Pool({ connectionString: source.href });
  const target = new URL(source.href);
  target.pathname = "/" + name;
  const pool = new Pool({
    connectionString: target.href,
    connectionTimeoutMillis: 2000,
  });
  let created = false;
  return {
    url: target.href,
    pool,
    async create() {
      await admin.query(`CREATE DATABASE "${name}"`);
      created = true;
    },
    async close() {
      await pool.end();
      try {
        if (created) {
          await waitForDisconnect(admin, name);
          await admin.query(`DROP DATABASE "${name}"`);
        }
      } finally {
        await admin.end();
      }
    },
  };
}

export function prisma(url: string, args: string[]) {
  const result = runNpm(
    ["exec", "-w", "@lamu/payment", "--", "prisma", ...args],
    {
      env: { ...process.env, DATABASE_URL: url },
      timeout: 60000,
    },
  );
  if (result.status !== 0) {
    const diagnostics = (result.stdout + result.stderr)
      .replaceAll(url, "[test database]")
      .replaceAll(new URL(url).password, "[redacted]");
    throw new Error(
      `Payment Prisma ${args[0]} ${args[1] ?? ""} failed: ${diagnostics}`,
    );
  }
  return result.stdout;
}

export function migration(name: string) {
  return readFileSync(
    `services/payment-service/prisma/migrations/${name}/migration.sql`,
    "utf8",
  );
}

type Queryable = Pick<Pool | PoolClient, "query">;
export async function payment(db: Queryable, amount = "100.00") {
  const id = randomUUID(),
    reservation = randomUUID();
  await db.query(
    `INSERT INTO payments(id,reservation_id,event_id,organization_id,user_id,amount,currency,
      status,idempotency_key,origin_message_id,expires_at,settlement_due_at,correlation_id,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,'VND','PENDING',$2,$7,now()+interval '120 seconds',
       now()+interval '5 seconds',$8,'2000-01-01T00:00:00Z')`,
    [
      id,
      reservation,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      amount,
      randomUUID(),
      "correlation-" + "x".repeat(300),
    ],
  );
  return id;
}

export async function outbox(db: Queryable, aggregateId: string) {
  const eventId = randomUUID();
  const original = (
    await db.query(
      "SELECT reservation_id,event_id,amount::text,currency FROM payments WHERE id=$1",
      [aggregateId],
    )
  ).rows[0];
  const envelope = {
    event_id: eventId,
    event_type: "PaymentSucceeded",
    version: 1,
    occurred_at: "2026-12-01T00:00:00.000Z",
    aggregate_type: "payment",
    aggregate_id: aggregateId,
    producer: "payment",
    payload: { payment_id: aggregateId, ...original },
  };
  await db.query(
    `INSERT INTO outbox_events(event_id,event_type,aggregate_id,aggregate_type,payload,
      correlation_id,causation_id) VALUES($1,'PaymentSucceeded',$2,'payment',$3,$4,$5)`,
    [
      eventId,
      aggregateId,
      JSON.stringify(envelope),
      "x".repeat(300),
      randomUUID(),
    ],
  );
  return eventId;
}

export async function fixture(db: Queryable) {
  const id = await payment(db, "9999999999.99");
  await db.query(
    `INSERT INTO refunds(payment_id,amount,status,reason,actor_user_id)
    VALUES($1,'0.01','SUCCEEDED',$2,$3)`,
    [id, "r".repeat(300), randomUUID()],
  );
  await db.query("INSERT INTO processed_messages(message_id) VALUES($1)", [
    randomUUID(),
  ]);
  await outbox(db, id);
  await db.query(
    `INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at)
    VALUES($1,$2,$3,$4)`,
    [randomUUID(), randomUUID(), "c".repeat(300), "2026-12-01T00:00:00Z"],
  );
  return id;
}

export async function snapshot(db: Queryable) {
  return Promise.all(
    tables.map(async (table) => ({
      table,
      rows: (await db.query(`SELECT * FROM ${table} ORDER BY 1`)).rows,
    })),
  );
}

// PAY-23 migration (202612110001_payment_sepay) is additive: every existing
// payment gains exactly these defaults and nothing else changes.
export const sepayPaymentDefaults = Object.freeze({
  provider: "mock",
  provider_order_ref: null,
  provider_order_id: null,
  provider_payment_method: null,
  provider_paid_at: null,
  checkout_started_at: null,
  provider_checked_at: null,
  provider_closed_at: null,
});
export function afterSepayMigration(
  before: Awaited<ReturnType<typeof snapshot>>,
) {
  return before.map((entry) =>
    entry.table === "payments"
      ? {
          ...entry,
          rows: entry.rows.map((row) => ({ ...row, ...sepayPaymentDefaults })),
        }
      : entry,
  );
}
