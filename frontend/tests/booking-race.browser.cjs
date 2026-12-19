/*
 * Plain Playwright regression; no backend, Docker, installs or real credentials.
 * Requires a separately started MOCK frontend on 127.0.0.1:3001.
 * Run from the repository root:
 *   node frontend/tests/booking-race.browser.cjs --label RED
 *   node frontend/tests/booking-race.browser.cjs --label GREEN
 * Optional: --base-url http://127.0.0.1:3001 --output-dir <artifact folder>
 *           --manifest-file <isolated-server manifest.json>
 * Default artifacts: OS Temp/lamu-unified-cancel/synthetic-booking-race/booking-race-{RED|GREEN}.*
 * Uses the installed Microsoft Edge; no Playwright browser download required.
 * Exit 1 with AssertionError is the expected RED, exit 0 is GREEN.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}
const repo = path.resolve(option("repo", path.join(__dirname, "../..")));
const frontendRequire = createRequire(path.join(repo, "frontend/package.json"));
const { chromium, expect } = frontendRequire("@playwright/test");
const base = new URL(option("base-url", "http://127.0.0.1:3001"));
assert.equal(base.hostname, "127.0.0.1", "Use only a local mock frontend");
const label = option("label", "RED");
assert.ok(/^[A-Za-z0-9_-]+$/.test(label));
const output = path.resolve(
  option(
    "output-dir",
    path.join(os.tmpdir(), "lamu-unified-cancel/synthetic-booking-race"),
  ),
);
fs.mkdirSync(output, { recursive: true });
const stem = path.join(output, `booking-race-${label}`);
const lines = [];
const log = (message) => {
  lines.push(message);
  console.log(message);
};
const ids = {
  event: "10000000-0000-4000-8000-000000000001",
  paid: "20000000-0000-4000-8000-000000000001",
  free: "20000000-0000-4000-8000-000000000002",
  hold: "30000000-0000-4000-8000-000000000001",
  ticketA: "40000000-0000-4000-8000-000000000001",
  ticketB: "40000000-0000-4000-8000-000000000002",
};
const slug = "booking-race-fixture";
const codeA = "RACE-OLD-A";
const codeB = "RACE-FREE-B";
const profile = {
  id: "50000000-0000-4000-8000-000000000001",
  email: "booking-race@example.invalid",
  display_name: "Synthetic Race Tester",
  memberships: [],
};
const starts = "2099-01-01T12:00:00Z";
const ends = "2099-01-01T14:00:00Z";
const availability = [
  { ticket_type_id: ids.paid, name: "Race paid", price: "25000.00" },
  { ticket_type_id: ids.free, name: "Race free", price: "0.00" },
].map((item) => ({
  ...item,
  currency: "VND",
  capacity: 50,
  sold: 0,
  reserved: 0,
  available: 50,
  sales_open: true,
  sales_start: "2020-01-01T00:00:00Z",
  sales_end: starts,
  status: "ACTIVE",
}));
const composition = {
  event: {
    id: ids.event,
    slug,
    title: "Booking race fixture",
    description: "Synthetic local regression",
    starts_at: starts,
    ends_at: ends,
    timezone: "Asia/Ho_Chi_Minh",
    venue: { name: "Fixture venue", address: "Local only" },
    status: "PUBLISHED",
    organization_id: "60000000-0000-4000-8000-000000000001",
  },
  organization: { name: "Fixture organizer", slug: "fixture-organizer" },
  availability,
  degraded: false,
  degraded_sources: [],
};
const issued = (which) => ({
  ticket_id: which === "A" ? ids.ticketA : ids.ticketB,
  code: which === "A" ? codeA : codeB,
  ticket_type_name: which === "A" ? "Race paid" : "Race free",
  status: "ISSUED",
});
const mineA = [
  {
    ...issued("A"),
    event_id: ids.event,
    event_title: composition.event.title,
    event_slug: slug,
    event_starts_at: starts,
    event_status: "PUBLISHED",
    checked_in_at: null,
  },
];
const result = {
  synthetic: true,
  evidenceKind: "controlled local API fixtures; not provider evidence",
  label,
  status: "PREPARING",
  apiRequests: [],
  pageErrors: [],
  steps: [],
  sourceSha256: null,
};
let browser, context, page;
const pendingTickets = [];
const unknownApi = [];

async function main() {
  const hook = path.join(
    repo,
    "frontend/src/features/event-detail/useEventBooking.ts",
  );
  result.sourceSha256 = createHash("sha256")
    .update(fs.readFileSync(hook))
    .digest("hex");
  const manifestFile = option("manifest-file", null);
  if (manifestFile) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    assert.equal(
      manifest.stagedHookSha256,
      result.sourceSha256,
      "The supplied manifest hook hash does not match the repository source",
    );
    result.stagedHookSha256 = manifest.stagedHookSha256;
  }
  browser = await chromium.launch({
    headless: true,
    executablePath:
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  });
  context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1100 },
  });
  await context.tracing.start({ screenshots: true, snapshots: true });
  await context.addInitScript(
    ({ profile, slug }) => {
      // Write synthetic fixtures only into a new browser context; never read user credentials.
      localStorage.setItem(
        "lamu.session.v2.mock",
        JSON.stringify({
          version: 2,
          generation: "booking-race-generation",
          access: "synthetic-access-not-a-real-token",
          refresh: null,
          profile,
        }),
      );
      sessionStorage.setItem(`luma.cart.${slug}`, "{}");
    },
    { profile, slug },
  );
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => result.pageErrors.push(error.message));
  let reserveCount = 0;
  const fulfill = (route, body, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      headers: { "X-Request-Id": "synthetic-booking-race" },
      body: JSON.stringify(body),
    });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base.origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const key = `${request.method()} ${url.pathname}`;
    result.apiRequests.push(key);
    if (key === `GET /api/public/events/${slug}/details`)
      return fulfill(route, composition);
    if (key === "GET /api/users/me") return fulfill(route, profile);
    if (key === "GET /api/users/me/notifications")
      return fulfill(route, { items: [], total: 0, unread: 0 });
    if (key === `POST /api/events/${ids.event}/reservations`) {
      reserveCount++;
      const body = request.postDataJSON();
      if (reserveCount === 1) {
        assert.deepEqual(body.items, [
          { ticket_type_id: ids.paid, quantity: 1 },
        ]);
        return fulfill(route, {
          reservation_id: ids.hold,
          status: "HELD",
          expires_at: "2099-01-01T00:00:00Z",
          total_amount: "25000.00",
          currency: "VND",
        });
      }
      assert.equal(reserveCount, 2, "No duplicate free reservation");
      assert.deepEqual(body.items, [{ ticket_type_id: ids.free, quantity: 1 }]);
      return fulfill(route, {
        registration_id: "70000000-0000-4000-8000-000000000001",
        tickets: [issued("B")],
      });
    }
    if (key === `GET /api/reservations/${ids.hold}`)
      return fulfill(route, {
        status: "CONFIRMED",
        expires_at: "2099-01-01T00:00:00Z",
        total_amount: "25000.00",
        payment_status: "SUCCEEDED",
        items: [
          {
            ticket_type_id: ids.paid,
            name: "Race paid",
            quantity: 1,
            unit_price: "25000.00",
          },
        ],
      });
    if (key === `DELETE /api/reservations/${ids.hold}`)
      return fulfill(
        route,
        {
          error: {
            code: "CONFLICT",
            message: "Synthetic confirmed reservation",
            request_id: "synthetic-booking-race",
          },
        },
        409,
      );
    if (key === "GET /api/users/me/tickets") {
      await new Promise((resolve) => pendingTickets.push({ route, resolve }));
      return;
    }
    unknownApi.push(key);
    return fulfill(
      route,
      {
        error: {
          code: "NOT_FOUND",
          message: "Unexpected fixture route",
          request_id: "synthetic-booking-race",
        },
      },
      404,
    );
  });
  const step = (message) => {
    result.steps.push(message);
    log(message);
  };
  await page.goto(`${base.origin}/events/${slug}`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await page.evaluate(() => {
    const label = document.createElement("div");
    label.textContent =
      "SYNTHETIC REGRESSION — LOCAL API FIXTURES — NOT PROVIDER EVIDENCE";
    label.style.cssText =
      "position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#24164b;color:white;padding:8px;text-align:center;font:12px monospace;pointer-events:none";
    document.body.appendChild(label);
  });
  await expect(
    page.getByRole("heading", { name: composition.event.title, exact: true }),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: "Race paid", exact: true }).check();
  await page.getByRole("button", { name: "Giữ chỗ", exact: true }).click();
  await expect.poll(() => pendingTickets.length).toBe(1);
  step("Polling CONFIRMED A is awaiting old ticket collection #0");
  await page.getByRole("button", { name: "Hủy giữ chỗ", exact: true }).click();
  await expect.poll(() => pendingTickets.length).toBe(2);
  step(
    "Mock DELETE 409 CONFLICT rechecked CONFIRMED A; collection #1 is also pending",
  );

  async function release(index) {
    const responsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/users/me/tickets",
    );
    const pending = pendingTickets[index];
    await fulfill(pending.route, mineA);
    pending.resolve();
    const response = await responsePromise;
    await response.finished();
  }
  await release(1); // Complete cancellation's recheck first, releasing its submitting state.
  await expect(page.getByText(codeA, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Race free", exact: true }),
  ).toBeEnabled();
  step(
    "First old response showed success A; the polling collection remains pending",
  );
  await page.getByRole("checkbox", { name: "Race free", exact: true }).check();
  await page.getByRole("button", { name: "Giữ chỗ", exact: true }).click();
  await expect(page.getByText(codeB, { exact: true })).toBeVisible();
  await expect(page.getByText(codeA, { exact: true })).toHaveCount(0);
  step("Free reservation B completed and ticket B is visible");
  await page.screenshot({ path: `${stem}-before-late-A.png`, fullPage: true });
  await release(0);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.waitForTimeout(300); // Bounded React reconciliation window after the fulfilled response.
  step("Released the second old-A response; asserting B was preserved");
  assert.equal(reserveCount, 2);
  assert.deepEqual(
    unknownApi,
    [],
    "All API traffic must stay inside the synthetic fixture",
  );
  assert.deepEqual(result.pageErrors, []);
  result.fixtureCompleted = true;
  result.observedTicketCodes = await page
    .locator(".print-area .mono")
    .allTextContents();
  assert.equal(
    await page.getByText(codeB, { exact: true }).count(),
    1,
    "Late old-A ticket collection must not overwrite free booking B",
  );
  assert.equal(
    await page.getByText(codeA, { exact: true }).count(),
    0,
    "Old A must not resurrect after free B success",
  );
  result.status = "PASS";
}

main()
  .catch((error) => {
    result.status = "FAIL";
    result.assertionFailure = error.code === "ERR_ASSERTION";
    result.error = {
      name: error.name,
      code: error.code,
      message: error.message,
      stack: error.stack,
    };
    log(error.stack ?? String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (page && !page.isClosed())
      await page
        .screenshot({ path: `${stem}-final.png`, fullPage: true })
        .catch((error) => log(`Screenshot: ${error.message}`));
    if (context) {
      for (const pending of pendingTickets) pending.resolve();
      await context.tracing
        .stop({ path: `${stem}-trace.zip` })
        .catch((error) => log(`Trace: ${error.message}`));
      await context.close();
    }
    if (browser) await browser.close();
    result.browserClosed = browser ? !browser.isConnected() : true;
    fs.writeFileSync(`${stem}.log`, `${lines.join("\n")}\n`);
    fs.writeFileSync(`${stem}.json`, JSON.stringify(result, null, 2));
    console.log(`Artifacts: ${stem}.{log,json} and screenshots/trace`);
  });
