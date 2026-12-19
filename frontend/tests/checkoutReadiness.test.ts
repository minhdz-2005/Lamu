import assert from "node:assert/strict";
import test from "node:test";
import { ApiException } from "../src/lib/errors";
import { prepareCheckout } from "../src/lib/checkoutReadiness";

const missing = () => new ApiException("NOT_FOUND", "private", 404, "test");
function fixture() {
  let clock = 0;
  const waits: number[] = [];
  const progress: { attempt: number; retryInMs: number | null }[] = [];
  return {
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
    waits,
    progress,
    wait: async (ms: number) => {
      waits.push(ms);
      clock += ms;
    },
    report: (p: { attempt: number; retryInMs: number | null }) => {
      progress.push(p);
    },
    current: () => true,
  };
}
test("retries only missing checkout then returns ready using the same action", async () => {
  const f = fixture();
  let calls = 0;
  const result = await prepareCheckout(
    {
      ...f,
      work: async (signal) => {
        assert.equal(signal.aborted, false);
        calls++;
        if (calls < 4) throw missing();
        return "signed-checkout";
      },
    },
    new AbortController().signal,
  );
  assert.deepEqual(result, { kind: "READY", value: "signed-checkout" });
  assert.deepEqual(f.waits, [500, 1000, 2000]);
  assert.deepEqual(
    f.progress.filter((p) => p.retryInMs !== null).map((p) => p.retryInMs),
    [500, 1000, 2000],
  );
  assert.equal(calls, 4);
});
test("exhausts six attempts without creating another hold or retrying indefinitely", async () => {
  const f = fixture();
  let calls = 0;
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        work: async () => {
          calls++;
          throw missing();
        },
      },
      new AbortController().signal,
    ),
    { kind: "NOT_READY" },
  );
  assert.equal(calls, 6);
  assert.deepEqual(f.waits, [500, 1000, 2000, 3000, 4000]);
});
for (const status of [400, 401, 403, 409, 429, 500, 502, 504])
  test(`does not automatically retry HTTP ${status}`, async () => {
    const f = fixture(),
      error = new ApiException("ERROR", "private", status, "test");
    let calls = 0;
    const result = await prepareCheckout(
      {
        ...f,
        work: async () => {
          calls++;
          throw error;
        },
      },
      new AbortController().signal,
    );
    assert.deepEqual(result, { kind: "ERROR", error });
    assert.equal(calls, 1);
    assert.deepEqual(f.waits, []);
  });
