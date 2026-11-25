import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";

// The X-Request-Id of the HTTP request being served, so adapters deeper in
// the call (Identity authorizer, outbox writer) can propagate it without every
// use case passing it along. Set by setupHttp() from @lamu/runtime.
const storage = new AsyncLocalStorage<{ requestId: string }>();

export function requestContext(_req: Request, res: Response, next: NextFunction) {
  const id = res.getHeader("X-Request-Id");
  storage.run({ requestId: typeof id === "string" ? id : "" }, next);
}

/** Current request id, or undefined outside an HTTP request (worker, tests). */
export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId || undefined;
}
