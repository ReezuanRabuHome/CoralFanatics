/**
 * Order journeys (Phase 6): the orders list and its tabs, the order page (advance, cancel, refund, review), the
 * packing slip and the export, on iPad and phone; the customers list and page, and the Owner's PDPA tools (Task 3).
 * Task 5 adds its journeys to this file.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start
 *   DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 node tests/e2e/orders-journeys.cjs   (BROWSER=webkit for Safari's engine)
 *
 * Re-run e2e:setup before each run. The script adds its own paid orders first (`npm run e2e:setup -- --paid-orders`,
 * written straight to the test database in the state the HitPay webhook leaves them: no HitPay, fake or real, is
 * contacted) and reads the email outbox from DATABASE_URL, which must name the _test database. Exits non-zero if any
 * check fails.
 */
const { readFileSync, mkdirSync } = require("node:fs");
const { execSync } = require("node:child_process");
const ExcelJS = require("exceljs");
const playwright = require("playwright");
const { Client } = require("pg");
const { totp } = require("./lib/totp.cjs");
const { isNavigationAbortedFetch } = require("./lib/noise.cjs");
const { testDatabaseUrl } = require("./lib/checkout-env.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const BROWSER = process.env.BROWSER || "chromium";
const { password: PASSWORD, secrets } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));
const { devices } = playwright;

const results = [];
const pages = [];
const pageLogs = new Map();
async function check(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", `${name}: ${e.message.split("\n").slice(0, 8).join(" ⏎ ")}`]);
    // A picture of every open page (test-results/ is uploaded by CI on failure), and what each showed, for the log.
    mkdirSync("test-results", { recursive: true });
    for (const [i, p] of pages.entries()) {
      await p.screenshot({ path: `test-results/orders-${results.length}-${i}.png`, fullPage: true }).catch(() => {});
      const seen = await p
        .evaluate(() => ({
          text: (document.querySelector("main") || document.body).innerText.replace(/\s+/g, " ").slice(0, 800),
          alerts: [...document.querySelectorAll("[role=alert], [role=status]")].map((e) => e.textContent.trim()).filter(Boolean),
          hydrates: [...document.querySelectorAll("[data-hydrates]")].map((e) => e.getAttribute("data-ready") ?? "unset"),
        }))
        .catch((err) => ({ text: `(couldn't read the page: ${err.message})`, alerts: [], hydrates: [] }));
      const log = pageLogs.get(p) ?? { navs: [], console: [] };
      console.log(
        `--- page ${i} after "${name}": ${p.url()}\n  hydrates: [${seen.hydrates.join(",")}]\n  alerts: ${seen.alerts.join(" | ") || "(none)"}\n  navigations: ${
          log.navs.slice(-8).join(" ; ") || "(none)"
        }\n  console:${
          log.console
            .slice(-10)
            .map((c) => `\n    ${c}`)
            .join("") || " (none)"
        }\n  text: ${seen.text}`,
      );
    }
  }
}
/** The app's own price format (src/lib/money.ts formatPrice): 8500 → "S$85.00", 123400 → "S$1,234.00". */
const SGD = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 2 });
const price = (cents) => "S" + SGD.format(cents / 100);
/** Text as a literal inside a RegExp. */
const literal = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function freshCode(secret) {
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 3000) await new Promise((r) => setTimeout(r, left + 200));
  return totp(secret);
}

async function signIn(page, email) {
  await page.goto(BASE + "/admin/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (secrets[email]) {
    await page.waitForURL(/\/admin\/two-factor$/);
    await page.getByLabel("Code from your authenticator app").fill(await freshCode(secrets[email]));
    await page.getByRole("button", { name: "Verify" }).click();
  }
  await page.waitForURL(BASE + "/admin");
}

async function noSidewaysScroll(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow <= 0, `${label}: ${overflow}px wider than the screen`);
}

/** Opens a page and waits until React has taken over every client control on it (data-hydrates → data-ready). */
async function go(page, url) {
  try {
    await page.goto(url);
  } catch (e) {
    // A refresh after an action can land while this goto starts; ours is the one we want.
    if (!/interrupted by another navigation/.test(String(e))) throw e;
    await page.goto(url);
  }
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  await page.addStyleTag({ content: "html{scroll-behavior:auto !important}" });
}
/** Every client control on the page has hydrated. */
const settled = (page) => page.waitForFunction(() => [...document.querySelectorAll("[data-hydrates]")].every((e) => e.getAttribute("data-ready") === "true"));

/** The order numbers the list shows (the table on wide screens, the cards on a phone), top to bottom. */
const shownOrders = (page) =>
  page.evaluate(() => [...document.querySelectorAll("[data-order-number]")].filter((e) => e.checkVisibility()).map((e) => e.getAttribute("data-order-number")));

/** An order's row in the list as shown: the table row on wide screens, the card on a phone. */
const row = (page, n) => page.locator(`[data-order-number="${n}"]`).filter({ visible: true });

/** The status words on the order page. */
const statusOf = (page, which) => page.getByTestId(`${which}-status`).innerText();

/** Waits for the order page to show a fulfilment status (after the action's refresh lands). */
const waitForStatus = (page, which, words) => page.getByTestId(`${which}-status`).filter({ hasText: words }).waitFor();

