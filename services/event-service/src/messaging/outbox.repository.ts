import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

// Claim/finish protocol shared with Identity's M3 worker: rows are claimed
// with FOR UPDATE SKIP LOCKED under a lease, so several workers never publish
// the same row at once and a crashed worker's rows return after the lease.

export interface StoredEnvelope {
  event_id: string;
  event_type: string;
  version: number;
  occurred_at: string;
  aggregate_type: string;
  aggregate_id: string;
  producer: string;
  payload: Record<string, unknown>;
}
export interface Claim {
  event_id: string;
  claim_token: string;
  attempt_count: number;
  correlation_id: string | null;
  envelope: StoredEnvelope;
}
export type Outcome = "SENT" | "PENDING" | "PARKED";
export const MAX_ATTEMPTS = 20;

export class OutboxRepository {
  constructor(readonly pool: Pool) {}

  async claim(limit = 10, leaseMs = 60000): Promise<Claim[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10 || leaseMs < 1 || leaseMs > 60000)
      throw new Error("Invalid claim bounds");
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='3s'");
      const { rows } = await c.query(
        `SELECT event_id,attempt_count FROM outbox_events
        WHERE (status='PENDING' AND next_attempt_at<=clock_timestamp())
           OR (status='PROCESSING' AND lease_until<=clock_timestamp())
        ORDER BY next_attempt_at,occurred_at,event_id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [limit],
      );
      const claims: Claim[] = [];
      for (const row of rows) {
        if (row.attempt_count >= MAX_ATTEMPTS) {
          await c.query(
            "UPDATE outbox_events SET status='PARKED',claim_token=NULL,lease_until=NULL,parked_at=clock_timestamp(),last_error_code='ATTEMPTS_EXHAUSTED' WHERE event_id=$1",
            [row.event_id],
          );
          continue;
        }
        const { rows: claimed } = await c.query(
          `UPDATE outbox_events SET status='PROCESSING',claim_token=$2,
          lease_until=clock_timestamp()+$3*interval '1 millisecond',last_attempt_at=clock_timestamp(),attempt_count=attempt_count+1
          WHERE event_id=$1 RETURNING event_id,claim_token,attempt_count,correlation_id,
          jsonb_build_object('event_id',event_id,'event_type',event_type,'version',version,
          'occurred_at',to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'aggregate_type',aggregate_type,'aggregate_id',aggregate_id,'producer',producer,'payload',payload) AS envelope`,
          [row.event_id, randomUUID(), leaseMs],
        );
        claims.push(claimed[0]);
      }
      await c.query("COMMIT");
      return claims;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  /** Returns false when the lease was lost (another worker owns the row). */
  async finish(claim: Claim, outcome: Outcome, code: string | null, delayMs = 0): Promise<boolean> {
    if (code !== null && !/^[A-Z_]{1,64}$/.test(code)) throw new Error("Invalid error code");
    if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 300000)
      throw new Error("Invalid retry delay");
    const { rowCount } = await this.pool.query(
      `UPDATE outbox_events SET status=$3,claim_token=NULL,lease_until=NULL,
      next_attempt_at=clock_timestamp()+$5*interval '1 millisecond',last_error_code=$4,
      sent_at=CASE WHEN $3='SENT' THEN clock_timestamp() ELSE sent_at END,
      parked_at=CASE WHEN $3='PARKED' THEN clock_timestamp() ELSE NULL END
      WHERE event_id=$1 AND status='PROCESSING' AND claim_token=$2 AND lease_until>clock_timestamp()`,
      [claim.event_id, claim.claim_token, outcome, code, delayMs],
    );
    return rowCount === 1;
  }
}
