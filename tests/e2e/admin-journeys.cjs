/**
 * Admin journey checks: sign-in, two-factor, roles and Users & roles, from a staff member's point of view.
 *
 * Needs a server on the TEST database, prepared first:
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start
 *   BASE_URL=http://localhost:3000 node tests/e2e/admin-journeys.cjs
 * Re-run e2e:setup before each run (journeys change users). BROWSER=webkit runs it in Safari's engine.
 * Exits non-zero if any check fails.
 */
const { readFileSync } = require("node:fs");
const { execSync } = require("node:child_process");
const playwright = require("playwright");
const { devices } = playwright;
const BROWSER = process.env.BROWSER || "chromium";
const { totp } = require("./lib/totp.cjs");
const { isNavigationAbortedFetch } = require("./lib/noise.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const { password: PASSWORD, secrets } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", `${name}: ${e.message.split("\n")[0]}`]);
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** Waits for the next 30-second TOTP window if the current one is about to roll over. */
async function freshCode(secret) {
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 3000) await new Promise((r) => setTimeout(r, left + 200));
  return totp(secret);
}

async function signIn(page, email, { code } = {}) {
  await page.goto(BASE + "/admin/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (code) {
    await page.waitForURL(/\/admin\/two-factor$/);
    await page.getByLabel("Code from your authenticator app").fill(await freshCode(code));
    await page.getByRole("button", { name: "Verify" }).click();
  }
}

