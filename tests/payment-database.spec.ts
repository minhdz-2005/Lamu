import { randomUUID } from "node:crypto";
import { createPaymentDatabase } from "../services/payment-service/src/infrastructure/database";
import {
  isolatedDatabase,
  payment,
  outbox,
  fixture,
  prisma,
  snapshot,
  tables,
} from "./payment-database-helpers";

describe("PAY-03 Payment persistence on isolated PostgreSQL", () => {
  const db = isolatedDatabase();
  beforeAll(async () => {
    await db.create();
    prisma(db.url, ["migrate", "deploy"]);
  }, 60000);
  afterAll(async () => {
    await db.close();
  });

  it("deploys the service-owned tables and capture ledger without data loss or drift", async () => {
    await fixture(db.pool);
    const before = await snapshot(db.pool);
    prisma(db.url, ["migrate", "deploy"]);
    prisma(db.url, [
      "migrate",
      "diff",
      "--from-config-datasource",
      "--to-schema",
      "prisma/schema.prisma",
      "--exit-code",
    ]);
    expect(await snapshot(db.pool)).toEqual(before);
    const names = (
      await db.pool
        .query(`SELECT tablename FROM pg_tables WHERE schemaname='public'
      AND tablename <> '_prisma_migrations' ORDER BY tablename`)
    ).rows.map((row) => row.tablename);
    expect(names).toEqual([...tables, "provider_captures"].sort());
    const fks = (
      await db.pool.query(`SELECT conrelid::regclass::text AS child,
      confrelid::regclass::text AS parent,confdeltype FROM pg_constraint WHERE contype='f'
      AND connamespace='public'::regnamespace`)
    ).rows;
    expect(fks).toEqual([
      { child: "refunds", parent: "payments", confdeltype: "r" },
    ]);
  });

  it.each(["0", "-0.01", "NaN"])(
    "rejects invalid payment amount %s",
    async (amount) => {
      await expect(payment(db.pool, amount)).rejects.toMatchObject({
        code: "23514",
      });
    },
  );
  it("preserves exact decimal boundaries and rejects typmod overflow", async () => {
    for (const amount of ["0.01", "9999999999.99"]) {
      const id = await payment(db.pool, amount);
      expect(
        (
          await db.pool.query("SELECT amount::text FROM payments WHERE id=$1", [
            id,
          ])
        ).rows[0].amount,
      ).toBe(amount);
    }
    await expect(payment(db.pool, "10000000000.00")).rejects.toMatchObject({
      code: "22003",
    });
  });

  it("enforces status, VND currency, equality, UUID and required durable fields", async () => {
    const id = await payment(db.pool);
    for (const [column, value] of [
      ["status", "REFUNDED"],
      ["currency", "USD"],
      ["idempotency_key", randomUUID()],
    ] as const)
      await expect(
        db.pool.query(`UPDATE payments SET ${column}=$1 WHERE id=$2`, [
          value,
          id,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    for (const column of ["expires_at", "reservation_id"])
      await expect(
        db.pool.query(`UPDATE payments SET ${column}=NULL WHERE id=$1`, [id]),
      ).rejects.toMatchObject({ code: "23502" });
    await expect(
      db.pool.query("UPDATE payments SET user_id='not-uuid' WHERE id=$1", [id]),
    ).rejects.toMatchObject({ code: "22P02" });
    const constraints = (
      await db.pool.query(
        `SELECT indexrelid::regclass::text AS conname FROM pg_index WHERE indrelid='payments'::regclass AND indisunique AND NOT indisprimary`,
      )
    ).rows;
    expect(constraints.map((row) => row.conname).sort()).toEqual([
      "payments_idempotency_key_key",
      "payments_provider_order_ref_key",
      "payments_reservation_id_key",
    ]);
    expect(
      (
        await db.pool.query(
          "SELECT attnotnull FROM pg_attribute WHERE attrelid='payments'::regclass AND attname='origin_message_id'",
        )
      ).rows[0].attnotnull,
    ).toBe(true);
  });

  it("restricts financial deletion and validates refunds without pretending CHECK protects cross-row sums", async () => {
    const id = await payment(db.pool);
    await db.pool.query(
      "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,'1.00','SUCCEEDED','ops')",
      [id],
    );
    await expect(
      db.pool.query("DELETE FROM payments WHERE id=$1", [id]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      db.pool.query(
        "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,'1.00','SUCCEEDED','ops')",
        [randomUUID()],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    for (const amount of ["0", "-1", "NaN"])
      await expect(
        db.pool.query(
          "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,$2,'SUCCEEDED','ops')",
          [id, amount],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.pool.query(
        "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,'1.00','PENDING','ops')",
        [id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("deduplicates markers/outbox IDs and persists full envelope with BIGSERIAL identity", async () => {
    const id = await payment(db.pool),
      messageId = randomUUID();
    await db.pool.query(
      "INSERT INTO processed_messages(message_id) VALUES($1)",
      [messageId],
    );
    await expect(
      db.pool.query("INSERT INTO processed_messages(message_id) VALUES($1)", [
        messageId,
      ]),
    ).rejects.toMatchObject({ code: "23505" });
    const eventId = await outbox(db.pool, id);
    const row = (
      await db.pool.query("SELECT * FROM outbox_events WHERE event_id=$1", [
        eventId,
      ])
    ).rows[0];
    expect(BigInt(row.id)).toBeGreaterThan(0n);
    expect(row.payload).toMatchObject({
      event_id: eventId,
      aggregate_id: id,
      version: 1,
      payload: { payment_id: id },
    });
    expect(row.published_at).toBeNull();
    await expect(
      db.pool.query(
        `INSERT INTO outbox_events(event_id,event_type,aggregate_id,aggregate_type,payload)
      SELECT event_id,event_type,aggregate_id,aggregate_type,payload FROM outbox_events WHERE event_id=$1`,
        [eventId],
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("executes every custom refund, tombstone and JSON storage guard", async () => {
    const id = await payment(db.pool);
    await expect(
      db.pool.query(
        "INSERT INTO refunds(payment_id,amount,status,reason,currency) VALUES($1,'1','SUCCEEDED','ops','USD')",
        [id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    for (const reason of ["", "r".repeat(301)]) {
      await expect(
        db.pool.query(
          "INSERT INTO refunds(payment_id,amount,status,reason) VALUES($1,'1','SUCCEEDED',$2)",
          [id, reason],
        ),
      ).rejects.toMatchObject({ code: reason ? "22001" : "23514" });
      await expect(
        db.pool.query(
          "INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at) VALUES($1,$2,$3,now())",
          [randomUUID(), randomUUID(), reason],
        ),
      ).rejects.toMatchObject({ code: reason ? "22001" : "23514" });
    }
    for (const json of ["[]", "null", '"scalar"'])
      await expect(
        db.pool.query(
          "INSERT INTO outbox_events(event_id,event_type,aggregate_id,aggregate_type,payload) VALUES($1,'PaymentSucceeded',$2,'payment',$3)",
          [randomUUID(), id, json],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.pool.query(
        "INSERT INTO cancelled_events(event_id,organization_id,cancelled_reason,cancelled_at) VALUES($1,$2,'ok',NULL)",
        [randomUUID(), randomUUID()],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("creates candidate indexes with the required partial predicates", async () => {
    const indexes = (
      await db.pool.query(
        "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public'",
      )
    ).rows;
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          indexname: "payments_event_status_idx",
          indexdef: expect.stringContaining("(event_id, status)"),
        }),
        expect.objectContaining({
          indexname: "payments_pending_due_idx",
          indexdef: expect.stringMatching(
            /\(settlement_due_at, id\).*WHERE.*PENDING/,
          ),
        }),
        expect.objectContaining({
          indexname: "outbox_unpublished_idx",
          indexdef: expect.stringMatching(
            /\(id\).*WHERE.*published_at IS NULL/,
          ),
        }),
        expect.objectContaining({
          indexname: "refunds_payment_status_idx",
          indexdef: expect.stringContaining("(payment_id, status)"),
        }),
      ]),
    );
  });

  it("keeps origin and the full Outbox snapshot immutable while allowing publication marks", async () => {
    const id = await payment(db.pool);
    await expect(
      db.pool.query("UPDATE payments SET origin_message_id=$1 WHERE id=$2", [
        randomUUID(),
        id,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    const eventId = await outbox(db.pool, id);
    const before = (
      await db.pool.query("SELECT * FROM outbox_events WHERE event_id=$1", [
        eventId,
      ])
    ).rows[0];
    for (const [column, value] of [
      ["id", String(BigInt(before.id) + 1000n)],
      ["event_id", randomUUID()],
      ["aggregate_id", randomUUID()],
      ["causation_id", randomUUID()],
      ["payload", "{}"],
      ["event_type", "changed"],
      ["aggregate_type", "changed"],
      ["created_at", "2000-01-01"],
      ["correlation_id", "changed"],
    ]) {
      await expect(
        db.pool.query(
          `UPDATE outbox_events SET ${column}=$1 WHERE event_id=$2`,
          [value, eventId],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    await db.pool.query(
      "UPDATE outbox_events SET published_at=now() WHERE event_id=$1",
      [eventId],
    );
    const after = (
      await db.pool.query("SELECT * FROM outbox_events WHERE event_id=$1", [
        eventId,
      ])
    ).rows[0];
    expect(after).toEqual({ ...before, published_at: expect.any(Date) });
  });

  it("updates audit timestamps for SQL and generated-client mutations and survives reconnect", async () => {
    const id = await payment(db.pool, "0.01");
    await db.pool.query(
      "UPDATE payments SET failure_reason='probe' WHERE id=$1",
      [id],
    );
    expect(
      (
        await db.pool.query(
          "SELECT updated_at > '2000-01-01'::timestamptz AS touched FROM payments WHERE id=$1",
          [id],
        )
      ).rows[0].touched,
    ).toBe(true);
    const client = createPaymentDatabase(db.url);
    try {
      const saved = await client.payment.update({
        where: { id },
        data: { failure_reason: "updated" },
      });
      expect(saved.amount.toFixed(2)).toBe("0.01");
      expect(saved.origin_message_id).toMatch(/^[0-9a-f-]{36}$/);
      await client.$disconnect();
      expect(
        (await client.payment.findUniqueOrThrow({ where: { id } }))
          .failure_reason,
      ).toBe("updated");
    } finally {
      await client.$disconnect();
    }
  });

  it("rolls back every owned table atomically on failure in a real transaction", async () => {
    const before = await snapshot(db.pool),
      client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await fixture(client);
      await expect(client.query("SELECT 1/0")).rejects.toMatchObject({
        code: "22012",
      });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect(await snapshot(db.pool)).toEqual(before);
    const orm = createPaymentDatabase(db.url);
    try {
      await expect(
        orm.$transaction(async (tx) => {
          await tx.processedMessage.create({
            data: { message_id: randomUUID() },
          });
          throw new Error("synthetic rollback");
        }),
      ).rejects.toThrow("synthetic rollback");
    } finally {
      await orm.$disconnect();
    }
    expect(await snapshot(db.pool)).toEqual(before);
  });

  it("serializes concurrent duplicate reservations at the unique index", async () => {
    const first = await db.pool.connect(),
      second = await db.pool.connect();
    try {
      await first.query("BEGIN");
      const id = await payment(first);
      const pid = (await second.query("SELECT pg_backend_pid() AS pid")).rows[0]
        .pid;
      await second.query("SET statement_timeout='5s'");
      const row = (
        await first.query("SELECT * FROM payments WHERE id=$1", [id])
      ).rows[0];
      const pending = second
        .query(
          `INSERT INTO payments(reservation_id,event_id,organization_id,user_id,amount,currency,status,idempotency_key,origin_message_id,expires_at)
        VALUES($1,$2,$3,$4,$5,'VND','PENDING',$1,$6,$7)`,
          [
            row.reservation_id,
            row.event_id,
            row.organization_id,
            row.user_id,
            row.amount,
            randomUUID(),
            row.expires_at,
          ],
        )
        .then(
          () => null,
          (error) => error,
        );
      let blocked = false;
      for (let n = 0; n < 100; n++) {
        blocked =
          (
            await db.pool.query(
              "SELECT wait_event_type='Lock' AS blocked FROM pg_stat_activity WHERE pid=$1",
              [pid],
            )
          ).rows[0]?.blocked === true;
        if (blocked) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await first.query("COMMIT");
      expect(await pending).toMatchObject({ code: "23505" });
      expect(
        (
          await db.pool.query(
            "SELECT count(*)::int AS count FROM payments WHERE reservation_id=$1",
            [row.reservation_id],
          )
        ).rows[0].count,
      ).toBe(1);
    } finally {
      await first.query("ROLLBACK");
      first.release();
      second.release();
    }
  });
});
