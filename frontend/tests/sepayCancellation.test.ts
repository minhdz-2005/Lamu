import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsIdentityRequest,
  authMode,
  identityPath,
} from "../src/lib/authMode";
import { request } from "../src/lib/apiClient";
import { ApiException } from "../src/lib/errors";
import {
  canCancelSepay,
  cancellationRequest,
  cancellationNotice,
  isSepayCancellation,
  acceptsCancellationUpdate,
  type SepayCancellation,
} from "../src/lib/sepayCancellation";

const id = "79568694-a9cd-486b-9cfd-3b1cca14b858";
const other = "1f0c2b3a-8d4e-41f0-9a1b-0242ac120002";

test("cancel route allows only POST through the authenticated Gateway path", () => {
  assert.equal(authMode, "mock");
  assert.ok(identityPath("/payments/cancel"));
  for (const verb of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"])
    assert.equal(
      allowsIdentityRequest(verb, "/payments/cancel"),
      verb === "POST",
    );
  for (const path of [
    "/payments/cancel/extra",
    "/payments/cancel/",
    "/payments/%63ancel",
  ])
    assert.equal(identityPath(path), false);
});

test("only a held SePay checkout offers cancellation", () => {
  assert.equal(canCancelSepay("sepay", "HELD"), true);
  for (const provider of ["none", "mock", "sepay_sandbox"])
    assert.equal(canCancelSepay(provider, "HELD"), false);
  for (const status of [undefined, "CONFIRMED", "RELEASED"])
    assert.equal(canCancelSepay("sepay", status), false);
});

test("validates both outcome and reservation identity without trusting URL fields", () => {
  for (const outcome of ["CANCELLED", "PROCESSING"])
    assert.equal(
      isSepayCancellation({ reservation_id: id, outcome }, id),
      true,
    );
  for (const value of [
    null,
    {},
    "CANCELLED",
    { reservation_id: other, outcome: "CANCELLED" },
    { reservation_id: id, outcome: "RELEASED" },
    { reservation_id: id, outcome: "PAID" },
    { reservation_id: id },
    { outcome: "CANCELLED" },
  ])
    assert.equal(isSepayCancellation(value, id), false);
  assert.equal(
    isSepayCancellation({ reservation_id: "bad", outcome: "CANCELLED" }, "bad"),
    false,
  );
});

test("provider confirmation waits for reservation release; processing offers a retry", () => {
  assert.deepEqual(cancellationNotice("CANCELLED"), {
    kind: "ok",
    retry: false,
    message:
      "Yêu cầu hủy thanh toán đã được xác nhận. Đang chờ cập nhật giải phóng chỗ.",
  });
  assert.deepEqual(cancellationNotice("PROCESSING"), {
    kind: "warn",
    retry: true,
    message:
      "Chưa thể xác nhận hủy với SePay. Chỗ vẫn đang được giữ; vui lòng chờ rồi thử hủy lại.",
  });
});

test("payment race and upstream failure never imply cancellation success", () => {
  const race = cancellationNotice(
    new ApiException("PAYMENT_NOT_PENDING", "private", 409, ""),
  );
  assert.equal(race.kind, "error");
  assert.equal(race.retry, false);
  assert.match(race.message, /kiểm tra trạng thái giữ chỗ/);
  for (const error of [
    new ApiException("UPSTREAM_UNAVAILABLE", "private", 502, ""),
    new TypeError("private"),
  ]) {
    const notice = cancellationNotice(error);
    assert.equal(notice.kind, "error");
    assert.equal(notice.retry, true);
    assert.doesNotMatch(notice.message, /private|đã xác nhận/);
  }
});

test("late replies cannot update unmounted, different, or already settled reservations", () => {
  assert.equal(acceptsCancellationUpdate(true, id, id, "HELD"), true);
  assert.equal(acceptsCancellationUpdate(false, id, id, "HELD"), false);
  assert.equal(acceptsCancellationUpdate(true, other, id, "HELD"), false);
  for (const status of [undefined, "CONFIRMED", "RELEASED"])
    assert.equal(acceptsCancellationUpdate(true, id, id, status), false);
});

test("existing request sends POST body and rejects mismatched replies, 409 and 502", async () => {
  const original = globalThis.fetch;
  try {
    for (const [status, outcome] of [
      [200, "CANCELLED"],
      [202, "PROCESSING"],
    ] as const) {
      globalThis.fetch = async (url, init) => {
        assert.equal(url, "/api/payments/cancel");
        assert.equal(init?.method, "POST");
        assert.deepEqual(JSON.parse(String(init?.body)), {
          reservation_id: id,
        });
        return Response.json({ reservation_id: id, outcome }, { status });
      };
      const spec = cancellationRequest(id);
      const result = await request<SepayCancellation>(spec.path, spec.options);
      assert.equal(result.outcome, outcome);
    }
    for (const body of [
      { reservation_id: other, outcome: "CANCELLED" },
      { reservation_id: id, outcome: "RELEASED" },
    ]) {
      globalThis.fetch = async () => Response.json(body);
      const spec = cancellationRequest(id);
      await assert.rejects(
        request(spec.path, spec.options),
        (error: unknown) =>
          error instanceof ApiException && error.status === 502,
      );
    }
    for (const status of [409, 502]) {
      globalThis.fetch = async () =>
        Response.json(
          {
            error: {
              code:
                status === 409 ? "PAYMENT_NOT_PENDING" : "UPSTREAM_UNAVAILABLE",
            },
          },
          { status },
        );
      const spec = cancellationRequest(id);
      await assert.rejects(
        request(spec.path, spec.options),
        (error: unknown) =>
          error instanceof ApiException && error.status === status,
      );
    }
  } finally {
    globalThis.fetch = original;
  }
});