(async () => {
  const browser = await playwright[BROWSER].launch();
  const errors = [];
  const loadFailed = [];
  const strayLoadFailed = () => loadFailed.filter((l) => !l.navAt.some((n) => Math.abs(n - l.at) <= 1500)).map(() => "Load failed");
  const fresh = async (opts = {}) => {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    // Safari's engine logs "… ?_rsc=… due to access control checks" when Next.js cancels a background
    // prefetch because the page navigated first. That is browser noise, not an app error.
    const benign = (t) => /401|403|429|Failed to load resource/.test(t) || /_rsc=.*due to access control checks/.test(t);
    // WebKit words "a fetch was cut short because the page navigated" as a plain "Load failed". That is only
    // ignored when this page navigated within 1.5 s of it (before or after); a "Load failed" with no navigation
    // near it is a real failed request and still fails the final check.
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

  await check("Signed-out visitor to /admin is sent to sign-in", async () => {
    const p = await fresh();
    await p.goto(BASE + "/admin/orders");
    await p.waitForURL(/\/admin\/sign-in/);
    expect(await p.getByRole("heading", { level: 1, name: "Sign in to the admin" }).isVisible(), "sign-in heading missing");
  });

  await check("Sign-in page basics: one h1, labelled fields, visible focus", async () => {
    const p = await fresh();
    await p.goto(BASE + "/admin/sign-in");
    expect((await p.locator("h1").count()) === 1, "expected exactly one h1");
    await p.getByLabel("Email").waitFor();
    await p.getByLabel("Password").waitFor();
    await p.keyboard.press("Tab");
    await p.keyboard.press("Tab");
    const outline = await p.evaluate(() => getComputedStyle(document.activeElement).outlineStyle + getComputedStyle(document.activeElement).boxShadow);
    expect(outline !== "nonenone", `no visible focus style (${outline})`);
  });

  await check("A wrong password shows a plain error", async () => {
    const p = await fresh();
    await p.goto(BASE + "/admin/sign-in");
    await p.getByLabel("Email").fill("staff2@e2e.test");
    await p.getByLabel("Password").fill("not-the-password-1");
    await p.getByRole("button", { name: "Sign in" }).click();
    const alert = p.locator("form").getByRole("alert");
    await alert.waitFor();
    expect(/email or password/i.test(await alert.innerText()), `unexpected error text: ${await alert.innerText()}`);
  });

  let staffPage;
  await check("Staff signs in and lands on the admin", async () => {
    staffPage = await fresh();
    await signIn(staffPage, "staff@e2e.test");
    await staffPage.waitForURL(BASE + "/admin");
    expect(await staffPage.getByRole("heading", { level: 1 }).first().isVisible(), "overview heading missing");
    expect(await staffPage.getByText("Test Staff").first().isVisible(), "signed-in name missing from the shell");
  });

  await check("Admin pages sit on the Deep sea navy background", async () => {
    const bg = await staffPage.evaluate(() => getComputedStyle(document.querySelector("[data-admin-shell]")).backgroundColor);
    expect(/rgb\(10, 23, 51\)|#0a1733/i.test(bg), `background is ${bg}`);
  });

  await check("Owner signs in with a two-factor code", async () => {
    const p = await fresh();
    await signIn(p, "owner@e2e.test", { code: secrets["owner@e2e.test"] });
    await p.waitForURL(BASE + "/admin");
    expect(await p.getByText("Test Owner").first().isVisible(), "owner name missing");
  });

  await check("Owner without two-factor is sent to setup, saves 10 backup codes, then reaches the admin", async () => {
    const p = await fresh();
    await signIn(p, "newowner@e2e.test");
    await p.waitForURL(/\/admin\/two-factor\/setup/);
    await p.getByLabel("Password").fill(PASSWORD);
    await p.getByRole("button", { name: "Continue" }).click();
    const secret = (await p.getByTestId("totp-secret").innerText()).replace(/\s/g, "");
    expect(await p.getByRole("img", { name: /QR code/ }).isVisible(), "QR code missing");
    await p.getByLabel("Code from your authenticator app").fill(await freshCode(secret));
    await p.getByRole("button", { name: "Turn on two-factor login" }).click();
    const codes = p.getByTestId("backup-codes").locator("li");
    await codes.first().waitFor();
    expect((await codes.count()) === 10, `expected 10 backup codes, got ${await codes.count()}`);
    await p.getByRole("button", { name: "I've saved these codes" }).click();
    await p.waitForURL(BASE + "/admin");
  });

  await check("Sign-out ends the session", async () => {
    const p = await fresh();
    await signIn(p, "staff2@e2e.test");
    await p.waitForURL(BASE + "/admin");
    await p.getByRole("button", { name: "Sign out" }).first().click();
    await p.waitForURL(/\/admin\/sign-in/);
    await p.goto(BASE + "/admin");
    await p.waitForURL(/\/admin\/sign-in/);
  });

  await check("Security headers are sent on admin pages", async () => {
    const p = await fresh();
    const res = await p.goto(BASE + "/admin/sign-in");
    const h = res.headers();
    expect(/frame-ancestors 'none'/.test(h["content-security-policy"] || ""), "CSP missing");
    expect(h["x-frame-options"] === "DENY", "X-Frame-Options missing");
    expect(/noindex/.test(h["x-robots-tag"] || ""), "noindex missing");
  });

  // ── Roles on the Overview (Phase 6 Task 5: real data) ──
  await check("Staff overview has no revenue figures in the page at all", async () => {
    await staffPage.goto(BASE + "/admin");
    await staffPage.locator("[data-needs-attention]").waitFor();
    expect((await staffPage.locator("[data-revenue]").count()) === 0, "revenue elements present for staff");
    const html = await staffPage.content();
    for (const words of ["Sales today", "Sales, last 7 days", "Sales, last 30 days", "Sales, last 14 days", "S$"])
      expect(!html.includes(words), `"${words}" in the staff HTML`);
    expect(!/sample data/i.test(html), "the overview still says sample data");
  });

  await check("Staff don't see Reports or Users & roles in the menu", async () => {
    const nav = staffPage.getByRole("navigation", { name: "Admin" });
    expect((await nav.getByRole("link", { name: "Reports" }).count()) === 0, "Reports link shown to staff");
    expect((await nav.getByRole("link", { name: "Users & roles" }).count()) === 0, "Users & roles link shown to staff");
    expect((await nav.getByRole("link", { name: "Orders" }).count()) === 1, "Orders link missing for staff");
  });

  await check("Staff can't open Settings", async () => {
    const nav = staffPage.getByRole("navigation", { name: "Admin" });
    await staffPage.goto(BASE + "/admin");
    for (const name of ["Settings", "Audit log", "System"])
      expect((await nav.getByRole("link", { name, exact: true }).count()) === 0, `${name} link shown to staff`);
    for (const path of ["/admin/reports", "/admin/settings", "/admin/settings/audit", "/admin/system"]) {
      const res = await staffPage.goto(BASE + path);
      expect(res.status() === 404, `${path} returned ${res.status()}`);
    }
    const file = await staffPage.request.get(BASE + "/api/settings/audit/export");
    expect(file.status() === 404, `the audit export returned ${file.status()} to Staff`);
  });

  let ownerPage;
  await check("Owner overview shows revenue", async () => {
    ownerPage = await fresh({ viewport: { width: 1440, height: 900 } });
    await signIn(ownerPage, "owner@e2e.test", { code: secrets["owner@e2e.test"] });
    await ownerPage.waitForURL(BASE + "/admin");
    expect((await ownerPage.locator("[data-revenue]").count()) > 0, "no revenue for owner");
  });

  // Every admin screen is real since Phase 6 Task 5: the Overview, Settings, the audit log and System were the last.
  const screens = [["/admin"], ["/admin/settings"], ["/admin/settings/audit"], ["/admin/system"]];

  await check("No admin screen carries a prototype marker any more", async () => {
    for (const [path] of screens) {
      await ownerPage.goto(BASE + path);
      await ownerPage.getByRole("heading", { level: 1 }).first().waitFor();
      expect((await ownerPage.locator("[data-prototype-screen]").count()) === 0, `${path}: still marked as a prototype`);
      expect(!/sample data|prototype screen/i.test(await ownerPage.locator("main").innerText()), `${path}: still says sample data or prototype`);
    }
  });

  await check("Admin screens are Deep sea throughout (no leftover white panels)", async () => {
    // A customer's page: the first one in the list (ids aren't fixed).
    await ownerPage.goto(BASE + "/admin/customers");
    const customer = await ownerPage.locator("main [data-customer-id] a").first().getAttribute("href");
    expect(customer && customer.startsWith("/admin/customers/"), `no customer link on /admin/customers: ${customer}`);
    for (const [path] of [
      ...screens,
      ["/admin/orders"],
      ["/admin/orders/CF-10042"],
      ["/admin/orders/CF-10042/packing-slip"],
      ["/admin/customers"],
      [customer],
      ["/admin/customers/members"],
      ["/admin/customers/members/new"],
      ["/admin/reports"],
      ["/admin/reports?report=livestock"],
      ["/admin/reports?report=payments"],
      ["/admin/livestock"],
      ["/admin/livestock/CF-SPS-0142"],
      ["/admin/livestock/new"],
      ["/admin/species"],
      ["/admin/categories"],
      ["/admin/products"],
      ["/admin/products/new"],
      ["/admin/brands"],
    ]) {
      await ownerPage.goto(BASE + path);
      const white = await ownerPage.evaluate(() =>
        [...document.querySelectorAll("main *")]
          .filter((el) => !["IMG", "svg", "path"].includes(el.tagName))
          .filter((el) => {
            const bg = getComputedStyle(el).backgroundColor;
            const r = el.getBoundingClientRect();
            return /^rgba?\((2[3-5]\d), (2[3-5]\d), (2[3-5]\d)(, 1)?\)$/.test(bg) && r.width * r.height > 2000;
          })
          .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`),
      );
      expect(white.length === 0, `${path}: light panels ${white.slice(0, 2).join(" | ")}`);
      const h1 = await ownerPage
        .locator("main h1")
        .first()
        .evaluate((el) => getComputedStyle(el).fontFamily);
      expect(/Newsreader/.test(h1), `${path}: title font is ${h1}`);
    }
  });

  /** The latest 10 audit rows, read from the test database. */
  const audit = () => {
    try {
      process.loadEnvFile();
    } catch {}
    const out = execSync("npm run -s e2e:setup -- --print-audit", { env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST }, encoding: "utf8" });
    return JSON.parse(out.slice(out.indexOf("[")));
  };

  // ── Reports (Phase 6 Task 4) ──
  await check("Reports load and export (Owner on iPad)", async () => {
    const p = await fresh({ ...devices["iPad Pro 11"], acceptDownloads: true });
    await signIn(p, "owner@e2e.test", { code: secrets["owner@e2e.test"] });
    await p.waitForURL(BASE + "/admin");
    await p.goto(BASE + "/admin/reports");
    await p.getByRole("heading", { level: 1, name: "Reports" }).waitFor();
    expect((await p.locator("[data-prototype-screen]").count()) === 0, "Reports still carries a prototype marker");
    const tabs = p.getByRole("navigation", { name: "Reports", exact: true });
    for (const [name, key] of [
      ["Sales", "sales"],
      ["Sales by section", "sections"],
      ["Livestock", "livestock"],
      ["Inventory valuation", "valuation"],
      ["Payments", "payments"],
    ]) {
      await tabs.getByRole("link", { name, exact: true }).tap();
      await p.waitForURL(new RegExp(`report=${key}`));
      await p.locator(`[data-report="${key}"]`).getByRole("heading", { level: 2, name, exact: true }).waitFor();
      expect((await tabs.getByRole("link", { name, exact: true }).getAttribute("aria-current")) === "page", `${name}: tab not marked current`);
      // Sales and Sales by section always have a Total row; the range stays when switching tabs.
      if (key === "sales" || key === "sections") expect((await p.locator('[data-report-row="total"]:visible').count()) === 1, `${name}: no visible Total row`);
      if (key !== "valuation") expect(await p.locator("[data-report-range]").isVisible(), `${name}: the range isn't shown`);
      if (key === "livestock")
        expect(
          (await p.locator("[data-report-subtitle]").innerText()).includes("Unique livestock: corals, fish and invertebrates with their own ID"),
          "Livestock doesn't say it covers all unique livestock",
        );
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow <= 0, `${name}: ${overflow}px wider than the screen`);
    }
    // Sales by week: one row per Monday-start week, still with its Total.
    await tabs.getByRole("link", { name: "Sales", exact: true }).tap();
    await p.waitForURL(/report=sales/);
    await p.getByRole("group", { name: "Group by" }).getByRole("link", { name: "Week" }).tap();
    await p.waitForURL(/group=week/);
    await p.locator("[data-report-row^='20']:visible").first().waitFor();
    expect(/^Week of Mon /.test(await p.locator("[data-report-row^='20']:visible td").first().innerText()), "week rows aren't labelled by their Monday");
    // A new range from the date fields.
    await p.getByLabel("From", { exact: true }).fill("2026-11-01");
    await p.getByLabel("To", { exact: true }).fill("2026-11-30");
    await p.getByRole("button", { name: "Show" }).tap();
    await p.waitForURL(/from=2026-11-01&to=2026-11-30/);
    expect((await p.locator("[data-report-range]").innerText()).trim() === "1 Nov 2026 – 30 Nov 2026", "the range line didn't follow the fields");
    // Export: an Excel file for the shown report and range.
    await tabs.getByRole("link", { name: "Payments", exact: true }).tap();
    await p.waitForURL(/report=payments/);
    const [download] = await Promise.all([p.waitForEvent("download"), p.getByRole("link", { name: "Export to Excel" }).tap()]);
    expect(download.suggestedFilename() === "coral-fanatics-payments-2026-11-01-to-2026-11-30.xlsx", `downloaded ${download.suggestedFilename()}`);
    const bytes = readFileSync(await download.path());
    expect(bytes.subarray(0, 2).toString() === "PK" && bytes.length > 2000, "the download isn't an Excel file");
    const entry = audit().find((a) => a.action === "report.exported");
    expect(entry && entry.entityId === "payments" && entry.after.from === "2026-11-01" && entry.after.to === "2026-11-30", "the export isn't in the audit log");
  });

  await check("Staff can't open reports", async () => {
    const page = await staffPage.goto(BASE + "/admin/reports?report=payments");
    expect(page.status() === 404, `/admin/reports returned ${page.status()}`);
    const file = await staffPage.request.get(BASE + "/api/reports/export?report=payments");
    expect(file.status() === 404, `the export returned ${file.status()} to Staff`);
    expect(!(file.headers()["content-type"] || "").includes("spreadsheet"), "Staff got a spreadsheet");
  });

  // ── Settings, the audit log and System (Phase 6 Task 5) ──
  await check("Settings: the Owner turns off Staff publishing, and Staff then can't publish", async () => {
    // A published coral's Unpublish button follows the Publish switch, as does "Publish now" on a new coral.
    const coral = BASE + "/admin/livestock/CF-SPS-0143";
    const publish = () => staffPage.getByRole("button", { name: "Unpublish" });
    await staffPage.goto(coral);
    await staffPage.getByRole("heading", { level: 1 }).first().waitFor();
    expect((await publish().count()) === 1, "Staff can't publish before the change");
    const publishNow = () => staffPage.getByRole("button", { name: "Publish now" });
    await staffPage.goto(BASE + "/admin/livestock/new");
    await staffPage.getByRole("button", { name: "Save as draft" }).waitFor();
    expect((await publishNow().count()) === 1, "Staff without Change prices aren't offered Publish now on a new coral");

    const save = async (on) => {
      await ownerPage.goto(BASE + "/admin/settings");
      await ownerPage.waitForFunction(() => document.querySelector('form[aria-label="Staff permissions"][data-ready="true"]'));
      const sw = ownerPage.getByRole("switch", { name: /^Publish/ });
      if ((await sw.isChecked()) !== on) await sw.click();
      await ownerPage.getByRole("button", { name: "Save Staff permissions" }).click();
      await ownerPage.getByRole("status").filter({ hasText: "Staff see the change on their next page" }).waitFor();
    };
    await save(false);
    const entry = audit().find((a) => a.action === "settings.staff_permissions_changed");
    expect(entry && entry.before.publish === true && entry.after.publish === false, "the change isn't in the audit log with before and after");
    // Staff's next page: no Unpublish button.
    await staffPage.goto(coral);
    await staffPage.getByRole("button", { name: "Mark sold in store" }).waitFor();
    expect((await publish().count()) === 0, "Staff still see Unpublish");
    await staffPage.goto(BASE + "/admin/livestock/new");
    await staffPage.getByRole("button", { name: "Save as draft" }).waitFor();
    expect((await publishNow().count()) === 0, "Staff still see Publish now");
    // Back on, for the checks that follow.
    await save(true);
    await staffPage.goto(coral);
    await publish().waitFor();
  });

  await check("Settings shows HitPay as set, never the key or salt", async () => {
    await ownerPage.goto(BASE + "/admin/settings");
    const payments = ownerPage.locator("[data-payments]");
    expect(((await payments.innerText()).match(/Set ✓/g) || []).length === 2, "key and salt aren't both shown as set");
    const html = await ownerPage.content();
    for (const name of ["HITPAY_API_KEY", "HITPAY_WEBHOOK_SALT"]) {
      const value = process.env[name] || (name === "HITPAY_API_KEY" ? "e2e-hitpay-key" : "e2e-hitpay-salt");
      for (let i = 0; i + 6 <= value.length; i++) expect(!html.includes(value.slice(i, i + 6)), `the page holds part of ${name}`);
    }
    expect(await ownerPage.getByText("To be confirmed").first().isVisible(), "store facts aren't marked to be confirmed");
  });

  await check("The Owner adds an outlet in Settings → Outlets; shoppers see it; closing Yishun with stock is refused", async () => {
    await ownerPage.goto(BASE + "/admin/settings");
    await ownerPage.getByRole("link", { name: /^Outlets/ }).click();
    await ownerPage.waitForURL(/\/admin\/settings\/outlets$/);
    await ownerPage.locator("[data-hydrates][data-ready]").first().waitFor();
    await ownerPage.getByRole("button", { name: "Add outlet" }).click();
    const dialog = ownerPage.getByRole("dialog", { name: "Add an outlet" });
    await dialog.getByLabel("Name", { exact: true }).fill("Tampines Hub");
    await dialog.getByLabel("Short name").fill("Tampines");
    await dialog.getByLabel("Street address").fill("1 Tampines Walk\n#02-10");
    await dialog.getByLabel("Postal code").fill("528523");
    await dialog.getByRole("checkbox", { name: "Sunday" }).uncheck();
    await dialog.getByRole("button", { name: "Add outlet" }).click();
    await dialog.waitFor({ state: "detached" });
    const row = ownerPage.locator('[data-outlet="tampines"]');
    await row.getByText("1 Tampines Walk, #02-10, Singapore 528523").waitFor();
    await row.getByText("Closed on Sunday", { exact: false }).waitFor();
    // Shoppers see it at once: the footer lists it.
    const shop = await ownerPage.context().newPage();
    await shop.goto(BASE + "/our-story", { waitUntil: "load" });
    await shop.locator("footer").getByText("Tampines Hub").waitFor();
    await shop.close();
    // Yishun holds TEST stock and corals: closing it is refused, naming what is there.
    await ownerPage.getByRole("button", { name: "Close Yishun" }).click();
    const close = ownerPage.getByRole("dialog", { name: "Close Yishun?" });
    await close.getByRole("button", { name: "Close outlet" }).click();
    await close
      .getByRole("alert")
      .filter({ hasText: /^Yishun still holds \d+ corals? \(CF-/ })
      .waitFor();
    await close.getByRole("button", { name: "Cancel" }).click();
    // The change is in the audit log.
    await ownerPage.goto(BASE + "/admin/settings/audit?entity=outlet");
    expect((await ownerPage.content()).includes("outlet.created"), "the audit log has no outlet.created row");
  });

  await check("The audit log filters and exports (Owner)", async () => {
    const p = await fresh({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await signIn(p, "owner@e2e.test", { code: secrets["owner@e2e.test"] });
    await p.waitForURL(BASE + "/admin");
    await p.goto(BASE + "/admin/settings");
    await p
      .locator("main")
      .getByRole("link", { name: /Audit log/ })
      .click();
    await p.waitForURL(/\/admin\/settings\/audit$/);
    await p.getByRole("heading", { level: 1, name: "Audit log" }).waitFor();
    await p.goto(BASE + "/admin/settings/audit?action=settings.staff_permissions_changed");
    const rows = p.locator("[data-audit-id]:visible");
    expect((await rows.count()) === 2, `expected the 2 permission changes, got ${await rows.count()}`);
    await rows.first().getByText("Show details").click();
    expect(/"publish": true/.test(await rows.first().innerText()), "the details don't show the after value");
    const [download] = await Promise.all([p.waitForEvent("download"), p.getByRole("link", { name: "Export to Excel" }).click()]);
    expect(/^coral-fanatics-audit-log-\d{4}-\d{2}-\d{2}\.xlsx$/.test(download.suggestedFilename()), `downloaded ${download.suggestedFilename()}`);
    const bytes = readFileSync(await download.path());
    expect(bytes.subarray(0, 2).toString() === "PK", "the download isn't an Excel file");
    const entry = audit().find((a) => a.action === "audit.exported");
    expect(entry && entry.after.rows === 2 && entry.after.filters.includes("action"), "the export isn't in the audit log");
  });

  // ── Owner controls (10 Dec): Store details, deletes, the groups ──
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** The shop reads Store details through a 5-second cache: wait it out before reading the shop. */
  const cacheGone = () => sleep(6000);

  await check(
    "Store details: the Owner saves a phone and a delivery fee; the shop footer and the delivery policy show them; clearing the phone shows 'Phone to be confirmed' again",
    async () => {
      const form = ownerPage.locator("form[data-store-details]");
      const save = async () => {
        await form.getByRole("button", { name: "Save store details" }).click();
        await form.getByText("Saved. The shop shows it within a few seconds.").waitFor();
      };
      await ownerPage.goto(BASE + "/admin/settings");
      await ownerPage.locator('form[data-store-details][data-ready="true"]').waitFor();
      await form.getByLabel("Phone", { exact: true }).fill("+65 6123 4567");
      await form.getByLabel("Delivery fee", { exact: true }).fill("12");
      await save();
      const entry = audit().find((a) => a.action === "settings.store_details_changed");
      expect(entry && entry.after.phone === "+65 6123 4567" && entry.after.deliveryFeeCents === 1200, "the change isn't in the audit log with the new values");
      await cacheGone();
      const shop = await ownerPage.context().newPage();
      try {
        await shop.goto(BASE + "/our-story", { waitUntil: "load" });
        await shop.locator("footer").getByText("+65 6123 4567", { exact: true }).waitFor();
        await shop.goto(BASE + "/policies/delivery", { waitUntil: "load" });
        const policy = await shop.locator("main").innerText();
        expect(
          policy.includes("Delivery costs S$12 an order. It's free when the items in your order total S$200 or more"),
          "the delivery policy doesn't show the new fee",
        );
        // Cleared again: the shop falls back to the code's words, "to be confirmed" included.
        await form.getByLabel("Phone", { exact: true }).fill("");
        await form.getByLabel("Delivery fee", { exact: true }).fill("");
        await save();
        await cacheGone();
        await shop.goto(BASE + "/our-story", { waitUntil: "load" });
        await shop.locator("footer").getByText("Phone to be confirmed", { exact: true }).waitFor();
        expect((await shop.locator("footer").getByText("+65 6123 4567").count()) === 0, "the cleared phone is still in the footer");
        await shop.goto(BASE + "/policies/delivery", { waitUntil: "load" });
        expect((await shop.locator("main").innerText()).includes("Delivery costs S$15 an order."), "the delivery policy didn't go back to S$15");
      } finally {
        await shop.close();
      }
    },
  );

  await check("Staff see no Store details, and no delete buttons on Categories or Brands", async () => {
    const res = await staffPage.goto(BASE + "/admin/settings");
    expect(res.status() === 404, `/admin/settings returned ${res.status()} to Staff`);
    expect((await staffPage.locator("form[data-store-details]").count()) === 0, "Staff were shown the Store details form");
    for (const path of ["/admin/categories", "/admin/brands"]) {
      await staffPage.goto(BASE + path);
      await staffPage.getByRole("heading", { level: 1 }).first().waitFor();
      // Staff still rename and hide (the buttons are there), they just can't delete.
      expect((await staffPage.getByRole("button", { name: /Rename/ }).count()) > 0, `${path}: no Rename buttons, so the page didn't load its list`);
      const deletes = await staffPage.getByRole("button", { name: /^Delete / }).count();
      expect(deletes === 0, `${path}: ${deletes} delete buttons shown to Staff`);
    }
  });

  await check("Categories: the Owner deletes an empty category; a full one says why; Equipment is renamed and hidden, and the shop menu follows", async () => {
    const status = (text) => ownerPage.getByRole("status").filter({ hasText: text });
    await ownerPage.goto(BASE + "/admin/categories");
    await ownerPage.getByRole("heading", { level: 1 }).waitFor();
    await ownerPage.locator("main h2", { hasText: "Equipment" }).waitFor();
    // Wait for React: the page's buttons are client-side.
    await ownerPage.waitForLoadState("networkidle");
    const groupHead = (name) => ownerPage.getByRole("heading", { level: 2, name, exact: true }).locator("xpath=..");
    // An empty category goes.
    await groupHead("Equipment").getByRole("button", { name: "Category", exact: true }).click();
    const add = ownerPage.getByRole("dialog", { name: "Add to Equipment" });
    await add.getByLabel("Name").fill("Journey Shelf");
    await add.getByRole("button", { name: "Save" }).click();
    await status("Added Journey Shelf.").waitFor();
    await ownerPage.getByRole("button", { name: "Delete Journey Shelf", exact: true }).click();
    const del = ownerPage.getByRole("dialog", { name: "Delete Journey Shelf?" });
    await del.getByRole("button", { name: "Delete category" }).click();
    await status("Deleted Journey Shelf.").waitFor();
    await ownerPage.getByRole("button", { name: "Delete Journey Shelf", exact: true }).waitFor({ state: "detached" });
    const gone = audit().find((a) => a.action === "category.deleted");
    expect(gone && gone.before.name === "Journey Shelf", "the delete isn't in the audit log");
    // A category with products says why it stays, with no delete button.
    await ownerPage.getByRole("button", { name: "Delete Tangs", exact: true }).click();
    const full = ownerPage.getByRole("dialog", { name: "Delete Tangs?" });
    await full.getByText(/^Move or delete its \d+ items? first\.$/).waitFor();
    expect((await full.getByRole("button", { name: "Delete category" }).count()) === 0, "a category with products offers Delete");
    await full.getByRole("button", { name: "Close", exact: true }).first().click();
    await full.waitFor({ state: "detached" });
    // The four groups are renamed and hidden, never deleted.
    expect((await ownerPage.getByRole("button", { name: "Delete Equipment", exact: true }).count()) === 0, "a group offers Delete");
    const shop = await ownerPage.context().newPage();
    const menu = () => shop.getByRole("navigation", { name: "Main" });
    const rename = async (from, to) => {
      await groupHead(from).getByRole("button", { name: "Rename" }).click();
      const dialog = ownerPage.getByRole("dialog", { name: `Rename ${from}` });
      await dialog.getByLabel("Name").fill(to);
      await dialog.getByRole("button", { name: "Save" }).click();
      await dialog.waitFor({ state: "detached" });
      await ownerPage.getByRole("heading", { level: 2, name: to, exact: true }).waitFor();
    };
    try {
      await rename("Equipment", "Reef equipment");
      await shop.goto(BASE + "/our-story", { waitUntil: "load" });
      await menu().getByRole("link", { name: "Reef equipment", exact: true }).waitFor();
      expect((await menu().getByRole("link", { name: "Equipment", exact: true }).count()) === 0, "the menu still says Equipment after the rename");
      await ownerPage.getByRole("button", { name: "Hide Reef equipment", exact: true }).click();
      await ownerPage.getByRole("button", { name: "Show Reef equipment", exact: true }).waitFor();
      await shop.reload({ waitUntil: "load" });
      await menu().getByRole("link", { name: "Corals", exact: true }).waitFor();
      expect(
        (await menu()
          .getByRole("link", { name: /equipment/i })
          .count()) === 0,
        "the menu still shows the hidden group",
      );
    } finally {
      // Back as it was, for the checks that follow.
      if ((await ownerPage.getByRole("button", { name: "Show Reef equipment", exact: true }).count()) > 0) {
        await ownerPage.getByRole("button", { name: "Show Reef equipment", exact: true }).click();
        await ownerPage.getByRole("button", { name: "Hide Reef equipment", exact: true }).waitFor();
      }
      if ((await ownerPage.getByRole("heading", { level: 2, name: "Reef equipment", exact: true }).count()) > 0) await rename("Reef equipment", "Equipment");
    }
    await shop.reload({ waitUntil: "load" });
    await menu().getByRole("link", { name: "Equipment", exact: true }).waitFor();
    await shop.close();
  });

  await check("Brands: the Owner deletes an unused brand; a used one says Used by N products", async () => {
    await ownerPage.goto(BASE + "/admin/brands");
    await ownerPage.getByRole("heading", { level: 1 }).waitFor();
    await ownerPage.waitForLoadState("networkidle");
    await ownerPage.getByLabel("Brand name").fill("Journey Unused Brand");
    await ownerPage.getByRole("button", { name: "Add brand" }).click();
    const row = ownerPage.getByRole("listitem").filter({ hasText: "Journey Unused Brand" });
    await row.waitFor();
    await ownerPage.getByRole("button", { name: "Delete Journey Unused Brand", exact: true }).click();
    const dialog = ownerPage.getByRole("dialog", { name: "Delete Journey Unused Brand?" });
    await dialog.getByRole("button", { name: "Delete brand" }).click();
    await dialog.waitFor({ state: "detached" });
    await row.waitFor({ state: "detached" });
    const gone = audit().find((a) => a.action === "brand.deleted");
    expect(gone && gone.before.name === "Journey Unused Brand", "the delete isn't in the audit log");
    // Sample Brand is on the TEST products: its Delete is off and says why.
    const used = ownerPage.getByRole("button", { name: "Delete Sample Brand", exact: true });
    expect(await used.isDisabled(), "a used brand can be deleted");
    // The reason is visible text beside it (a phone or iPad never shows a tooltip).
    const why = await ownerPage
      .getByRole("listitem")
      .filter({ hasText: "Sample Brand" })
      .getByText(/^Used by \d+ products\.$/)
      .textContent();
    expect(/^Used by \d+ products\.$/.test(why || ""), `the used brand says "${why}"`);
    expect(await used.getAttribute("aria-describedby"), "the greyed-out Delete isn't tied to its reason");
  });

  // ── Customers › Members (memberships design, Task 5) ──
  const sgToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
  const yearLessADay = (day) => {
    const [y, m, d] = day.split("-").map(Number);
    return new Date(Date.UTC(y + 1, m - 1, d) - 86_400_000).toISOString().slice(0, 10);
  };
  const nextDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const longDay = (day) =>
    new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
  const memberRow = (page, code) => page.locator(`[data-member-code="${code}"]:visible`);
  const noSideways = async (page, where) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow <= 0, `${where}: ${overflow}px wider than the screen`);
  };
  let staffTablet;
  let tanPath;

  await check("Staff add a member; the code is suggested and saved in capitals; it shows as Active", async () => {
    staffTablet = await fresh({ ...devices["iPad Pro 11"] });
    await signIn(staffTablet, "staff@e2e.test");
    await staffTablet.waitForURL(BASE + "/admin");
    await staffTablet.goto(BASE + "/admin/customers");
    await staffTablet.getByRole("navigation", { name: "Customer lists" }).getByRole("link", { name: "Members" }).tap();
    await staffTablet.waitForURL(/\/admin\/customers\/members$/);
    await staffTablet.getByRole("heading", { level: 1, name: "Members" }).waitFor();
    await staffTablet.getByRole("link", { name: "Add member" }).tap();
    await staffTablet.waitForURL(/\/admin\/customers\/members\/new$/);
    const form = staffTablet.locator('form[aria-label="Add member"][data-ready="true"]');
    await form.waitFor();
    await form.getByLabel("Full name").fill("Tan Wei Ming");
    const code = form.getByLabel("Code", { exact: true });
    const suggested = await code.inputValue();
    expect(/^TAN\d{2}$/.test(suggested), `the suggested code is "${suggested}"`);
    await code.fill("tan88");
    await form.getByLabel("Phone").fill("9123 4567");
    await form.getByLabel("Rate (%)").fill("10");
    const today = sgToday();
    expect((await form.getByLabel("Starts").inputValue()) === today, "the start isn't today");
    expect((await form.getByLabel("Ends").inputValue()) === yearLessADay(today), "the end isn't a year less a day");
    await noSideways(staffTablet, "Add member on iPad");
    await form.getByRole("button", { name: "Add member" }).tap();
    await staffTablet.waitForURL(/\/admin\/customers\/members\/(?!new)[^/?]+$/);
    tanPath = new URL(staffTablet.url()).pathname;
    await staffTablet.getByRole("heading", { level: 1, name: "Tan Wei Ming" }).waitFor();
    await staffTablet.goto(BASE + "/admin/customers/members");
    const row = memberRow(staffTablet, "TAN88");
    await row.waitFor();
    const text = await row.innerText();
    expect(text.includes("Active"), `the row reads "${text}"`);
    expect(text.includes(longDay(yearLessADay(today))), `the row doesn't end on ${longDay(yearLessADay(today))}: "${text}"`);
    await noSideways(staffTablet, "Members on iPad");
    const entry = audit().find((a) => a.action === "member.added");
    expect(entry && entry.after.code === "TAN88" && entry.entityType === "membership", "member.added isn't in the audit log");
    expect(!/Tan Wei Ming|91234567/.test(JSON.stringify(entry)), "the audit row holds the member's name or phone");
  });

  await check("Staff see no Covers choice; the Owner sets Equipment and Additives", async () => {
    await staffTablet.goto(BASE + "/admin/customers/members/new");
    await staffTablet.locator('form[aria-label="Add member"][data-ready="true"]').waitFor();
    expect((await staffTablet.getByRole("group", { name: /Covers/ }).count()) === 0, "Staff are offered Covers on Add member");
    await staffTablet.goto(BASE + tanPath);
    await staffTablet.getByRole("button", { name: "Renew" }).waitFor();
    expect((await staffTablet.getByRole("button", { name: /covers/i }).count()) === 0, "Staff are offered Covers on the member's page");

    await ownerPage.goto(BASE + tanPath);
    await ownerPage.locator("[data-member-actions][data-ready]").waitFor();
    await ownerPage.getByRole("button", { name: "Change what it covers" }).click();
    const dialog = ownerPage.getByRole("dialog", { name: "What this membership covers" });
    await dialog.getByRole("radio", { name: "Chosen sections" }).check();
    await dialog.getByRole("checkbox", { name: "Equipment" }).check();
    await dialog.getByRole("checkbox", { name: "Additives" }).check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.waitFor({ state: "detached" });
    await ownerPage.goto(BASE + "/admin/customers/members");
    const text = await memberRow(ownerPage, "TAN88").innerText();
    expect(text.includes("Equipment, Additives"), `the row reads "${text}"`);
    const entry = audit().find((a) => a.action === "member.coverage_changed");
    expect(entry && entry.after.covers.all === false && entry.after.covers.sectionIds.length === 2, "member.coverage_changed isn't in the audit log");
  });

  await check("Change code, Renew and End now (Owner on a phone)", async () => {
    const p = await fresh({ ...devices["iPhone 13"] });
    await signIn(p, "owner@e2e.test", { code: secrets["owner@e2e.test"] });
    await p.waitForURL(BASE + "/admin");
    await p.goto(BASE + tanPath);
    await p.locator("[data-member-actions][data-ready]").waitFor();
    await noSideways(p, "the member's page on a phone");

    await p.getByRole("button", { name: "Change code" }).tap();
    let dialog = p.getByRole("dialog", { name: "Change code" });
    await dialog.getByLabel("New code").fill("tan99");
    await dialog.getByRole("button", { name: "Change code" }).tap();
    await dialog.waitFor({ state: "detached" });
    await p.locator("[data-member-current-code]", { hasText: "TAN99" }).waitFor();
    expect((await p.locator("[data-member-past-codes]").innerText()).includes("TAN88"), "TAN88 isn't listed under past codes");

    const before = yearLessADay(sgToday());
    const after = yearLessADay(nextDay(before));
    await p.getByRole("button", { name: "Renew" }).tap();
    dialog = p.getByRole("dialog", { name: `Renew until ${longDay(after)}?` });
    await dialog.getByRole("button", { name: "Renew" }).tap();
    await dialog.waitFor({ state: "detached" });
    await p.locator("[data-member-ends]", { hasText: longDay(after) }).waitFor();

    await p.getByRole("button", { name: "End now" }).tap();
    dialog = p.getByRole("dialog", { name: "End this membership now?" });
    await dialog.getByLabel("Reason").fill("Moved overseas");
    await dialog.getByRole("button", { name: "End membership" }).tap();
    await dialog.waitFor({ state: "detached" });
    await p.locator("[data-member-state]", { hasText: "Ended" }).waitFor();

    await p.getByRole("button", { name: "Remove details" }).tap();
    dialog = p.getByRole("dialog", { name: "Remove this member's details?" });
    await dialog.getByLabel("Type the code to confirm").fill("TAN99");
    await dialog.getByRole("button", { name: "Remove details" }).tap();
    await dialog.waitFor({ state: "detached" });
    await p.getByRole("heading", { level: 1, name: "Details removed" }).waitFor();
    await noSideways(p, "the member's page after Remove details");
    await p.goto(BASE + "/admin/customers/members");
    expect((await memberRow(p, "TAN99").innerText()).includes("Details removed"), "the list doesn't read Details removed");
    await noSideways(p, "Members on a phone");
    const actions = audit().map((a) => a.action);
    for (const a of ["member.code_changed", "member.renewed", "member.ended", "member.details_removed"])
      expect(actions.includes(a), `${a} isn't in the audit log`);
  });

  await check("The Owner turns off Manage members; Staff can still see members but not add them", async () => {
    const save = async (on) => {
      await ownerPage.goto(BASE + "/admin/settings");
      await ownerPage.waitForFunction(() => document.querySelector('form[aria-label="Staff permissions"][data-ready="true"]'));
      const sw = ownerPage.getByRole("switch", { name: /^Manage members/ });
      if ((await sw.isChecked()) !== on) await sw.click();
      await ownerPage.getByRole("button", { name: "Save Staff permissions" }).click();
      await ownerPage.getByRole("status").filter({ hasText: "Staff see the change on their next page" }).waitFor();
    };
    await save(false);
    const entry = audit().find((a) => a.action === "settings.staff_permissions_changed");
    expect(entry && entry.before.manageMembers === true && entry.after.manageMembers === false, "the switch isn't in the audit log with before and after");
    await staffTablet.goto(BASE + "/admin/customers/members");
    await memberRow(staffTablet, "TAN99").waitFor();
    expect((await staffTablet.getByRole("link", { name: "Add member" }).count()) === 0, "Staff still see Add member");
    const res = await staffTablet.goto(BASE + "/admin/customers/members/new");
    expect(res.status() === 404, `Add member returned ${res.status()} to Staff`);
    await save(true);
    await staffTablet.goto(BASE + "/admin/customers/members");
    await staffTablet.getByRole("link", { name: "Add member" }).waitFor();
  });

  await check("Members filter and export (Owner)", async () => {
    // A second member, added by the Owner, who sees the Covers choice and leaves it on Everything.
    await ownerPage.goto(BASE + "/admin/customers/members/new");
    const form = ownerPage.locator('form[aria-label="Add member"][data-ready="true"]');
    await form.waitFor();
    expect(await form.getByRole("radio", { name: "Everything" }).isChecked(), "Covers doesn't start on Everything for the Owner");
    await form.getByLabel("Full name").fill("Ana Lim");
    await form.getByLabel("Code", { exact: true }).fill("ANA01");
    await form.getByLabel("Email").fill("ana@example.com");
    await form.getByLabel("Rate (%)").fill("5");
    await form.getByRole("button", { name: "Add member" }).click();
    await ownerPage.getByRole("heading", { level: 1, name: "Ana Lim" }).waitFor();

    await ownerPage.goto(BASE + "/admin/customers/members");
    await memberRow(ownerPage, "ANA01").waitFor();
    await ownerPage.getByRole("button", { name: "Status", exact: true }).click();
    await ownerPage.getByRole("checkbox", { name: "Ended", exact: true }).check();
    await ownerPage.getByRole("button", { name: "Apply" }).click();
    await ownerPage.waitForURL((u) => u.searchParams.get("status") === "ENDED");
    await memberRow(ownerPage, "TAN99").waitFor();
    expect((await memberRow(ownerPage, "ANA01").count()) === 0, "an active member is shown under Ended");

    const ctx = await browser.newContext({
      storageState: await ownerPage.context().storageState(),
      acceptDownloads: true,
      viewport: { width: 1440, height: 900 },
    });
    const p = await ctx.newPage();
    await p.goto(BASE + "/admin/customers/members?status=ENDED");
    const [download] = await Promise.all([p.waitForEvent("download"), p.getByRole("link", { name: "Export to Excel" }).click()]);
    expect(/^coral-fanatics-members-\d{4}-\d{2}-\d{2}\.xlsx$/.test(download.suggestedFilename()), `downloaded ${download.suggestedFilename()}`);
    expect(
      readFileSync(await download.path())
        .subarray(0, 2)
        .toString() === "PK",
      "the download isn't an Excel file",
    );
    await ctx.close();
    const entry = audit().find((a) => a.action === "member.exported");
    expect(entry && entry.after.rows === 1 && entry.after.filters.includes("status"), "the export isn't in the audit log");
    const staffFile = await staffTablet.request.get(BASE + "/api/members/export");
    expect(staffFile.status() === 404, `the members export returned ${staffFile.status()} to Staff`);
  });

  await check("The Developer opens System and the audit log, not Settings", async () => {
    const p = await fresh({ ...devices["iPad Pro 11"] });
    await signIn(p, "dev@e2e.test", { code: secrets["dev@e2e.test"] });
    await p.waitForURL(BASE + "/admin");
    await p.goto(BASE + "/admin/system");
    await p.getByRole("heading", { level: 1, name: "System" }).waitFor();
    const text = await p.locator("main").innerText();
    expect(/Healthy: answered in \d+ ms/.test(text), "no database health line");
    // The worker's heartbeat: its last run, or the plain warning when it hasn't run (no worker runs in these journeys).
    const worker = await p.locator("[data-worker-state]").innerText();
    expect(
      /^(Last run: .+ ago|The worker hasn't (run for .+|recorded a run yet): holds won't expire and emails won't send\.)$/.test(worker),
      `the worker reads "${worker}"`,
    );
    expect(text.includes("Phase 7"), "backups don't say Phase 7");
    // The Developer reaches the audit log from System (and its menu item), not by typing the address.
    await p
      .locator("main")
      .getByRole("link", { name: /Audit log/ })
      .tap();
    await p.waitForURL(/\/admin\/settings\/audit$/);
    await p.getByRole("heading", { level: 1, name: "Audit log" }).waitFor();
    expect((await p.locator("main").getByRole("link", { name: "Settings" }).count()) === 0, "the Developer is offered a way back to Settings");
    expect((await p.goto(BASE + "/admin/settings")).status() === 404, "the Developer can open Settings");
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow <= 0, `${overflow}px wider than the screen`);
  });

  await check("Unknown admin sections are 404", async () => {
    const res = await ownerPage.goto(BASE + "/admin/not-a-section");
    expect(res.status() === 404, `status ${res.status()}`);
  });

  // ── Users & roles (Task 13) ──
  const users = async () => {
    await ownerPage.goto(BASE + "/admin/users");
    await ownerPage.getByRole("heading", { level: 1, name: "Users & roles" }).waitFor();
  };
  const row = (name) => ownerPage.getByRole("row").filter({ hasText: name });
  const linkFromDialog = async (page) => {
    const dialog = page.getByRole("dialog");
    const url = await dialog.getByLabel(/link/i).inputValue();
    await dialog.getByRole("button", { name: "Done" }).click();
    return url;
  };

  await check("Owner invites a staff member, who accepts and signs in", async () => {
    await users();
    await ownerPage.getByRole("button", { name: "Invite someone" }).click();
    const dialog = ownerPage.getByRole("dialog");
    await dialog.getByLabel("Email").fill("new.staff@e2e.test");
    await dialog.getByLabel("Role").selectOption("STAFF");
    await dialog.getByRole("button", { name: "Create invite link" }).click();
    const url = await linkFromDialog(ownerPage);
    expect(/\/admin\/invite\//.test(url), `unexpected link ${url}`);
    expect(await ownerPage.getByText("new.staff@e2e.test").isVisible(), "open invite not listed");

    const p = await fresh();
    await p.goto(url);
    await p.getByLabel("Your name").fill("New Staff");
    await p.getByLabel("Choose a password").fill("a-long-new-password-1");
    await p.getByLabel("Type it again").fill("a-long-new-password-1");
    await p.getByRole("button", { name: "Create my account" }).click();
    await p.waitForURL(/\/admin\/sign-in\?/);
    expect((await p.getByLabel("Email").inputValue()) === "new.staff@e2e.test", "email not filled in");
    await p.getByLabel("Password").fill("a-long-new-password-1");
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.waitForURL(BASE + "/admin");
  });

  await check("An invite for the Owner role leads to two-factor setup before the admin", async () => {
    await users();
    await ownerPage.getByRole("button", { name: "Invite someone" }).click();
    const dialog = ownerPage.getByRole("dialog");
    await dialog.getByLabel("Email").fill("co.owner@e2e.test");
    await dialog.getByLabel("Role").selectOption("OWNER");
    await dialog.getByRole("button", { name: "Create invite link" }).click();
    const url = await linkFromDialog(ownerPage);
    const p = await fresh();
    await p.goto(url);
    await p.getByLabel("Your name").fill("Co Owner");
    await p.getByLabel("Choose a password").fill("a-long-new-password-2");
    await p.getByLabel("Type it again").fill("a-long-new-password-2");
    await p.getByRole("button", { name: "Create my account" }).click();
    await p.waitForURL(/\/admin\/sign-in\?/);
    await p.getByLabel("Password").fill("a-long-new-password-2");
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.waitForURL(/\/admin\/two-factor\/setup/);
  });

  await check("Five wrong passwords lock that email from this browser for 15 minutes", async () => {
    const p = await fresh();
    await p.goto(BASE + "/admin/sign-in");
    for (let i = 0; i < 5; i++) {
      await p.getByLabel("Email").fill("locked@e2e.test");
      await p.getByLabel("Password").fill("not-the-password-" + i);
      await p.getByRole("button", { name: "Sign in" }).click();
      await p.locator("form").getByRole("alert").waitFor();
    }
    await p.getByLabel("Password").fill(PASSWORD);
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.locator("form").getByText("Too many attempts. Try again in 15 minutes.").waitFor();
    expect(p.url().includes("/admin/sign-in"), "signed in despite the block");
  });

  await check("Owner changes a staff member's role and the audit log records it", async () => {
    await users();
    await row("Third Staff").getByLabel("Role for Third Staff").selectOption("DEVELOPER");
    await ownerPage.getByRole("status").filter({ hasText: "Role changed" }).waitFor();
    const entry = audit().find((a) => a.action === "user.role_changed");
    expect(entry && entry.after.role === "DEVELOPER" && entry.before.role === "STAFF", "no role change in the audit log");
  });

  await check("Owner creates a reset link and the staff member sets a new password", async () => {
    await users();
    await row("Fifth Staff").getByRole("button", { name: "Reset link" }).click();
    const url = await linkFromDialog(ownerPage);
    const p = await fresh();
    await p.goto(url);
    await p.getByLabel("New password").fill("a-reset-password-123");
    await p.getByLabel("Type it again").fill("a-reset-password-123");
    await p.getByRole("button", { name: "Change password" }).click();
    await p.waitForURL(/\/admin\/sign-in\?/);
    await p.getByLabel("Password").fill("a-reset-password-123");
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.waitForURL(BASE + "/admin");
  });

  await check("A disabled staff member is signed out on their next click", async () => {
    const p = await fresh({ viewport: { width: 1440, height: 900 } });
    await signIn(p, "staff4@e2e.test");
    await p.waitForURL(BASE + "/admin");
    await users();
    await row("Fourth Staff").getByRole("button", { name: "Disable" }).click();
    await ownerPage.getByRole("dialog").getByRole("button", { name: "Disable" }).click();
    await row("Fourth Staff").getByText("Disabled").waitFor();
    await p.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Orders" }).click();
    await p.waitForURL(/\/admin\/sign-in/);
  });

  await check("A developer given user management sees no controls on the owner row", async () => {
    await users();
    await row("Test Developer").getByLabel("Can manage Staff accounts").check();
    await ownerPage.getByRole("status").filter({ hasText: "Saved" }).waitFor();
    const p = await fresh({ viewport: { width: 1440, height: 900 } });
    await signIn(p, "dev@e2e.test", { code: secrets["dev@e2e.test"] });
    await p.waitForURL(BASE + "/admin");
    await p.goto(BASE + "/admin/users");
    const ownerRow = p.getByRole("row").filter({ hasText: "Test Owner" });
    await ownerRow.waitFor();
    expect((await ownerRow.getByRole("combobox").count()) === 0, "role control on the owner row");
    expect((await ownerRow.getByRole("button").count()) === 0, "action buttons on the owner row");
    expect((await p.getByRole("button", { name: "Invite someone" }).count()) === 1, "developer can't invite staff");
  });

  await check("Staff can't open Users & roles", async () => {
    const res = await staffPage.goto(BASE + "/admin/users");
    expect(res.status() === 404, `status ${res.status()}`);
  });

  const FAILED = "Something went wrong. Check your connection and try again.";
  /** Makes matching POSTs fail the way a dropped connection does. */
  const dropWhen = (page, match) =>
    page.route("**/*", (route) => (route.request().method() === "POST" && match(route.request()) ? route.abort() : route.continue()));

  /** Waits (no sleeps) until the button is enabled again, or fails naming it. */
  const waitEnabled = (button, name) =>
    button
      .evaluate((el) =>
        el.disabled
          ? new Promise((res) => new MutationObserver((_, o) => !el.disabled && (o.disconnect(), res())).observe(el, { attributes: true }))
          : undefined,
      )
      .then(() => undefined)
      .catch(() => {
        throw new Error(`${name} stayed disabled after the failure`);
      });

  await check("A dropped connection on sign-in shows a message and the button comes back", async () => {
    const p = await fresh();
    await p.goto(BASE + "/admin/sign-in");
    await dropWhen(p, (r) => r.url().includes("/api/auth/"));
    await p.getByLabel("Email").fill("staff2@e2e.test");
    await p.getByLabel("Password").fill(PASSWORD);
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.getByText(FAILED).waitFor({ timeout: 8000 });
    expect(await p.getByRole("button", { name: "Sign in" }).isEnabled(), "Sign in stayed disabled after the failure");
  });

  await check("A dropped connection on Users shows a message and the buttons come back", async () => {
    await users();
    await dropWhen(ownerPage, (r) => !!r.headers()["next-action"]);
    try {
      await ownerPage.getByRole("button", { name: "Invite someone" }).click();
      const dialog = ownerPage.getByRole("dialog");
      await dialog.getByLabel("Email").fill("dropped.invite@e2e.test");
      await dialog.getByRole("button", { name: "Create invite link" }).click();
      await dialog.getByText(FAILED).waitFor({ timeout: 8000 });
      expect(await dialog.getByRole("button", { name: "Create invite link" }).isEnabled(), "Create invite link stayed disabled after the failure");
      // Reload so the invite failure's message is gone; the reset-link half must show its own.
      await users();
      expect((await ownerPage.getByText(FAILED).count()) === 0, "the failure message is still on the page after a reload");
      const reset = row("Third Staff").getByRole("button", { name: "Reset link" });
      await reset.click();
      await ownerPage.getByText(FAILED).first().waitFor({ timeout: 8000 });
      await waitEnabled(reset, "Reset link");
    } finally {
      await ownerPage.unroute("**/*");
    }
  });

  await check("A dropped connection on Categories shows a message and the buttons come back", async () => {
    await ownerPage.goto(BASE + "/admin/categories");
    await ownerPage.getByRole("heading", { level: 1 }).waitFor();
    await dropWhen(ownerPage, (r) => !!r.headers()["next-action"]);
    try {
      await ownerPage.getByRole("button", { name: "Rename" }).first().click();
      const dialog = ownerPage.getByRole("dialog");
      await dialog.getByLabel("Name").fill("Dropped rename");
      await dialog.getByRole("button", { name: "Save" }).click();
      await dialog.getByText(FAILED).waitFor({ timeout: 8000 });
      // The message shows first; the button comes back when the page refresh that follows has finished.
      await waitEnabled(dialog.getByRole("button", { name: "Save" }), "Save");
    } finally {
      await ownerPage.unroute("**/*");
    }
  });

  await check("Products and Inventory can be reached by tapping on iPad and phone", async () => {
    for (const [label, device] of [
      ["iPad portrait", devices["iPad Pro 11"]],
      ["iPhone", devices["iPhone 13"]],
    ]) {
      const p = await fresh({ ...device });
      await signIn(p, "staff@e2e.test");
      await p.waitForURL(BASE + "/admin");
      const tabs = p.getByRole("navigation", { name: "Admin mobile" });
      const openMore = async () => {
        await p.waitForFunction(() => document.querySelector('nav[aria-label="Admin mobile"] [data-hydrates][data-ready="true"]'));
        await tabs.getByRole("button", { name: "More" }).tap();
        await p.getByRole("dialog").waitFor();
      };
      const via = async (name, url) => {
        await openMore();
        const link = p.getByRole("dialog").getByRole("link", { name, exact: true });
        const box = await link.boundingBox();
        expect(box && box.height >= 44, `${label}: the ${name} row is ${box?.height}px tall`);
        await link.tap();
        await p.waitForURL(url);
        await p.getByRole("heading", { level: 1 }).first().waitFor();
        expect((await p.getByRole("dialog").count()) === 0, `${label}: the More sheet stayed open after opening ${name}`);
      };
      await via("Products", /\/admin\/products$/);
      await via("Inventory", /\/admin\/inventory$/);
      await p.getByRole("link", { name: "Receive stock" }).tap();
      await p.waitForURL(/\/admin\/inventory\/receive$/);
      await p.getByRole("heading", { level: 1, name: "Receive stock" }).waitFor();
      // The first three tabs stay as they were.
      for (const name of ["Overview", "Orders", "Livestock"])
        expect((await tabs.getByRole("link", { name, exact: true }).count()) === 1, `${label}: no ${name} tab`);
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow <= 0, `${label}: ${overflow}px wider than the screen`);
    }
  });

  // ── Help: the training guide in the admin (Phase 8) ──
  await check("Help opens for staff", async () => {
    const p = await fresh({ ...devices["iPhone 13"] });
    await signIn(p, "staff@e2e.test");
    await p.waitForURL(BASE + "/admin");
    await p.waitForFunction(() => document.querySelector('nav[aria-label="Admin mobile"] [data-hydrates][data-ready="true"]'));
    await p.getByRole("navigation", { name: "Admin mobile" }).getByRole("button", { name: "More" }).tap();
    const link = p.getByRole("dialog").getByRole("link", { name: "Help", exact: true });
    const box = await link.boundingBox();
    expect(box && box.height >= 44, `the Help row is ${box?.height}px tall`);
    await link.tap();
    await p.waitForURL(/\/admin\/help$/);
    await p.getByRole("heading", { level: 1, name: "Help" }).waitFor();
    const main = p.locator("main");
    expect((await main.locator('[data-guide="daily"]').count()) === 1, "the daily tasks are missing");
    for (const name of ["Adding a coral", "Marking a coral sold in store", "Preparing and handing over orders", "Counting stock", "Receiving a delivery"])
      expect((await main.getByRole("heading", { name, exact: true }).count()) === 1, `no "${name}" section`);
    expect((await main.locator('[data-guide="owner"]').count()) === 0, "the owner sections are shown to Staff");
    const html = await p.content();
    for (const words of ["Owner tasks", "Customers' data requests", "Record refund"]) expect(!html.includes(words), `"${words}" in the Staff page`);
    const text = await main.innerText();
    for (const raw of ["**", "![", "](", "## "]) expect(!text.includes(raw), `markdown "${raw}" shown as text`);
    expect((await main.locator("script, img, iframe").count()) === 0, "the guide added a script, image or frame");
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow <= 0, `${overflow}px wider than the screen`);
  });

  await check("Help shows the owner sections to the Owner", async () => {
    await ownerPage.goto(BASE + "/admin/help");
    await ownerPage.getByRole("heading", { level: 1, name: "Help" }).waitFor();
    const nav = ownerPage.getByRole("navigation", { name: "Admin" });
    expect((await nav.getByRole("link", { name: "Help", exact: true }).count()) === 1, "no Help in the Owner's menu");
    const main = ownerPage.locator("main");
    expect((await main.locator('[data-guide="daily"]').count()) === 1, "the daily tasks are missing for the Owner");
    expect((await main.locator('[data-guide="owner"]').count()) === 1, "the owner sections are missing");
    for (const name of [
      "Owner tasks",
      "Users and roles",
      "Refunds and cancellations",
      "Customers' data requests (PDPA)",
      "What to do if something looks wrong",
    ])
      expect((await main.getByRole("heading", { name, exact: true }).count()) >= 1, `no "${name}" section for the Owner`);
    // Every "On this page" link leads to exactly one heading on the page, across both parts of the guide.
    const targets = await ownerPage
      .getByRole("navigation", { name: "On this page" })
      .locator("a")
      .evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect(targets.length > 10 && targets.some((t) => t.startsWith("#owner-")), `only ${targets.length} section links`);
    for (const t of targets) expect((await ownerPage.locator(`[id="${t.slice(1)}"]`).count()) === 1, `${t} doesn't lead to exactly one heading`);
  });

  await check("Phone: sign-in page fits without sideways scrolling", async () => {
    const p = await fresh({ ...devices["iPhone 13"] });
    await p.goto(BASE + "/admin/sign-in");
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow <= 0, `page is ${overflow}px wider than the screen`);
  });

  await check("No JavaScript errors during the admin journeys", async () => {
    const all = [...errors, ...strayLoadFailed()];
    expect(all.length === 0, all.slice(0, 3).join(" | "));
  });

  await browser.close();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed (${BROWSER})`);
  process.exit(failed ? 1 : 0);
})();
