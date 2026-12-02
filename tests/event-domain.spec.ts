import {
  assertPublishable,
  assertSchedule,
  cancellation,
  DomainError,
  type EventState,
  planUpdate,
  publiclyVisible,
} from "../services/event-service/src/domain/event";

const now = new Date("2026-11-23T00:00:00Z");
const draft: EventState = {
  status: "DRAFT",
  title: "Hội thảo",
  slug: "hoi-thao",
  description: "Mô tả",
  starts_at: new Date("2026-12-20T02:00:00Z"),
  ends_at: new Date("2026-12-20T10:00:00Z"),
  venue: { name: "A", address: "B" },
  version: 1n,
};
const kind = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as DomainError).kind;
  }
  return "OK";
};

describe("Event domain rules", () => {
  it("schedule: end after start, at most two years ahead", () => {
    expect(
      kind(() => assertSchedule(draft.ends_at, draft.starts_at, now)),
    ).toBe("INVALID");
    expect(
      kind(() =>
        assertSchedule(draft.starts_at, new Date("2029-01-01T00:00:00Z"), now),
      ),
    ).toBe("INVALID");
    expect(
      kind(() => assertSchedule(draft.starts_at, draft.ends_at, now)),
    ).toBe("OK");
  });

  it("publish only from DRAFT; cancel announces only a published event", () => {
    expect(kind(() => assertPublishable("DRAFT"))).toBe("OK");
    expect(kind(() => assertPublishable("PUBLISHED"))).toBe("CONFLICT");
    expect(cancellation("DRAFT")).toEqual({ announce: false });
    expect(cancellation("PUBLISHED")).toEqual({ announce: true });
    expect(kind(() => cancellation("CANCELLED"))).toBe("CONFLICT");
  });

  it("update keeps only real changes; venue compared without key order", () => {
    const plan = planUpdate(
      draft,
      {
        title: "Hội thảo",
        venue: { address: "B", name: "A" },
        description: "Mới",
      },
      now,
    );
    expect(plan).toEqual({ changes: { description: "Mới" }, announce: false });
    expect(planUpdate(draft, { title: "Hội thảo" }, now).changes).toEqual({});
  });

  it("DRAFT may change slug and time; the new schedule is validated", () => {
    const later = new Date("2026-12-21T02:00:00Z");
    expect(
      planUpdate(
        draft,
        {
          slug: "moi",
          starts_at: later,
          ends_at: new Date("2026-12-21T05:00:00Z"),
        },
        now,
      ).changes,
    ).toMatchObject({ slug: "moi" });
    expect(
      kind(() =>
        planUpdate(draft, { starts_at: new Date("2026-12-20T11:00:00Z") }, now),
      ),
    ).toBe("INVALID");
  });

  it("decision 6: PUBLISHED locks slug and time, announces other edits; CANCELLED is read-only", () => {
    const published = { ...draft, status: "PUBLISHED" };
    expect(kind(() => planUpdate(published, { slug: "khac" }, now))).toBe(
      "CONFLICT",
    );
    expect(
      kind(() =>
        planUpdate(
          published,
          { starts_at: new Date("2026-12-20T03:00:00Z") },
          now,
        ),
      ),
    ).toBe("TIME_LOCKED");
    expect(planUpdate(published, { title: "Mới" }, now)).toEqual({
      changes: { title: "Mới" },
      announce: true,
    });
    expect(
      kind(() =>
        planUpdate({ ...draft, status: "CANCELLED" }, { title: "x" }, now),
      ),
    ).toBe("CONFLICT");
  });

  it("public visibility: published, or cancelled after publish", () => {
    expect(publiclyVisible("PUBLISHED", now)).toBe(true);
    expect(publiclyVisible("CANCELLED", now)).toBe(true);
    expect(publiclyVisible("CANCELLED", null)).toBe(false);
    expect(publiclyVisible("DRAFT", null)).toBe(false);
  });
});