test("network errors and request timeouts do not trigger blind resubmission", async () => {
  for (const error of [
    new Error("network"),
    new ApiException("UPSTREAM_TIMEOUT", "", 408, "test"),
  ]) {
    const f = fixture();
    let calls = 0;
    assert.deepEqual(
      await prepareCheckout(
        {
          ...f,
          work: async () => {
            calls++;
            throw error;
          },
        },
        new AbortController().signal,
      ),
      { kind: "ERROR", error },
    );
    assert.equal(calls, 1);
  }
});
test("checks elapsed request time before waiting or accepting a signed form", async () => {
  const f = fixture();
  let calls = 0;
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        work: async () => {
          calls++;
          f.advance(12001);
          throw missing();
        },
      },
      new AbortController().signal,
    ),
    { kind: "TIMEOUT" },
  );
  assert.equal(calls, 1);
  assert.deepEqual(f.waits, []);
  const g = fixture();
  assert.deepEqual(
    await prepareCheckout(
      {
        ...g,
        work: async () => {
          g.advance(12001);
          return "too-late";
        },
      },
      new AbortController().signal,
    ),
    { kind: "TIMEOUT" },
  );
});
test("stops on logout/navigation/terminal hold before another attempt", async () => {
  const f = fixture();
  let active = true,
    calls = 0;
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        current: () => active,
        wait: async () => {
          active = false;
        },
        work: async () => {
          calls++;
          throw missing();
        },
      },
      new AbortController().signal,
    ),
    { kind: "STALE" },
  );
  assert.equal(calls, 1);
});
test("pre-aborted work never sends a checkout request", async () => {
  const f = fixture(),
    c = new AbortController();
  c.abort();
  assert.deepEqual(
    await prepareCheckout(
      { ...f, work: async () => assert.fail("request sent") },
      c.signal,
    ),
    { kind: "STALE" },
  );
  assert.deepEqual(f.progress, []);
});
test("rechecks eligibility at dispatch after progress notification", async () => {
  const f = fixture();
  let active = true,
    calls = 0;
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        current: () => active,
        report: () => {
          active = false;
        },
        work: async () => {
          calls++;
          return "stale";
        },
      },
      new AbortController().signal,
    ),
    { kind: "STALE" },
  );
  assert.equal(calls, 0);
});
test("overall deadline aborts a pending request even when a transport ignores its signal", async () => {
  const f = fixture();
  let signal: AbortSignal | undefined;
  const c = new AbortController();
  try {
    const pending = prepareCheckout(
      {
        ...f,
        now: () => performance.now(),
        budgetMs: 25,
        work: async (s) => {
          signal = s;
          return new Promise<string>(() => {});
        },
      },
      c.signal,
    );
    const result = await Promise.race([
      pending,
      new Promise((resolve) => setTimeout(() => resolve(null), 250)),
    ]);
    assert.deepEqual(result, { kind: "TIMEOUT" });
    assert.equal(signal?.aborted, true);
  } finally {
    c.abort();
  }
});
test("the same deadline interrupts a hanging retry wait", async () => {
  const f = fixture(),
    c = new AbortController();
  let calls = 0;
  try {
    const pending = prepareCheckout(
      {
        ...f,
        now: () => performance.now(),
        budgetMs: 25,
        work: async () => {
          calls++;
          throw missing();
        },
        wait: async () => new Promise<void>(() => {}),
      },
      c.signal,
    );
    assert.deepEqual(
      await Promise.race([
        pending,
        new Promise((resolve) => setTimeout(() => resolve(null), 250)),
      ]),
      { kind: "TIMEOUT" },
    );
    assert.equal(calls, 1);
  } finally {
    c.abort();
  }
});
test("immediate readiness sends once and has no retry wait", async () => {
  const f = fixture();
  let calls = 0;
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        work: async () => {
          calls++;
          return "ready";
        },
      },
      new AbortController().signal,
    ),
    { kind: "READY", value: "ready" },
  );
  assert.equal(calls, 1);
  assert.deepEqual(f.waits, []);
});
test("external cancellation stops an in-flight request and discards its late success", async () => {
  const f = fixture(),
    c = new AbortController();
  let release!: (s: string) => void;
  const pending = prepareCheckout(
    {
      ...f,
      work: async () =>
        new Promise<string>((r) => {
          release = r;
        }),
    },
    c.signal,
  );
  await new Promise((resolve) => setImmediate(resolve));
  c.abort();
  assert.deepEqual(await pending, { kind: "STALE" });
  release("late-form");
});
test("a manual retry starts a fresh bounded preparation", async () => {
  const f = fixture();
  let ready = false,
    calls = 0;
  const deps = {
    ...f,
    work: async () => {
      calls++;
      if (!ready) throw missing();
      return "same-reservation";
    },
  };
  assert.deepEqual(await prepareCheckout(deps, new AbortController().signal), {
    kind: "NOT_READY",
  });
  ready = true;
  assert.deepEqual(await prepareCheckout(deps, new AbortController().signal), {
    kind: "READY",
    value: "same-reservation",
  });
  assert.equal(calls, 7);
});
test("unexpected wait failures are errors, not fabricated deadline failures", async () => {
  const f = fixture(),
    error = new Error("wait failed");
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        work: async () => {
          throw missing();
        },
        wait: async () => {
          throw error;
        },
      },
      new AbortController().signal,
    ),
    { kind: "ERROR", error },
  );
});
test("clips retry delay to the remaining budget and sends no next request", async () => {
  const f = fixture();
  let calls = 0;
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        work: async () => {
          calls++;
          f.advance(11800);
          throw missing();
        },
      },
      new AbortController().signal,
    ),
    { kind: "TIMEOUT" },
  );
  assert.equal(calls, 1);
  assert.deepEqual(f.waits, [200]);
});
test("deadline equality rejects a form and a scope change rejects a late form", async () => {
  const f = fixture();
  assert.deepEqual(
    await prepareCheckout(
      {
        ...f,
        work: async () => {
          f.advance(12000);
          return "late";
        },
      },
      new AbortController().signal,
    ),
    { kind: "TIMEOUT" },
  );
  let current = true;
  const g = fixture();
  assert.deepEqual(
    await prepareCheckout(
      {
        ...g,
        current: () => current,
        work: async () => {
          current = false;
          return "stale";
        },
      },
      new AbortController().signal,
    ),
    { kind: "STALE" },
  );
});
test("the production wait completes before retry and responds to parent cancellation", async () => {
  let calls = 0;
  assert.deepEqual(
    await prepareCheckout(
      {
        current: () => true,
        report: () => {},
        work: async () => {
          calls++;
          if (calls === 1) throw missing();
          return "ready";
        },
      },
      new AbortController().signal,
    ),
    { kind: "READY", value: "ready" },
  );
  assert.equal(calls, 2);
  const c = new AbortController();
  let cancelledCalls = 0;
  const timer = setTimeout(() => c.abort(), 20);
  try {
    assert.deepEqual(
      await prepareCheckout(
        {
          current: () => true,
          report: () => {},
          work: async () => {
            cancelledCalls++;
            throw missing();
          },
        },
        c.signal,
      ),
      { kind: "STALE" },
    );
    assert.equal(cancelledCalls, 1);
  } finally {
    clearTimeout(timer);
    c.abort();
  }
});
