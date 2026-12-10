import { HttpException } from "@nestjs/common";
import { EventsService } from "../services/event-service/src/application/events.service";
import type { Authorizer } from "../services/event-service/src/application/authorization.port";
import type { Database } from "../services/event-service/src/infrastructure/database";

// Event writes take no Idempotency-Key (catalog §0). A double submit is stopped
// by the natural key (slug) and by the status machine, with no second outbox row.

const user = "22222222-2222-4222-8222-222222222222";
const org = "11111111-1111-4111-8111-111111111111";
const allow: Authorizer = { require: async () => {} };

function fakeDb() {
  const state = { status: "DRAFT", outbox: 0, slugs: new Set<string>() };
  const row = () => ({
    id: "44444444-4444-4444-8444-444444444444",
    organization_id: org,
    created_by: user,
    title: "Hội thảo",
    slug: "hoi-thao",
    description: "x",
    status: state.status,
    starts_at: new Date("2026-12-20T02:00:00Z"),
    ends_at: new Date("2026-12-20T10:00:00Z"),
    timezone: "Asia/Ho_Chi_Minh",
    venue: {},
    cancelled_reason: null,
    published_at: state.status === "PUBLISHED" ? new Date() : null,
    cancelled_at: state.status === "CANCELLED" ? new Date() : null,
    version: BigInt(1),
    created_at: new Date(),
    updated_at: new Date(),
  });
  const event = {
    findUnique: async () => row(),
    findUniqueOrThrow: async () => row(),
    create: async ({
      data,
    }: {
      data: { organization_id: string; slug: string };
    }) => {
      const key = data.organization_id + "/" + data.slug;
      if (state.slugs.has(key))
        throw Object.assign(new Error("unique"), { code: "P2002" });
      state.slugs.add(key);
      return row();
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: { status?: string };
      data: { status: string };
    }) => {
      if (where.status && where.status !== state.status) return { count: 0 };
      state.status = data.status;
      return { count: 1 };
    },
  };
  const tx = {
    event,
    outboxEvent: { create: async () => void state.outbox++ },
  };
  const db = {
    event,
    $transaction: async (work: (t: typeof tx) => unknown) => work(tx),
  };
  return { db: db as unknown as Database, state };
}

const statusOf = async (work: Promise<unknown>) => {
  try {
    await work;
    return 200;
  } catch (error) {
    const e = error as HttpException;
    return `${e.getStatus()} ${(e.getResponse() as { code: string }).code}`;
  }
};

describe("Event duplicate submits without Idempotency-Key", () => {
  const input = {
    organization_id: org,
    title: "Hội thảo",
    slug: "hoi-thao",
    description: "x",
    starts_at: new Date("2026-12-20T02:00:00Z"),
    ends_at: new Date("2026-12-20T10:00:00Z"),
    venue: {},
  };

  it("a second create with the same slug in the organization is 409 SLUG_TAKEN", async () => {
    const { db } = fakeDb();
    const events = new EventsService(db, allow);
    await events.create(user, input);
    expect(await statusOf(events.create(user, input))).toBe("409 SLUG_TAKEN");
  });

  it("a second publish is 409 CONFLICT and writes no second EventPublished", async () => {
    const { db, state } = fakeDb();
    const events = new EventsService(db, allow);
    await events.publish(user, "44444444-4444-4444-8444-444444444444");
    expect(
      await statusOf(
        events.publish(user, "44444444-4444-4444-8444-444444444444"),
      ),
    ).toBe("409 CONFLICT");
    expect(state.outbox).toBe(1);
  });

  it("a second cancel is 409 CONFLICT and writes no second EventCancelled", async () => {
    const { db, state } = fakeDb();
    state.status = "PUBLISHED";
    const events = new EventsService(db, allow);
    await events.cancel(
      user,
      "44444444-4444-4444-8444-444444444444",
      "Đổi lịch",
    );
    expect(
      await statusOf(
        events.cancel(user, "44444444-4444-4444-8444-444444444444", "Đổi lịch"),
      ),
    ).toBe("409 CONFLICT");
    expect(state.outbox).toBe(1);
  });
});
