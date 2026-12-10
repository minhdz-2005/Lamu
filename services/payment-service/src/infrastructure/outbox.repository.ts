import type { PaymentDatabase } from "./database";

// PAY-10 relay storage (DEC-14). Each call is its own short statement: the
// relay never holds a transaction or row lock while it waits for the broker.
export interface OutboxRow {
  readonly id: string;
  readonly eventId: string;
  readonly envelope: unknown;
  readonly correlationId?: string;
  readonly causationId?: string;
}

export interface OutboxRepository {
  unpublished(limit: number): Promise<readonly OutboxRow[]>;
  // false when the row was already published (or does not exist).
  markPublished(id: string): Promise<boolean>;
}

const OUTBOX_ID = /^[1-9]\d{0,18}$/;

export class PostgresOutboxRepository implements OutboxRepository {
  constructor(private readonly database: PaymentDatabase) {}

  async unpublished(limit: number): Promise<readonly OutboxRow[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw new Error("Invalid outbox batch size");
    const rows = await this.database.$queryRaw<
      {
        id: string;
        event_id: string;
        payload: unknown;
        correlation_id: string | null;
        causation_id: string | null;
      }[]
    >`
      SELECT id::text, event_id::text, payload, correlation_id, causation_id::text
      FROM outbox_events WHERE published_at IS NULL ORDER BY id LIMIT ${limit}`;
    return rows.map((row) =>
      Object.freeze({
        id: row.id,
        eventId: row.event_id,
        envelope: row.payload,
        ...(row.correlation_id === null
          ? {}
          : { correlationId: row.correlation_id }),
        ...(row.causation_id === null ? {} : { causationId: row.causation_id }),
      }),
    );
  }

  async markPublished(id: string): Promise<boolean> {
    if (!OUTBOX_ID.test(id)) throw new Error("Invalid outbox id");
    const updated = await this.database.$executeRaw`
      UPDATE outbox_events SET published_at=clock_timestamp()
      WHERE id=${id}::bigint AND published_at IS NULL`;
    return updated === 1;
  }
}
