import { readFileSync } from "node:fs";
import {
  IDEMPOTENT_WRITES,
  requiresIdempotencyKey,
} from "../gateway/src/routes/idempotency";

type Operation = {
  parameters?: { name: string; in: string; required?: boolean }[];
};
const doc: { paths: Record<string, Record<string, Operation>> } = JSON.parse(
  readFileSync("shared/contracts/http/gateway.openapi.json", "utf8"),
);
// {userId} and {id} name the same thing, so the comparison is on shape.
const shape = (path: string) =>
  path
    .split("/")
    .map((segment) => (segment.startsWith("{") ? "{}" : segment))
    .join("/");

const declared = new Set<string>();
for (const [path, operations] of Object.entries(doc.paths))
  for (const [method, operation] of Object.entries(operations))
    if (
      operation.parameters?.some(
        (p) => p.name === "Idempotency-Key" && p.in === "header" && p.required,
      )
    )
      declared.add(
        method.toUpperCase() + " " + shape(path.replace(/^\/api/, "")),
      );
const enforced = new Set(
  IDEMPOTENT_WRITES.map((w) => w.method + " " + shape(w.path)),
);

test("the Gateway enforces the key on exactly the operations the contract declares", () => {
  expect([...declared].sort()).toEqual([...enforced].sort());
});

describe("requiresIdempotencyKey", () => {
  test("matches the write it lists, including an encoded path segment", () => {
    expect(requiresIdempotencyKey("POST", "/organizations")).toBe(true);
    expect(
      requiresIdempotencyKey(
        "POST",
        "/events/" + encodeURIComponent("a/b") + "/reservations",
      ),
    ).toBe(true);
    expect(
      requiresIdempotencyKey("PUT", "/organizations/a1/members/b2/roles"),
    ).toBe(true);
  });
  test("leaves every other method and path alone", () => {
    expect(requiresIdempotencyKey("GET", "/organizations")).toBe(false);
    expect(requiresIdempotencyKey("DELETE", "/organizations")).toBe(false);
    expect(requiresIdempotencyKey("POST", "/organizations/a1/members")).toBe(
      false,
    );
    expect(requiresIdempotencyKey("POST", "/events/7/reservations/extra")).toBe(
      false,
    );
    // An empty segment must not match the {param} placeholder.
    expect(requiresIdempotencyKey("POST", "/events//reservations")).toBe(false);
  });
});
