import { createHash } from "node:crypto";
import { fail } from "@lamu/runtime";
import type { Database, Transaction } from "../infrastructure/database";

// Idempotency-Key for non-idempotent POSTs (create, publish, cancel): a retry
// with the same key and the same request returns the first result instead of
// running the use case again (lecture §3.2.2: POST is not idempotent).
//
// The key row is inserted as the FIRST statement of the use case transaction
// and filled with the result before commit, so key and effect commit or roll
// back together. A concurrent duplicate blocks on the primary key until the
// first commits, then fails and replays the stored result. Failed requests
// store nothing, so the client may retry them with the same key.

export const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const KEY_TTL_MS = 24 * 60 * 60 * 1000;

export interface IdempotentRequest {
  userId: string;
  key: string;
  /** Method and concrete path, e.g. "POST /events/{id}/publish". */
  operation: string;
  body: unknown;
}

class KeyTaken extends Error {}

/** SHA-256 of the operation and an order-insensitive JSON body. */
export function fingerprint(operation: string, body: unknown): string {
  return createHash("sha256")
    .update(operation + "\n" + stableJson(body))
    .digest("hex");
}

export async function runIdempotent<T extends object>(
  db: Database,
  request: IdempotentRequest,
  work: (tx: Transaction) => Promise<T>,
  now = new Date(),
): Promise<T> {
  const hash = fingerprint(request.operation, request.body);
  const id = { user_id: request.userId, key: request.key };

  const replay = async (): Promise<T | undefined> => {
    const row = await db.idempotencyKey.findUnique({ where: { user_id_key: id } });
    if (!row || row.expires_at <= now || row.response_body === null) return undefined;
    if (row.operation !== request.operation || row.request_hash !== hash)
      fail(409, "CONFLICT", "Idempotency-Key was used for a different request");
    return row.response_body as T;
  };

  const previous = await replay();
  if (previous !== undefined) return previous;

  try {
    return await db.$transaction(async (tx) => {
      await tx.idempotencyKey.deleteMany({ where: { ...id, expires_at: { lte: now } } });
      try {
        await tx.idempotencyKey.create({
          data: {
            ...id,
            operation: request.operation,
            request_hash: hash,
            expires_at: new Date(now.getTime() + KEY_TTL_MS),
          },
        });
      } catch (error) {
        if ((error as { code?: string }).code === "P2002") throw new KeyTaken();
        throw error;
      }
      const result = await work(tx);
      await tx.idempotencyKey.update({
        where: { user_id_key: id },
        data: { response_body: result as object },
      });
      return result;
    });
  } catch (error) {
    if (!(error instanceof KeyTaken)) throw error;
    const stored = await replay();
    if (stored !== undefined) return stored;
    fail(409, "IDEMPOTENCY_IN_PROGRESS", "A request with this Idempotency-Key is in progress");
  }
}

function stableJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .sort()
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .map((k) => JSON.stringify(k) + ":" + stableJson((value as Record<string, unknown>)[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(value ?? null);
}
