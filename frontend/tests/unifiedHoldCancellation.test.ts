import assert from "node:assert/strict";
import test from "node:test";
import type { ReservationState } from "../src/lib/types";
import { ApiException } from "../src/lib/errors";
import {
  createHoldActions,
  holdPointerKey,
  readHoldPointer,
  writeHoldPointer,
  clearTerminalPointer,
  restoreHold,
  createHoldGuard,
  releasedHoldMessage,
  reservationMatchesEvent,
} from "../src/lib/unifiedHoldCancellation";

const id = "79568694-a9cd-486b-9cfd-3b1cca14b858";
const eventId = "1f0c2b3a-8d4e-41f0-9a1b-0242ac120002";
const ticketTypeId = "3f0c2b3a-8d4e-41f0-9a1b-0242ac120002";
const scope = {
  mode: "real",
  generation: "session-a",
  slug: "music-night",
  eventId,
};
const held: ReservationState = {
  status: "HELD",
  payment_status: "PENDING",
  expires_at: "2027-01-01T00:00:00Z",
  total_amount: "25.00",
  items: [],
};
function storage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

test("SePay requires confirmation and shares a synchronous flight with payment", async () => {
  let resolve!: (v: unknown) => void;
  const calls: string[] = [];
  const actions = createHoldActions({
    sepay: true,
    current: () => true,
    transport: async (path) => {
      calls.push(path);
      return new Promise((r) => {
        resolve = r;
      });
    },
    sleep: async () => {},
  });
  assert.equal(await actions.cancel(id, false), null);
  assert.equal(calls.length, 0);
  const pay = actions.run(
    async () =>
      new Promise<unknown>((r) => {
        resolve = r;
      }),
  );
  assert.equal(await actions.cancel(id, true), null);
  assert.equal(await actions.run(async () => calls.push("second-pay")), null);
  resolve(undefined);
  await pay;
  const cancel = actions.cancel(id, true);
  assert.equal(await actions.run(async () => calls.push("pay")), null);
  resolve({ reservation_id: id, outcome: "PROCESSING" });
  assert.equal((await cancel)?.notice?.retry, true);
  assert.deepEqual(calls, ["/payments/cancel"]);
});