/** Presses the one Advance button, confirms it in the dialog (optionally without the email), and waits for the new step. */
async function advance(page, buttonName, newStatus, { noEmail = false, expectEmailChoice } = {}) {
  await page.getByRole("button", { name: buttonName, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const choice = dialog.getByLabel("Don't email the customer");
  if (expectEmailChoice !== undefined) {
    expect((await choice.count()) === (expectEmailChoice ? 1 : 0), `"Don't email the customer" ${expectEmailChoice ? "missing" : "offered"} for ${buttonName}`);
    if (expectEmailChoice) expect(!(await choice.isChecked()), `"Don't email the customer" is ticked by default for ${buttonName}`);
  }
  if (noEmail) await choice.check();
  await dialog.getByRole("button", { name: buttonName, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await waitForStatus(page, "fulfilment", newStatus);
  await settled(page);
}

(async () => {
  const db = new Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  const emailsFor = async (template, number) =>
    (await db.query(`SELECT id FROM "EmailOutbox" WHERE template = $1 AND payload->>'number' = $2`, [template, number])).rowCount;

  // The journey orders, paid, scheduled today in Singapore (see createPaidOrders in scripts/e2e-setup.ts).
  const made = execSync("npm run -s e2e:setup -- --paid-orders", { env: { ...process.env, DATABASE_URL: testDatabaseUrl() }, encoding: "utf8" });
  const line = made.split("\n").find((l) => l.startsWith("PAID_ORDERS "));
  if (!line) throw new Error(`e2e:setup --paid-orders printed no order numbers:\n${made}`);
  const ORDERS = JSON.parse(line.slice("PAID_ORDERS ".length));

  const browser = await playwright[BROWSER].launch();
  const errors = [];
  const loadFailed = [];
  const strayLoadFailed = () => loadFailed.filter((l) => !l.navAt.some((n) => Math.abs(n - l.at) <= 1500)).map(() => "Load failed");
  const fresh = async (opts) => {
    const page = await (await browser.newContext(opts)).newPage();
    pages.push(page);
    const log = { navs: [], console: [] };
    pageLogs.set(page, log);
    const t0 = Date.now();
    const stamp = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`;
    page.on("framenavigated", (f) => f === page.mainFrame() && log.navs.length < 200 && log.navs.push(`${stamp()} ${f.url().replace(BASE, "")}`));
    page.on("console", (m) => log.console.length < 500 && log.console.push(`${stamp()} ${m.type()}: ${m.text().replace(/\s+/g, " ").slice(0, 300)}`));
    // Safari's engine logs a cancelled background prefetch as an access-control message, and a fetch cut short by a
    // navigation as "Load failed" (ignored only within 1.5 s of this page navigating): browser noise, not app errors.
    const benign = (t) => /401|403|404|429|Failed to load resource/.test(t) || /_rsc=.*due to access control checks/.test(t);
    const navAt = [];
    page.on("framenavigated", (f) => f === page.mainFrame() && navAt.push(Date.now()));
    page.on("pageerror", (e) =>
      e.message === "Load failed"
        ? loadFailed.push({ at: Date.now(), navAt })
        : !/_rsc=.*due to access control checks/.test(e.message) && errors.push(e.message),
    );
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      if (isNavigationAbortedFetch(m.text())) return void loadFailed.push({ at: Date.now(), navAt });
      if (!benign(m.text())) errors.push(m.text());
    });
    return page;
  };
  const ipad = devices["iPad Pro 11"];
  const phone = devices["iPhone 13"];

  const staff = await fresh(ipad);
  await signIn(staff, "staff@e2e.test");
  const owner = await fresh(ipad);
  await signIn(owner, "owner@e2e.test");

  await check("The Overview shows Needs attention", async () => {
    // What the Overview should count, read straight from the test database (today is the Singapore day).
    const open = "('UNFULFILLED','PREPARING','READY_FOR_COLLECTION','OUT_FOR_DELIVERY')";
    const {
      rows: [want],
    } = await db.query(`
      SELECT
        count(*) FILTER (WHERE status = 'CONFIRMED' AND "paymentStatus" IN ('PAID','PARTIALLY_REFUNDED') AND "fulfilmentStatus" IN ${open}
          AND "fulfilmentMethod" = 'COLLECTION' AND "scheduledDate" = (now() AT TIME ZONE 'Asia/Singapore')::date)::int AS collections,
        count(*) FILTER (WHERE status = 'CONFIRMED' AND "paymentStatus" IN ('PAID','PARTIALLY_REFUNDED') AND "fulfilmentStatus" IN ${open}
          AND "fulfilmentMethod" = 'DELIVERY' AND "scheduledDate" = (now() AT TIME ZONE 'Asia/Singapore')::date)::int AS deliveries,
        count(*) FILTER (WHERE "needsReview")::int AS review,
        count(*) FILTER (WHERE status = 'PENDING_PAYMENT' AND "createdAt" < (now() AT TIME ZONE 'UTC') - interval '10 minutes')::int AS awaiting
      FROM "Order"`);
    expect(want.collections >= 3 && want.deliveries >= 2 && want.review >= 1, `the journey orders aren't scheduled today: ${JSON.stringify(want)}`);
    await go(owner, BASE + "/admin");
    const line = (key) => owner.locator(`[data-attention="${key}"]`);
    const count = async (key) => Number(await line(key).getAttribute("data-count"));
    for (const [key, n] of [
      ["collections", want.collections],
      ["deliveries", want.deliveries],
      ["review", want.review],
      ["awaiting", want.awaiting],
    ])
      expect((await count(key)) === n, `${key}: the Overview says ${await count(key)}, the database ${n}`);
    expect((await line("collections").innerText()).startsWith(`${want.collections} collections to prepare today`), "the collections line doesn't say how many");
    await line("stock").waitFor();
    // The Owner sees the revenue cards; Staff never do.
    expect((await owner.locator("[data-revenue]").count()) > 0, "no revenue cards for the Owner");
    await go(staff, BASE + "/admin");
    expect((await staff.locator("[data-needs-attention]").count()) === 1, "no Needs attention for Staff");
    expect((await staff.locator("[data-revenue]").count()) === 0, "revenue on the Staff overview");
    // Each line opens its filtered list: today's collections, and the order that needs review.
    await line("collections").getByRole("link").click();
    await owner.waitForURL(/\/admin\/orders\?tab=collections-today$/);
    await settled(owner);
    const shown = await shownOrders(owner);
    expect(shown.length === want.collections && shown.includes(ORDERS.collection), `Today's collections lists ${shown.length}, not ${want.collections}`);
    await go(owner, BASE + "/admin");
    await line("review").getByRole("link").click();
    await owner.waitForURL(/\/admin\/orders\?tab=review$/);
    await settled(owner);
    expect((await shownOrders(owner)).includes(ORDERS.review), "the review order isn't in Needs review");
    await noSidewaysScroll(owner, "Overview on iPad");
  });

  await check("Tabs: Today's collections", async () => {
    await go(staff, BASE + "/admin/orders");
    await staff.getByRole("heading", { level: 1, name: "Orders" }).waitFor();
    // To fulfil is the default tab: every paid journey order is there.
    const toFulfil = await shownOrders(staff);
    for (const k of ["collection", "delivery", "cancel", "slip"]) expect(toFulfil.includes(ORDERS[k]), `${k} order ${ORDERS[k]} isn't in To fulfil`);
    await staff.getByRole("link", { name: /^Today's collections/ }).click();
    await staff.waitForURL(/tab=collections-today/);
    await row(staff, ORDERS.collection).waitFor();
    const collections = await shownOrders(staff);
    expect(collections.includes(ORDERS.collection) && collections.includes(ORDERS.cancel), `Today's collections shows ${collections.join(", ")}`);
    expect(!collections.includes(ORDERS.delivery) && !collections.includes(ORDERS.slip), `a delivery is in Today's collections: ${collections.join(", ")}`);
    const tab = staff.getByRole("link", { name: /^Today's collections/ });
    expect((await tab.getAttribute("aria-current")) === "page", "the Today's collections tab isn't marked current");
    expect((await tab.innerText()).includes(String(collections.length)), `the tab's count isn't ${collections.length}: ${await tab.innerText()}`);
    await staff.getByRole("link", { name: /^Today's deliveries/ }).click();
    await staff.waitForURL(/tab=deliveries-today/);
    await row(staff, ORDERS.delivery).waitFor();
    const deliveries = await shownOrders(staff);
    expect(!deliveries.includes(ORDERS.collection), `a collection is in Today's deliveries: ${deliveries.join(", ")}`);
    // Staff see the customer's name and phone, never the email (Deliverable 6 §10).
    const text = await staff.locator("main").innerText();
    expect(text.includes("Journey Receiver"), "the customer's name isn't shown");
    expect(!text.includes("@e2e.test"), "Staff see customer emails in the list");
    await noSidewaysScroll(staff, "orders list on iPad");
  });

  await check("Collections at Yishun today: the outlet view narrows the tab; the order lists what to move there", async () => {
    await go(staff, BASE + "/admin/orders?tab=collections-today");
    const view = staff.getByRole("navigation", { name: "Collections at an outlet" });
    await view.getByRole("link", { name: "Yishun" }).click();
    await staff.waitForURL(/tab=collections-today.*outlet=outlet_yishun/);
    await staff.getByRole("heading", { name: "Collections at Yishun today" }).waitFor();
    const shown = await shownOrders(staff);
    expect(shown.includes(ORDERS.collection) && !shown.includes(ORDERS.cancel), `Collections at Yishun today shows ${shown.join(", ")}`);
    await go(staff, `${BASE}/admin/orders/${ORDERS.collection}`);
    await staff.locator("[data-collect-from]").filter({ hasText: "Yishun" }).waitFor();
    const moves = await staff.locator("[data-moves] li > span:first-child").allInnerTexts();
    expect(
      moves.some((m) => /^Move CF-[A-Z]{3}-\d{4} from Changi Road \(Hexacube\) to Yishun$/.test(m.trim())),
      `moves: ${moves.join(" | ")}`,
    );
    // Staff tick the coral's move: it is crossed out on the order and gone from the packing slip's to-do.
    const coralMove = moves.map((m) => m.trim()).find((m) => /^Move CF-/.test(m));
    await staff.getByRole("button", { name: `Moved: ${coralMove}` }).click();
    await staff.locator('[data-move-done="true"]').filter({ hasText: coralMove }).waitFor();
    await staff.getByRole("link", { name: "Print packing slip" }).click();
    await staff.waitForURL(/\/packing-slip$/);
    await staff.locator("[data-moves]").filter({ hasText: "to Yishun" }).waitFor();
    expect(!(await staff.locator("[data-moves]").innerText()).includes(coralMove), "the packing slip still lists a move marked done");
    await noSidewaysScroll(staff, "order with moves on iPad");
  });

  await check("Export to Excel matches the list, without contact details for Staff", async () => {
    await go(staff, BASE + "/admin/orders?tab=all&sort=number&dir=desc");
    const shown = await shownOrders(staff);
    const [download] = await Promise.all([staff.waitForEvent("download"), staff.getByRole("link", { name: "Export to Excel" }).click()]);
    expect(/^coral-fanatics-orders-\d{4}-\d{2}-\d{2}\.xlsx$/.test(download.suggestedFilename()), `file name ${download.suggestedFilename()}`);
    mkdirSync("test-results", { recursive: true });
    const file = `test-results/${BROWSER}-orders-export.xlsx`;
    await download.saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.worksheets[0];
    const numbers = ws.getColumn(1).values.slice(2);
    expect(JSON.stringify(numbers) === JSON.stringify(shown), `sheet ${numbers.slice(0, 4)} vs screen ${shown.slice(0, 4)}`);
    const headers = ws.getRow(1).values.slice(1);
    expect(
      !headers.includes("Customer") && !headers.includes("Email") && !headers.includes("Phone"),
      `Staff's export has contact columns: ${headers.join(", ")}`,
    );
  });

  await check("Staff prepare and hand over a collection order on iPad; the email is queued", async () => {
    const n = ORDERS.collection;
    await go(staff, BASE + "/admin/orders");
    await row(staff, n).getByRole("link", { name: n }).click();
    await staff.waitForURL(new RegExp(`/admin/orders/${n}$`));
    await staff.getByRole("heading", { level: 1, name: n }).waitFor();
    await settled(staff);
    const text = await staff.locator("main").innerText();
    expect(text.includes("Journey Collector") && text.includes("+65 9123 4501"), "the customer's name and phone aren't shown");
    expect(!text.includes("journey-collection@e2e.test"), "Staff see the customer's email");
    expect((await staff.getByRole("button", { name: "Cancel order" }).count()) === 0, "Staff are offered Cancel on a paid order");
    expect((await staff.getByRole("button", { name: "Record refund" }).count()) === 0, "Staff are offered Record refund");
    expect(/Unfulfilled/.test(await statusOf(staff, "fulfilment")), "the order doesn't start Unfulfilled");
    expect(/Paid/.test(await statusOf(staff, "payment")), "the order isn't shown as paid");

    // One step at a time, each the only one offered. Preparing sends no email, so it offers no email choice.
    expect((await staff.getByRole("button", { name: "Mark ready for collection" }).count()) === 0, "a later step is offered before Preparing");
    await advance(staff, "Mark preparing", "Preparing", { expectEmailChoice: false });
    await advance(staff, "Mark ready for collection", "Ready for collection", { expectEmailChoice: true });
    await staff.getByRole("status").filter({ hasText: "The customer has been emailed." }).waitFor();
    expect((await emailsFor("ready-for-collection", n)) === 1, "no Ready for collection email was queued");
    await advance(staff, "Mark collected", "Collected", { expectEmailChoice: false });
    expect((await staff.getByRole("button", { name: /^Mark / }).count()) === 0, "a step is still offered after Collected");
    const timeline = await staff.getByRole("list", { name: "Timeline" }).innerText();
    for (const step of ["Preparing", "Ready for collection", "Collected"]) expect(timeline.includes(step), `the timeline doesn't show ${step}`);
    expect(timeline.includes("Test Staff"), "the timeline doesn't name who advanced the order");
    await noSidewaysScroll(staff, "order page on iPad");

    // Finished: off the To fulfil list.
    await go(staff, BASE + "/admin/orders");
    expect(!(await shownOrders(staff)).includes(n), `${n} is still in To fulfil after it was collected`);
  });

  await check("Delivery order: out for delivery, delivered", async () => {
    const n = ORDERS.delivery;
    await go(staff, `${BASE}/admin/orders/${n}`);
    await advance(staff, "Mark preparing", "Preparing");
    // "Don't email the customer": nothing is queued.
    await advance(staff, "Mark out for delivery", "Out for delivery", { expectEmailChoice: true, noEmail: true });
    await staff.getByRole("status").filter({ hasText: "The customer wasn't emailed." }).waitFor();
    expect((await emailsFor("out-for-delivery", n)) === 0, "an Out for delivery email was queued although the box was ticked");
    await advance(staff, "Mark delivered", "Delivered");
    expect((await staff.getByRole("button", { name: /^Mark / }).count()) === 0, "a step is still offered after Delivered");
  });

  await check("Owner cancels a paid order and records the refund", async () => {
    const n = ORDERS.cancel;
    const { rows } = await db.query(
      `SELECT i."specimenCode" AS code, i.quantity, i."variantId" AS variant, o."totalCents" AS total FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId" WHERE o.number = $1`,
      [n],
    );
    const coral = rows.find((r) => r.code);
    const counted = rows.find((r) => !r.code);
    const onHand = async () =>
      (await db.query(`SELECT SUM("onHand")::int AS "onHand" FROM "InventoryItem" WHERE "variantId" = $1`, [counted.variant])).rows[0].onHand;
    const before = await onHand();

    await go(owner, `${BASE}/admin/orders/${n}`);
    await owner.getByRole("button", { name: "Cancel order" }).click();
    const dialog = owner.getByRole("dialog");
    await dialog.waitFor();
    const coralGroup = dialog.getByRole("group", { name: new RegExp(coral.code) });
    const coralBox = coralGroup.getByLabel("Not returnable (died or handed over)");
    expect(!(await coralBox.isChecked()), "the coral starts marked not returnable");
    const keep = dialog.getByLabel("Keep off the shelf (already handed over)");
    expect((await keep.count()) === 1, `${await keep.count()} keep-off-the-shelf boxes for one counted line`);
    expect(!(await keep.isChecked()), "keep off the shelf is ticked on an order that wasn't handed over");
    // The reason is required.
    await dialog.getByRole("button", { name: "Cancel order" }).click();
    await dialog.getByText("Say why the order is cancelled.").waitFor();
    await coralBox.check();
    await dialog.getByLabel("Reason").fill("The coral died in the holding tank");
    await dialog.getByRole("button", { name: "Cancel order" }).click();
    await dialog.waitFor({ state: "detached" });
    await waitForStatus(owner, "fulfilment", "Cancelled");
    await settled(owner);
    // Prompted to record the refund straight away.
    await owner.getByRole("status").filter({ hasText: "Order cancelled." }).waitFor();
    const coralNow = (await db.query(`SELECT status::text, "unavailableReason"::text AS reason FROM "Specimen" WHERE code = $1`, [coral.code])).rows[0];
    expect(coralNow.status === "UNAVAILABLE" && coralNow.reason === "LOST", `the not-returnable coral is ${coralNow.status}/${coralNow.reason}`);
    expect((await onHand()) === before + counted.quantity, `stock went from ${before} to ${await onHand()}, not back by ${counted.quantity}`);
    // The refund still to make keeps the order in Needs review until it is recorded.
    await owner.getByRole("region", { name: "Needs review" }).getByText("Cancelled after payment: refund to record").waitFor();

    await owner.getByRole("status").getByRole("button", { name: "Record refund" }).click();
    const refund = owner.getByRole("dialog");
    await refund.waitFor();
    const max = price(rows[0].total);
    await refund.getByText(new RegExp(`Up to ${literal(max)}`)).waitFor();
    // The cap is what HitPay took and hasn't been refunded.
    await refund.getByText(/what HitPay took on this order/).waitFor();
    await refund.getByLabel("Amount (S$)").fill((rows[0].total / 100).toFixed(2));
    await refund.getByLabel("HitPay reference").fill("RF-E2E-1");
    await refund.getByRole("button", { name: "Record refund" }).click();
    await refund.waitFor({ state: "detached" });
    await waitForStatus(owner, "payment", "Refunded");
    await owner
      .getByRole("status")
      .filter({ hasText: `Refund of ${max} recorded.` })
      .waitFor();
    const paid = (await db.query(`SELECT p."refundedCents" FROM "Payment" p JOIN "Order" o ON o.id = p."orderId" WHERE o.number = $1`, [n])).rows[0];
    expect(paid.refundedCents === rows[0].total, `the payment shows ${paid.refundedCents} refunded`);
    expect((await owner.getByRole("list", { name: "Timeline" }).innerText()).includes(`Refund of ${max} recorded`), "the timeline doesn't show the refund");
    expect((await owner.getByRole("button", { name: "Record refund" }).count()) === 0, "Record refund is still offered with nothing left to refund");
    // Recording the whole refund settles the review.
    expect((await owner.getByRole("region", { name: "Needs review" }).count()) === 0, "the order is still in Needs review after the refund was recorded");
  });

  await check("A partial refund doesn't offer to cancel; refunding the rest of an open order does", async () => {
    const n = ORDERS.refund;
    const total = (await db.query(`SELECT "totalCents" FROM "Order" WHERE number = $1`, [n])).rows[0].totalCents;
    const part = Math.floor(total / 2 / 100) * 100;
    const recordRefund = async (cents) => {
      await owner.getByRole("button", { name: "Record refund" }).first().click();
      const dialog = owner.getByRole("dialog");
      await dialog.waitFor();
      await dialog.getByLabel("Amount (S$)").fill((cents / 100).toFixed(2));
      await dialog.getByRole("button", { name: "Record refund" }).click();
      await dialog.waitFor({ state: "detached" });
      await owner
        .getByRole("status")
        .filter({ hasText: `Refund of ${price(cents)} recorded.` })
        .waitFor();
      await settled(owner);
    };
    await go(owner, `${BASE}/admin/orders/${n}`);
    await recordRefund(part);
    await waitForStatus(owner, "payment", "Partially refunded");
    expect((await owner.getByRole("button", { name: "Cancel the order" }).count()) === 0, "a partial refund offers to cancel the order");
    // The rest: nothing is left to refund on an order still open, so cancelling it is offered.
    await recordRefund(total - part);
    await waitForStatus(owner, "payment", "Refunded");
    await owner.getByRole("status").getByRole("button", { name: "Cancel the order" }).click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByRole("heading", { name: `Cancel ${n}?` }).waitFor();
    // Keep order closes the dialog and leaves no message behind, even after a refused try.
    await dialog.getByRole("button", { name: "Cancel order" }).click();
    await dialog.getByText("Say why the order is cancelled.").waitFor();
    await dialog.getByRole("button", { name: "Keep order" }).click();
    await dialog.waitFor({ state: "detached" });
    expect((await owner.getByText("Say why the order is cancelled.").count()) === 0, "the dialog's error stayed on the page after Keep order");
    expect(/Unfulfilled/.test(await statusOf(owner, "fulfilment")), "the order changed although it was kept");
  });

  await check("Owner resolves Needs review: fulfil anyway", async () => {
    const n = ORDERS.review;
    await go(staff, `${BASE}/admin/orders/${n}`);
    await staff.getByRole("region", { name: "Needs review" }).getByText("Paid twice: check HitPay").waitFor();
    expect((await staff.getByRole("button", { name: "Fulfil anyway" }).count()) === 0, "Staff are offered to resolve a review");
    expect((await staff.getByRole("button", { name: "Mark preparing" }).count()) === 0, "an order that needs review can be advanced");
    await go(owner, `${BASE}/admin/orders/${n}`);
    const panel = owner.getByRole("region", { name: "Needs review" });
    await panel.getByText("Paid twice: check HitPay").waitFor();
    // Each choice says what it does.
    for (const words of ["You refunded all of it.", "You kept the money. Clears the flag so the order can be prepared."])
      expect((await panel.getByText(words, { exact: false }).count()) === 1, `the review panel doesn't explain: ${words}`);
    await panel.getByRole("button", { name: "Fulfil anyway" }).click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByRole("button", { name: "Fulfil anyway" }).click();
    await dialog.getByText("Add a note saying what was decided.").waitFor();
    await dialog.getByLabel("Note").fill("Second charge refunded in HitPay already");
    await dialog.getByRole("button", { name: "Fulfil anyway" }).click();
    await dialog.waitFor({ state: "detached" });
    await owner.getByRole("button", { name: "Mark preparing" }).waitFor();
    expect((await owner.getByRole("region", { name: "Needs review" }).count()) === 0, "the review panel is still there");
  });

  await check("Packing slip shows items without prices", async () => {
    const n = ORDERS.slip;
    await go(staff, `${BASE}/admin/orders/${n}`);
    // Staff deliver: they see the delivery address, but never the customer's email.
    const page = await staff.locator("main").innerText();
    expect(page.includes("10 Bayfront Avenue") && page.includes("Singapore 018956"), "Staff don't see the delivery address on the order page");
    expect(!page.includes("@e2e.test"), "Staff see the customer's email on the order page");
    await staff.getByRole("link", { name: "Print packing slip" }).click();
    await staff.waitForURL(new RegExp(`/admin/orders/${n}/packing-slip$`));
    await settled(staff);
    const slip = staff.locator("main");
    const text = await slip.innerText();
    for (const want of ["Coral Fanatics", n, "Journey Packer", "+65 9123 4504", "Delivery", "10 Bayfront Avenue", "#12-34", "Singapore 018956"])
      expect(text.includes(want), `the slip doesn't show ${want}`);
    expect(!text.includes("@e2e.test"), "the slip shows the customer's email");
    expect(!/S\$|\$\d/.test(text), "the slip shows a price");
    const { rows } = await db.query(
      `SELECT i."specimenCode" AS code, i."productName" AS name, i.quantity FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId" WHERE o.number = $1`,
      [n],
    );
    const code = rows.find((r) => r.code).code;
    const id = staff.getByText(code, { exact: true });
    const font = await id.evaluate((e) => getComputedStyle(e).fontFamily);
    expect(/Plex Mono/i.test(font), `the coral ID is in ${font}`);
    expect((await staff.getByRole("checkbox").count()) === rows.length, `${await staff.getByRole("checkbox").count()} tick boxes for ${rows.length} lines`);
    for (const r of rows) {
      const line = staff.locator("tbody tr").filter({ hasText: r.code ?? r.name });
      expect((await line.count()) === 1, `${await line.count()} slip rows for ${r.code ?? r.name}`);
      const qty = (await line.locator("td").last().innerText()).trim();
      expect(qty === String(r.quantity), `${r.code ?? r.name} shows quantity ${qty}, not ${r.quantity}`);
    }
    await staff.getByRole("button", { name: "Print" }).waitFor();
    // Printed: white paper, black text, no admin menus or buttons.
    await staff.emulateMedia({ media: "print" });
    try {
      const printed = await staff.evaluate(() => ({
        bg: getComputedStyle(document.querySelector("[data-admin-shell]")).backgroundColor,
        main: getComputedStyle(document.querySelector("main")).color,
        nav: [...document.querySelectorAll("aside, header, nav")].filter((e) => !e.closest("main") && e.checkVisibility()).length,
        print: [...document.querySelectorAll("button")].filter((e) => e.checkVisibility() && e.textContent.trim() === "Print").length,
      }));
      expect(printed.bg === "rgb(255, 255, 255)", `printed background is ${printed.bg}`);
      expect(printed.main === "rgb(0, 0, 0)", `printed text is ${printed.main}`);
      expect(printed.nav === 0, `${printed.nav} menus still show when printed`);
      expect(printed.print === 0, "the Print button shows when printed");
    } finally {
      await staff.emulateMedia({ media: "screen" });
    }
  });

  // ── Customers and the PDPA tools (Task 3) ──
  /** A customer's row in the list as shown (the table row on wide screens, the card on a phone and iPad). */
  const customerRow = (page, name) => page.locator("[data-customer-id]").filter({ visible: true }).filter({ hasText: name });
  /** Opens a customer's page from the list, found by name. */
  async function openCustomer(page, name) {
    await go(page, `${BASE}/admin/customers?q=${encodeURIComponent(name)}`);
    await customerRow(page, name).getByRole("link", { name }).click();
    await page.waitForURL(/\/admin\/customers\/[^/?]+$/);
    await page.getByRole("heading", { level: 1, name }).waitFor();
    await settled(page);
  }

  await check("Customers: Staff see name and phone only", async () => {
    await go(staff, BASE + "/admin/customers");
    await staff.getByRole("heading", { level: 1, name: "Customers" }).waitFor();
    const list = await staff.locator("main").innerText();
    expect(list.includes("Journey Packer") && list.includes("+65 9123 4504"), "the list doesn't show the customer's name and phone");
    expect(!list.includes("@e2e.test"), "Staff see customer emails in the list");
    expect((await staff.getByRole("link", { name: "Export to Excel" }).count()) === 0, "Staff are offered the customer export");
    await noSidewaysScroll(staff, "customers list on iPad");
    await openCustomer(staff, "Journey Packer");
    const text = await staff.locator("main").innerText();
    expect(!text.includes("@e2e.test"), "Staff see the customer's email on their page");
    expect(!text.includes("10 Bayfront Avenue"), "Staff see the customer's addresses on their page");
    expect((await staff.getByRole("region", { name: "Privacy (PDPA)" }).count()) === 0, "Staff are offered the PDPA tools");
    expect((await staff.getByRole("button", { name: "Anonymise" }).count()) === 0, "Staff are offered Anonymise");
    // Their orders link to the order page.
    await staff.getByRole("list", { name: "Orders" }).getByRole("link", { name: ORDERS.slip }).click();
    await staff.waitForURL(new RegExp(`/admin/orders/${ORDERS.slip}$`));
  });

  await check("Owner anonymises a customer after typing their email", async () => {
    // A customer with an open order: refused, in plain words.
    await openCustomer(owner, "Journey Packer");
    const pdpa = owner.getByRole("region", { name: "Privacy (PDPA)" });
    await pdpa.getByText("One order is still open.", { exact: false }).waitFor();
    await pdpa.getByRole("button", { name: "Anonymise" }).click();
    let dialog = owner.getByRole("dialog");
    await dialog.getByLabel("Type their email to confirm").fill("journey-slip@e2e.test");
    await dialog.getByRole("button", { name: "Anonymise customer" }).click();
    await dialog.getByText("Wait until open orders are finished or cancelled.").waitFor();
    await dialog.getByRole("button", { name: "Keep customer" }).click();
    await dialog.waitFor({ state: "detached" });
    const packer = (await db.query(`SELECT "contactName" FROM "Order" WHERE number = $1`, [ORDERS.slip])).rows[0];
    expect(packer.contactName === "Journey Packer", `the refused customer's order now names ${packer.contactName}`);

    // A customer whose order is finished: export their data, then anonymise.
    const n = ORDERS.leaver;
    await openCustomer(owner, "Journey Leaver");
    const id = owner.url().split("/").pop();
    const [download] = await Promise.all([owner.waitForEvent("download"), owner.getByRole("link", { name: "Export data" }).click()]);
    expect(
      download.suggestedFilename() === `coral-fanatics-customer-${id}-${new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)}.json`,
      `file name ${download.suggestedFilename()}`,
    );
    mkdirSync("test-results", { recursive: true });
    const file = `test-results/${BROWSER}-customer-data.json`;
    await download.saveAs(file);
    const raw = readFileSync(file, "utf8");
    const data = JSON.parse(raw);
    expect(data.customer.email === "journey-leaver@e2e.test" && data.orders.map((o) => o.number).join() === n, "the export isn't this customer's");
    const others = [...new Set(raw.match(/[a-z0-9.-]+@e2e\.test/g))].filter((e) => e !== "journey-leaver@e2e.test");
    expect(others.length === 0, `the export names other people: ${others.join(", ")}`);
    // An email still waiting to go: anonymise cancels it.
    const queued = (
      await db.query(`INSERT INTO "EmailOutbox" (id, "to", template, payload) VALUES ($1, $2, 'order-cancelled', $3) RETURNING id`, [
        `e2e-${Date.now()}`,
        "journey-leaver@e2e.test",
        JSON.stringify({ number: n, customer: { name: "Journey Leaver", email: "journey-leaver@e2e.test" } }),
      ])
    ).rows[0].id;

    await owner.getByRole("region", { name: "Privacy (PDPA)" }).getByRole("button", { name: "Anonymise" }).click();
    dialog = owner.getByRole("dialog");
    await dialog.getByText("This can't be undone.", { exact: false }).waitFor();
    await dialog.getByText("Their orders, with the items, amounts, payments", { exact: false }).waitFor();
    // The one red button on the screen: navy text on red, not gold.
    const confirm = dialog.getByRole("button", { name: "Anonymise customer" });
    const colours = await confirm.evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color]);
    expect(colours[0] === "rgb(255, 107, 107)", `the Anonymise customer button is ${colours[0]}`);
    const email = dialog.getByLabel("Type their email to confirm");
    await email.fill("journey-leaver@e2e.tes");
    await confirm.click();
    await dialog.getByText("Type the customer's email exactly as it is shown.").waitFor();
    await email.fill("Journey-Leaver@E2E.test");
    await confirm.click();
    await dialog.waitFor({ state: "detached" });
    await owner.getByRole("heading", { level: 1, name: "Anonymised customer" }).waitFor();
    await owner.getByRole("status").filter({ hasText: "Customer anonymised." }).waitFor();
    await settled(owner);
    const page = await owner.locator("main").innerText();
    expect(!page.includes("Journey Leaver") && !page.includes("journey-leaver@e2e.test") && !page.includes("9123 4507"), "the page still shows personal data");
    expect((await owner.getByRole("button", { name: "Anonymise" }).count()) === 0, "Anonymise is still offered");
    await noSidewaysScroll(owner, "anonymised customer on iPad");

    const order = (await db.query(`SELECT "contactName", "contactEmail", "contactPhone", "totalCents" FROM "Order" WHERE number = $1`, [n])).rows[0];
    expect(
      order.contactName === "Anonymised customer" && order.contactEmail === `anon-${id}@invalid` && order.contactPhone === null,
      `the order still holds ${JSON.stringify(order)}`,
    );
    expect(order.totalCents > 0, "the order's money is gone");
    const mail = (await db.query(`SELECT status::text, "to", payload FROM "EmailOutbox" WHERE id = $1`, [queued])).rows[0];
    expect(
      mail.status === "CANCELLED" && mail.to === "anonymised" && JSON.stringify(mail.payload) === JSON.stringify({ number: n }),
      `the queued email is ${JSON.stringify(mail)}`,
    );

    // Still in the list, with the order count.
    await go(owner, `${BASE}/admin/customers?q=${encodeURIComponent("Anonymised customer")}`);
    const row = owner.locator(`[data-customer-id="${id}"]`).filter({ visible: true });
    expect((await row.innerText()).includes("Anonymised customer"), "the anonymised customer isn't in the list");
  });

  await check("Phone: no sideways scroll", async () => {
    const p = await fresh(phone);
    await signIn(p, "staff@e2e.test");
    await go(p, BASE + "/admin");
    await noSidewaysScroll(p, "Overview on a phone");
    await go(p, BASE + "/admin/orders");
    expect((await shownOrders(p)).includes(ORDERS.slip), "the phone list doesn't show the order");
    await noSidewaysScroll(p, "orders list on a phone");
    await go(p, `${BASE}/admin/orders/${ORDERS.slip}`);
    const vw = p.viewportSize().width;
    const button = p.getByRole("button", { name: "Mark preparing", exact: true });
    const bb = await button.boundingBox();
    expect(bb && bb.height >= 44 && bb.x >= 0 && bb.x + bb.width <= vw + 0.5, `Mark preparing is ${JSON.stringify(bb)} on a ${vw}px screen`);
    await noSidewaysScroll(p, "order page on a phone");
    await button.click();
    const box = await p.getByRole("dialog").boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= vw + 0.5, `the advance dialog is ${box && box.x}..${box && box.x + box.width} on a ${vw}px screen`);
    await p.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await go(p, `${BASE}/admin/orders/${ORDERS.slip}/packing-slip`);
    await noSidewaysScroll(p, "packing slip on a phone");
    await go(p, BASE + "/admin/customers");
    expect((await customerRow(p, "Journey Packer").count()) === 1, "the phone list doesn't show the customer");
    await noSidewaysScroll(p, "customers list on a phone");
    await openCustomer(p, "Journey Packer");
    await noSidewaysScroll(p, "customer page on a phone");
  });

  await check("No JavaScript errors", async () => {
    const all = [...errors, ...strayLoadFailed()];
    expect(all.length === 0, all.slice(0, 3).join(" | "));
  });

  await browser.close();
  await db.end();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed (${BROWSER})`);
  process.exit(failed ? 1 : 0);
})();
