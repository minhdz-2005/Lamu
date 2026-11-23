import type { Request } from "express";
import { fail, headerValues } from "@lamu/runtime";
import { KEY_PATTERN } from "../application/idempotency";

/** If-Match: the version read from GET /events/{id}, as 3 or "3". */
export function ifMatchVersion(req: Request): number {
  const values = headerValues(req, "if-match");
  if (!values.length) fail(400, "VALIDATION_FAILED", "If-Match version required");
  const match = values.length === 1 && /^"?([1-9]\d{0,14})"?$/.exec(values[0].trim());
  if (!match) fail(400, "VALIDATION_FAILED", "Invalid If-Match version");
  return Number(match[1]);
}

/** Idempotency-Key, same format as Identity: [A-Za-z0-9._:-]{1,128}. */
export function idempotencyKey(req: Request): { key: string } {
  const values = headerValues(req, "idempotency-key");
  if (!values.length) fail(400, "IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key required");
  if (values.length !== 1 || !KEY_PATTERN.test(values[0]))
    fail(400, "VALIDATION_FAILED", "Invalid Idempotency-Key");
  return { key: values[0] };
}
