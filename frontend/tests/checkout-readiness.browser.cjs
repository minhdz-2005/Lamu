/* Controlled synthetic UI evidence only; no backend or provider traffic.
 * Run after coordinating with the parent, against an isolated real/SePay frontend:
 * node frontend/tests/checkout-readiness.browser.cjs --label GREEN
 * Optional --base-url http://127.0.0.1:3001 --output-dir <controlled evidence dir>
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { chromium, expect } = createRequire(
  path.join(__dirname, "../package.json"),
)("@playwright/test");
const option = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
};
const base = new URL(option("base-url", "http://127.0.0.1:3001"));
assert.equal(base.hostname, "127.0.0.1");
assert.equal(
  base.port,
  "3001",
  "Coordinate separately before changing the controlled port",
);
const label = option("label", "GREEN");
assert.match(label, /^[A-Za-z0-9_-]+$/);
const output = option(
  "output-dir",
  path.join(
    os.tmpdir(),
    "lamu-checkout-readiness",
    "checkout-readiness-2026-12-13",
    "controlled",
  ),
);
fs.mkdirSync(output, { recursive: true });
const result = {
  label,
  evidence: "synthetic controlled responses; not live provider evidence",
  cases: [],
  errors: [],
};
const ids = {
  event: "10000000-0000-4000-8000-000000000001",
  type: "20000000-0000-4000-8000-000000000001",
  hold: "30000000-0000-4000-8000-000000000001",
};
const slug = "checkout-readiness-fixture";
const generation = "controlled-checkout-generation";
const pointer = `lamu.hold.${JSON.stringify(["real", generation, slug, ids.event])}`;
const profile = {
  id: "50000000-0000-4000-8000-000000000001",
  email: "fixture@example.invalid",
  display_name: "Checkout Fixture",
  memberships: [],
};
const future = () => new Date(Date.now() + 120_000).toISOString();
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let browser;

async function scenario(name, test) {
  const selected = option("case", null);
  if (selected && name !== selected) return;
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1100 },
  });
  const gates = [];
  const gate = () => {
    const item = deferred();
    gates.push(item);
    return item;
  };
  const state = {
    status: "HELD",
    payment_status: null,
    expires_at: future(),
    total_amount: "25000.00",
    items: [{ ticket_type_id: ids.type, quantity: 1 }],
  };
  const requests = [];
  const unexpected = [];
  let attempts = 0;
  const fixture = {
    context,
    state,
    gate,
    requests,
    checkout: async () => ({
      status: 404,
      body: { error: { code: "NOT_FOUND" } },
    }),
    tickets: async () => [],
  };
  const ready = () => ({
    status: 200,
    body: {
      reservation_id: ids.hold,
      provider: "sepay",
      action_url: "https://pay-sandbox.sepay.vn/v1/checkout/init",
      method: "POST",
      fields: [{ name: "signature", value: "synthetic-not-signed" }],
      expires_at: future(),
    },
  });
  fixture.ready = ready;
  await context.addInitScript(
    ({ generation, profile, pointer, ids }) => {
      localStorage.setItem(
        "lamu.session.v2.real",
        JSON.stringify({
          version: 2,
          generation,
          access: "synthetic-access",
          refresh: null,
          profile,
        }),
      );
      sessionStorage.setItem(
        pointer,
        JSON.stringify({ eventId: ids.event, reservationId: ids.hold }),
      );
      window.__checkoutSubmissions = [];
      HTMLFormElement.prototype.submit = function () {
        window.__checkoutSubmissions.push({
          action: this.action,
          fields: [...new FormData(this)],
        });
      };
    },
    { generation, profile, pointer, ids },
  );
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname))
      return route.abort();
    if (url.origin !== base.origin) {
      unexpected.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const key = `${request.method()} ${url.pathname}`;
    requests.push({ key, body: request.postDataJSON() });
    let response;
    if (key === `GET /api/identity/public/events/${slug}/details`)
      response = {
        body: {
          event: {
            id: ids.event,
            slug,
            title: "Controlled checkout",
            status: "PUBLISHED",
            starts_at: "2099-01-01T12:00:00Z",
            ends_at: "2099-01-01T14:00:00Z",
            timezone: "Asia/Ho_Chi_Minh",
            venue: null,
          },
          organization: null,
          degraded: false,
          degraded_sources: [],
          availability: [
            {
              ticket_type_id: ids.type,
              name: "Controlled paid",
              price: "25000.00",
              currency: "VND",
              available: 10,
              sales_open: true,
              sales_start: "2020-01-01T00:00:00Z",
              sales_end: "2099-01-01T00:00:00Z",
            },
          ],
        },
      };
    else if (key === "GET /api/identity/users/me") response = { body: profile };
    else if (key === "GET /api/identity/users/me/notifications")
      response = { body: { items: [], total: 0, unread: 0 } };
    else if (key === `GET /api/identity/reservations/${ids.hold}`)
      response = { body: { ...state } };
    else if (key === "GET /api/identity/users/me/tickets")
      response = { body: await fixture.tickets() };
    else if (key === "POST /api/identity/payments/checkout") {
      assert.deepEqual(request.postDataJSON(), { reservation_id: ids.hold });
      response = await fixture.checkout(++attempts);
    } else {
      unexpected.push(key);
      response = { status: 500, body: {} };
    }
    try {
      await route.fulfill({
        status: response.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(response.body),
      });
    } catch (error) {
      // Aborted checkout routes may already be disposed during logout/expiry.
      if (
        !/closed|handled|cancel|abort|Invalid Interception/i.test(error.message)
      )
        throw error;
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) =>
    result.errors.push(`${name}: ${error.message}`),
  );
  fixture.page = page;
  fixture.attempts = () => attempts;
  fixture.submissions = () =>
    page.evaluate(() => window.__checkoutSubmissions.length);
  fixture.pay = () =>
    page.getByRole("button", {
      name: /Thanh toán qua SePay|Thử lại thanh toán/,
    });
  fixture.open = async () => {
    await page.goto(`${base}events/${slug}`, { timeout: 60000 });
    await expect(fixture.pay()).toBeEnabled(); // Includes restored HELD/payment_status:null.
  };
  await context.tracing.start({ screenshots: true, snapshots: true });
  try {
    await test(fixture);
    assert.deepEqual(
      unexpected,
      [],
      "All requests must be covered by local fixtures",
    );
    assert.equal(
      requests.filter(({ key }) => /POST .*reservations|DELETE /.test(key))
        .length,
      0,
      "Never replace or delete the restored hold",
    );
    result.cases.push({ name, status: "PASS", attempts, requests });
    await page.screenshot({
      path: path.join(output, `${label}-${name}.png`),
      fullPage: true,
    });
  } catch (error) {
    result.cases.push({
      name,
      status: "FAIL",
      attempts,
      requests,
      error: error.stack,
    });
    throw error;
  } finally {
    for (const item of gates) item.resolve();
    await context.tracing.stop({
      path: path.join(output, `${label}-${name}.zip`),
    });
    await context.close();
  }
}

async function main() {
  browser = await chromium.launch({
    headless: true,
    executablePath:
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  });
  await scenario("navigation-latch", async (f) => {
    f.state.payment_status = "PENDING";
    f.checkout = async () => f.ready();
    await f.open();
    await f.pay().click();
    await expect.poll(f.submissions).toBe(1);
    await expect(
      f.page.getByRole("button", { name: "Hủy giữ chỗ", exact: true }),
    ).toBeDisabled();
    await f.page
      .getByRole("button", { name: /Đang mở SePay|Thanh toán qua SePay/ })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    assert.equal(f.attempts(), 1);
    assert.equal(await f.submissions(), 1);
    const recover = f.page.getByRole("button", {
      name: "Kiểm tra giữ chỗ để thử lại",
      exact: true,
    });
    await expect(recover).toBeEnabled({ timeout: 8000 });
    await expect(
      f.page.getByRole("button", { name: "Hủy giữ chỗ", exact: true }),
    ).toBeDisabled();
    const before = f.requests.length;
    await recover.click();
    await expect(
      f.page.getByRole("button", {
        name: "Thử lại thanh toán cho giữ chỗ này",
        exact: true,
      }),
    ).toBeEnabled();
    assert.ok(
      f.requests
        .slice(before)
        .some(
          ({ key }) => key === `GET /api/identity/reservations/${ids.hold}`,
        ),
    );
    assert.equal(
      f.attempts(),
      1,
      "Recovery never posts checkout automatically",
    );
  });
  await scenario("submit-throw-releases-latch", async (f) => {
    f.checkout = async () => f.ready();
    await f.open();
    await f.page.evaluate(() => {
      HTMLFormElement.prototype.submit = () => {
        throw new Error("Synthetic blocked submission");
      };
    });
    await f.pay().click();
    await expect(f.pay()).toBeEnabled();
    await expect(
      f.page.getByRole("button", { name: "Hủy giữ chỗ", exact: true }),
    ).toBeEnabled();
    assert.equal(f.attempts(), 1);
  });
  await scenario("null-wait-success-doubleclick", async (f) => {
    const gate = f.gate();
    f.checkout = async (attempt) => {
      if (attempt === 1) await gate.promise;
      return attempt < 3
        ? { status: 404, body: { error: { code: "NOT_FOUND" } } }
        : f.ready();
    };
    await f.open();
    await f.pay().evaluate((button) => {
      button.click();
      button.click();
    });
    await expect.poll(f.attempts).toBe(1);
    await expect(
      f.page.getByRole("button", {
        name: "Đang chuẩn bị thanh toán…",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      f.page.getByRole("button", { name: "Hủy giữ chỗ", exact: true }),
    ).toBeDisabled();
    gate.resolve();
    await expect(
      f.page
        .getByRole("status")
        .filter({ hasText: "Đang chuẩn bị thanh toán…" }),
    ).toContainText("Thử lại sau 0.5 giây");
    await expect.poll(f.submissions).toBe(1);
    assert.equal(f.attempts(), 3);
  });
  await scenario("exhausted-manual-same-id", async (f) => {
    await f.open();
    await f.pay().click();
    const retry = f.page.getByRole("button", {
      name: "Thử lại thanh toán cho giữ chỗ này",
      exact: true,
    });
    await expect(retry).toBeEnabled({ timeout: 16000 });
    assert.equal(f.attempts(), 6);
    assert.equal(await f.submissions(), 0);
    assert.ok(
      await f.page.evaluate((key) => sessionStorage.getItem(key), pointer),
    );
    f.checkout = async () => f.ready();
    await retry.click();
    await expect.poll(f.submissions).toBe(1);
    assert.equal(f.attempts(), 7);
  });
  await scenario("terminal-before-tickets", async (f) => {
    const checkout = f.gate(),
      tickets = f.gate();
    let collecting = false;
    f.checkout = async () => {
      await checkout.promise;
      return f.ready();
    };
    f.tickets = async () => {
      collecting = true;
      await tickets.promise;
      return [];
    };
    await f.open();
    await f.pay().click();
    await expect.poll(f.attempts).toBe(1);
    f.state.status = "CONFIRMED";
    f.state.payment_status = "SUCCESS";
    await expect.poll(() => collecting).toBe(true);
    // The UI is still HELD while ticket GET is deliberately unresolved.
    await expect(f.pay()).toBeDisabled();
    checkout.resolve();
    await f.page.waitForTimeout(300);
    assert.equal(
      await f.submissions(),
      0,
      "No late form during confirmed ticket collection",
    );
    await expect(
      f.page.getByText("Đang chuẩn bị thanh toán…", { exact: true }),
    ).toHaveCount(0);
    tickets.resolve();
    await expect(
      f.page.getByText("Bạn đã có vé.", { exact: true }),
    ).toBeVisible();
  });
  await scenario("logout-discards-late-form", async (f) => {
    const checkout = f.gate();
    f.checkout = async () => {
      await checkout.promise;
      return f.ready();
    };
    await f.open();
    await f.pay().click();
    await expect.poll(f.attempts).toBe(1);
    await f.page.evaluate(() => {
      const key = "lamu.session.v2.real";
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 2,
          generation: "logged-out",
          access: null,
          refresh: null,
        }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    await expect(
      f.page.getByText("Đang chuẩn bị thanh toán…", { exact: true }),
    ).toHaveCount(0);
    checkout.resolve();
    await f.page.waitForTimeout(300);
    assert.equal(await f.submissions(), 0);
    assert.equal(f.attempts(), 1);
  });
  await scenario("conflict-refreshes-same-hold", async (f) => {
    f.checkout = async () => ({
      status: 409,
      body: { error: { code: "CONFLICT" } },
    });
    await f.open();
    const before = f.requests.length;
    await f.pay().click();
    await expect(f.page.getByText(/Đã kiểm tra lại giữ chỗ/)).toBeVisible();
    assert.equal(f.attempts(), 1);
    assert.ok(
      f.requests
        .slice(before)
        .some(
          ({ key }) => key === `GET /api/identity/reservations/${ids.hold}`,
        ),
    );
    assert.ok(
      await f.page.evaluate((key) => sessionStorage.getItem(key), pointer),
    );
    assert.equal(await f.submissions(), 0);
  });
  assert.deepEqual(result.errors, []);
}
main()
  .catch((error) => {
    result.failure = error.stack;
    process.exitCode = 1;
  })
  .finally(async () => {
    if (browser) await browser.close();
    fs.writeFileSync(
      path.join(output, `${label}.json`),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result, null, 2));
  });
