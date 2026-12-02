import type { Request } from "express";
import { fail, headerValues } from "@lamu/runtime";

/** If-Match: the version read from GET /events/{id}, as 3 or "3". */
export function ifMatchVersion(req: Request): number {
  const values = headerValues(req, "if-match");
  if (!values.length) fail(400, "VALIDATION_FAILED", "If-Match version required");
  const match = values.length === 1 && /^"?([1-9]\d{0,14})"?$/.exec(values[0].trim());
  if (!match) fail(400, "VALIDATION_FAILED", "Invalid If-Match version");
  return Number(match[1]);
}
