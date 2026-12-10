import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiException } from "../src/lib/errors";
import { retryDeadline, secondsLeft } from "../src/features/organizer/retryAfter";

test("organizer writes stay disabled for Retry-After after a 429, and after a 409 that carries a header", () => {
  const now = 1_000_000;
  const limited = new ApiException("RATE_LIMITED", "", 429, "req", 30);
  assert.equal(retryDeadline(limited, now), now + 30_000);
  // Missing or zero Retry-After still waits one second instead of looping.
  assert.equal(retryDeadline(new ApiException("RATE_LIMITED", "", 429, "req", 0), now), now + 1_000);
  // 409 EVENT_NOT_READY asks for a short wait; a plain conflict must not lock the form.
  assert.equal(retryDeadline(new ApiException("EVENT_NOT_READY", "", 409, "req", 2), now), now + 2_000);
  for (const other of [
    new ApiException("CONFLICT", "", 409, "req"),
    new ApiException("UPSTREAM_TIMEOUT", "", 504, "req", 30),
    new Error("network"),
    null,
  ])
    assert.equal(retryDeadline(other, now), 0);
  assert.equal(secondsLeft(now + 29_100, now), 30);
  assert.equal(secondsLeft(now, now), 0);
  assert.equal(secondsLeft(now - 5_000, now), 0);
});