test("synchronous flight blocks a second completed action without hanging", async () => {
  let release!: () => void;
  let secondRan = false;
  const actions = createHoldActions({
    sepay: true,
    current: () => true,
    transport: async () => assert.fail("no transport expected"),
    sleep: async () => {},
  });
  const first = actions.run(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  try {
    const second = await actions.run(async () => {
      secondRan = true;
      return "duplicate";
    });
    assert.equal(second, null);
    assert.equal(secondRan, false);
  } finally {
    release();
    await first;
  }
});

for (const status of [404, 409, 502])
  test(`SePay ${status} uncertainty never falls back to DELETE`, async () => {
    const calls: string[] = [],
      delays: number[] = [];
    const actions = createHoldActions({
      sepay: true,
      current: () => true,
      transport: async (path, options) => {
        calls.push(`${options?.method} ${path}`);
        throw new ApiException(
          status === 409 ? "PAYMENT_NOT_PENDING" : "UPSTREAM",
          "private",
          status,
          "",
        );
      },
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    const result = await actions.cancel(id, true);
    assert.equal(result?.legacy, false);
    assert.equal(result?.notice?.kind, "error");
    assert.deepEqual(
      calls,
      Array(status === 404 ? 3 : 1).fill("POST /payments/cancel"),
    );
    assert.deepEqual(delays, status === 404 ? [300, 600] : []);
  });

for (const outcome of ["CANCELLED", "PROCESSING"])
  test(`${outcome} is only a notice; GET remains authoritative`, async () => {
    const actions = createHoldActions({
      sepay: true,
      current: () => true,
      sleep: async () => {},
      transport: async () => ({ reservation_id: id, outcome }),
    });
    const result = await actions.cancel(id, true);
    assert.equal(result?.legacy, false);
    assert.ok(result?.notice);
    assert.equal("status" in result!, false);
  });

test("mock/manual cancellation retains DELETE without SePay confirmation", async () => {
  const calls: string[] = [];
  const actions = createHoldActions({
    sepay: false,
    current: () => true,
    sleep: async () => {},
    transport: async (path, options) => {
      calls.push(`${options?.method} ${path}`);
    },
  });
  assert.deepEqual(await actions.cancel(id, false), {
    legacy: true,
    notice: null,
  });
  assert.deepEqual(calls, [`DELETE /reservations/${id}`]);
});

test("generation/slug/unmount invalidation discards replies and prevents retry/action", async () => {
  let current = true,
    count = 0;
  const actions = createHoldActions({
    sepay: true,
    current: () => current,
    transport: async () => {
      count++;
      current = false;
      throw new ApiException("NOT_FOUND", "", 404, "");
    },
    sleep: async () => {},
  });
  assert.equal(await actions.cancel(id, true), null);
  assert.equal(await actions.run(async () => count++), null);
  assert.equal(count, 1);
});

test("pointer stores only identifiers, validates UUID and every scope binding, clears only terminal", () => {
  const store = storage();
  writeHoldPointer(store, scope, id);
  assert.deepEqual(JSON.parse(store.getItem(holdPointerKey(scope))!), {
    reservationId: id,
    eventId,
  });
  assert.equal(readHoldPointer(store, scope), id);
  for (const altered of [
    { generation: "session-b" },
    { mode: "mock" },
    { slug: "other" },
    { eventId: id },
  ])
    assert.equal(readHoldPointer(store, { ...scope, ...altered }), null);
  clearTerminalPointer(store, scope, id, "HELD");
  assert.equal(readHoldPointer(store, scope), id);
  clearTerminalPointer(store, scope, eventId, "RELEASED");
  assert.equal(readHoldPointer(store, scope), id);
  clearTerminalPointer(store, scope, id, "RELEASED");
  assert.equal(readHoldPointer(store, scope), null);
  store.setItem(
    holdPointerKey(scope),
    JSON.stringify({ reservationId: "bad", eventId }),
  );
  assert.equal(readHoldPointer(store, scope), null);
});

test("restore uses server amounts/items and refuses stale session replies without erasing pointer", async () => {
  const store = storage();
  writeHoldPointer(store, scope, id);
  let current = true;
  const result = await restoreHold(
    store,
    scope,
    () => current,
    async (path) => {
      assert.equal(path, `/reservations/${id}`);
      return held;
    },
  );
  assert.deepEqual(result, { reservationId: id, state: held });
  assert.equal(
    await restoreHold(
      store,
      scope,
      () => current,
      async () => {
        current = false;
        return held;
      },
    ),
    null,
  );
  assert.equal(readHoldPointer(store, scope), id);
  assert.equal(
    await restoreHold(
      store,
      scope,
      () => false,
      async () => assert.fail("stale read"),
    ),
    null,
  );
});

test("scope guard rejects logout, navigation, event/mode changes and unmount before late mutations", () => {
  let live: typeof scope | null = scope;
  const guard = createHoldGuard(scope, () => live);
  assert.equal(guard.current(), false);
  guard.activate();
  assert.equal(guard.current(), true);
  for (const changed of [
    { generation: "logged-out" },
    { slug: "another-event" },
    { eventId: id },
    { mode: "mock" },
  ]) {
    live = { ...scope, ...changed };
    assert.equal(guard.current(), false);
  }
  live = scope;
  guard.deactivate();
  assert.equal(guard.current(), false);
});

test("only terminal GET release completes cancellation, otherwise normal failure/expiry copy", () => {
  assert.match(releasedHoldMessage(true, "FAILED"), /Đã hủy giữ chỗ/);
  assert.match(releasedHoldMessage(false, "FAILED"), /Thanh toán thất bại/);
  assert.match(releasedHoldMessage(false, "PENDING"), /Hết thời gian/);
});

test("cancellation notice keeps the pointer through HELD; terminal GET clears it", async () => {
  const store = storage();
  writeHoldPointer(store, scope, id);
  const calls: string[] = [];
  let status = "HELD";
  const transport = async (path: string, options?: { method?: string }) => {
    calls.push(`${options?.method ?? "GET"} ${path}`);
    return path === "/payments/cancel"
      ? { reservation_id: id, outcome: "CANCELLED" }
      : { ...held, status };
  };
  const actions = createHoldActions({
    sepay: true,
    current: () => true,
    transport,
    sleep: async () => {},
  });
  assert.equal((await actions.cancel(id, true))?.notice?.retry, false);
  let observed = await restoreHold(store, scope, () => true, transport);
  clearTerminalPointer(store, scope, id, observed!.state.status);
  assert.equal(readHoldPointer(store, scope), id);
  status = "RELEASED";
  observed = await restoreHold(store, scope, () => true, transport);
  clearTerminalPointer(store, scope, id, observed!.state.status);
  assert.equal(readHoldPointer(store, scope), null);
  assert.deepEqual(calls, [
    "POST /payments/cancel",
    `GET /reservations/${id}`,
    `GET /reservations/${id}`,
  ]);
});

test("network uncertainty releases flight for a confirmed retry without DELETE", async () => {
  const methods: string[] = [];
  let failed = true;
  const actions = createHoldActions({
    sepay: true,
    current: () => true,
    sleep: async () => assert.fail("network errors must not retry"),
    transport: async (_, options) => {
      methods.push(options!.method!);
      if (failed) throw new TypeError("network unavailable");
      return { reservation_id: id, outcome: "CANCELLED" };
    },
  });
  assert.equal((await actions.cancel(id, true))?.notice?.retry, true);
  assert.equal(actions.busy, false);
  failed = false;
  assert.equal((await actions.cancel(id, true))?.notice?.retry, false);
  assert.deepEqual(methods, ["POST", "POST"]);
});

test("restoration rejects replaced pointers and retains unknown reservations after GET failure", async () => {
  const store = storage();
  writeHoldPointer(store, scope, id);
  await assert.rejects(
    restoreHold(
      store,
      scope,
      () => true,
      async () => {
        throw new Error("offline");
      },
    ),
    /offline/,
  );
  assert.equal(readHoldPointer(store, scope), id);
  assert.equal(
    await restoreHold(
      store,
      scope,
      () => true,
      async () => {
        writeHoldPointer(store, scope, eventId);
        return held;
      },
    ),
    null,
  );
  clearTerminalPointer(store, scope, eventId, "CONFIRMED");
  assert.equal(readHoldPointer(store, scope), null);
  assert.equal(
    await restoreHold(
      store,
      scope,
      () => true,
      async () => assert.fail("no pointer"),
    ),
    null,
  );
  store.setItem(holdPointerKey(scope), "{");
  assert.equal(readHoldPointer(store, scope), null);
  writeHoldPointer(store, scope, "bad");
  assert.equal(store.getItem(holdPointerKey(scope)), "{");
});

test("GET event binding uses server event_id or event ticket types, refusing tampered cross-event pointers", () => {
  const state = {
    ...held,
    items: [
      {
        ticket_type_id: ticketTypeId,
        name: "Entry",
        quantity: 2,
        unit_price: "12.50",
      },
    ],
  };
  assert.equal(reservationMatchesEvent(state, eventId, [ticketTypeId]), true);
  assert.equal(reservationMatchesEvent(state, eventId, [id]), false);
  assert.equal(reservationMatchesEvent(state, eventId, null), false);
  assert.equal(
    reservationMatchesEvent({ ...state, event_id: id }, eventId, [
      ticketTypeId,
    ]),
    false,
  );
  assert.equal(
    reservationMatchesEvent({ ...state, event_id: eventId }, eventId, null),
    true,
  );
  assert.equal(reservationMatchesEvent(held, eventId, [ticketTypeId]), false);
});
