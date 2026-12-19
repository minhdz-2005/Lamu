import assert from "node:assert/strict";
import test from "node:test";
import type { MyTicket } from "../src/lib/types";
import { ownedTicketsForEvent } from "../src/lib/ownedTickets";

const ticket = (over: Partial<MyTicket>): MyTicket => ({
  ticket_id: "t1",
  code: "LUMA-AAAA-0001",
  event_id: "event-a",
  event_title: "A",
  event_slug: "a",
  event_starts_at: null,
  event_status: null,
  ticket_type_name: "VIP",
  status: "ISSUED",
  checked_in_at: null,
  ...over,
});

test("keeps only this event's tickets, even without a hold pointer", () => {
  const mine = [
    ticket({ ticket_id: "t1" }),
    ticket({ ticket_id: "t2", event_id: "event-b" }),
    ticket({ ticket_id: "t3", status: "USED" }),
  ];
  assert.deepEqual(
    ownedTicketsForEvent(mine, "event-a").map((t) => t.ticket_id),
    ["t1", "t3"],
  );
});

test("drops voided tickets and maps only the issued-ticket fields", () => {
  const mine = [ticket({ ticket_id: "t1", status: "VOIDED" }), ticket({ ticket_id: "t2" })];
  assert.deepEqual(ownedTicketsForEvent(mine, "event-a"), [
    {
      ticket_id: "t2",
      code: "LUMA-AAAA-0001",
      ticket_type_name: "VIP",
      status: "ISSUED",
    },
  ]);
});

test("returns nothing for an empty event id or no tickets", () => {
  assert.deepEqual(ownedTicketsForEvent([ticket({})], ""), []);
  assert.deepEqual(ownedTicketsForEvent([], "event-a"), []);
});
