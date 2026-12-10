import { HttpException } from "@nestjs/common";
import { parsePublicQuery } from "../services/event-service/src/api/queries";
import { EventsService } from "../services/event-service/src/application/events.service";
import type { Authorizer } from "../services/event-service/src/application/authorization.port";
import type { Database } from "../services/event-service/src/infrastructure/database";

// Contract v0.5.0: GET /public/events?organization=<uuid> is the only way the
// public organization page can list an organization's events, because that page
// has no session and therefore cannot use the organizer list.

const org = "11111111-1111-4111-8111-111111111111";
const allow: Authorizer = { require: async () => {} };

// The list is a single WHERE, so the fake database records the clause instead
// of storing rows: it proves the filter reaches Prisma and nothing else.
function recorder() {
  const clauses: Array<Record<string, unknown>> = [];
  const event = {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      clauses.push(where);
      return [];
    },
    count: async () => 0,
  };
  const db = {
    event,
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return { db: db as unknown as Database, clauses };
}

const failure = (work: () => unknown) => {
  try {
    work();
    return "200 OK";
  } catch (error) {
    const e = error as HttpException;
    return `${e.getStatus()} ${(e.getResponse() as { code: string }).code}`;
  }
};

describe("Public event list organization filter", () => {
  it("accepts a UUID and normalizes its case", () => {
    expect(
      parsePublicQuery({ organization: org.toUpperCase() }).organization,
    ).toBe(org);
    expect(parsePublicQuery({}).organization).toBeUndefined();
  });

  it("rejects anything that is not a UUID before reading", () => {
    expect(failure(() => parsePublicQuery({ organization: "acme" }))).toBe(
      "400 VALIDATION_FAILED",
    );
    expect(
      failure(() => parsePublicQuery({ organization: org.slice(0, -1) })),
    ).toBe("400 VALIDATION_FAILED");
    expect(failure(() => parsePublicQuery({ organization: [org, org] }))).toBe(
      "400 VALIDATION_FAILED",
    );
  });

  it("adds organization_id to the WHERE only when the filter is present", async () => {
    const { db, clauses } = recorder();
    const events = new EventsService(db, allow);
    await events.publicList(parsePublicQuery({ q: "Hội" }));
    expect(clauses[0]).not.toHaveProperty("organization_id");
    await events.publicList(parsePublicQuery({ organization: org }));
    expect(clauses[1]).toMatchObject({
      status: "PUBLISHED",
      organization_id: org,
    });
    expect(clauses[1]).not.toHaveProperty("OR");
  });

  it("keeps the date window and search filters usable together", async () => {
    const { db, clauses } = recorder();
    const events = new EventsService(db, allow);
    await events.publicList(
      parsePublicQuery({
        organization: org,
        from: "2026-12-01T00:00:00+07:00",
        q: "Hội thảo",
        limit: "5",
        offset: "10",
      }),
    );
    expect(clauses[0]).toMatchObject({
      status: "PUBLISHED",
      organization_id: org,
      starts_at: { gte: new Date("2026-11-30T17:00:00Z") },
    });
    expect(clauses[0]).toHaveProperty("OR");
  });
});
