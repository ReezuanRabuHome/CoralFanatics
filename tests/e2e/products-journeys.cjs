/**
 * Counted-product journeys (Phase 3 Part 2): the product editor and the brands page, on iPad and phone; and the
 * Photo inbox (7 Dec): bulk upload, a coral and a product from ticked photos, delete.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start
 *   BASE_URL=http://localhost:3000 node tests/e2e/products-journeys.cjs      (BROWSER=webkit for Safari's engine)
 * Re-run e2e:setup before each run. Exits non-zero if any check fails.
 */
const { readFileSync, mkdirSync } = require("node:fs");
const ExcelJS = require("exceljs");
const playwright = require("playwright");
const { totp } = require("./lib/totp.cjs");
const { isNavigationAbortedFetch } = require("./lib/noise.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const BROWSER = process.env.BROWSER || "chromium";
const { password: PASSWORD, secrets } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));
const { devices } = playwright;

const results = [];
const pages = [];
/** Per page: where it navigated and what the console said, printed when a check fails (a CI-only failure has to explain itself). */
const pageLogs = new Map();
async function check(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", `${name}: ${e.message.split("\n").slice(0, 8).join(" ⏎ ")}`]);
    // Keep a picture of every open page for the failure (test-results/ is uploaded by CI on failure).
    mkdirSync("test-results", { recursive: true });
    for (const [i, p] of pages.entries()) await p.screenshot({ path: `test-results/products-${results.length}-${i}.png`, fullPage: true }).catch(() => {});
    // The CI log is all there is when the screenshots can't be downloaded: say what each page showed.
    for (const [i, p] of pages.entries()) {
      const seen = await p
        .evaluate(() => ({
          text: (document.querySelector("main") || document.body).innerText.replace(/\s+/g, " ").slice(0, 800),
          alerts: [...document.querySelectorAll("[role=alert], [aria-live]")].map((e) => e.textContent.trim()).filter(Boolean),
          // The size blocks are <fieldset aria-label="Size n"> (implicit role group, no explicit role attribute, no legend).
          fieldsets: [...document.querySelectorAll("fieldset")]
            .slice(0, 12)
            .map((e) => e.getAttribute("aria-label") || e.querySelector("legend")?.textContent.trim() || "(unnamed)"),
          legends: [...document.querySelectorAll("fieldset > legend")].slice(0, 12).map((e) => e.textContent.trim()),
          category: (() => {
            const s = document.querySelector("#p-category");
            return s ? `value=${JSON.stringify(s.value)} text=${JSON.stringify(s.selectedOptions[0]?.textContent.trim() ?? null)}` : "(no #p-category)";
          })(),
          hydrates: [...document.querySelectorAll("[data-hydrates]")].slice(0, 6).map((e) => e.getAttribute("data-ready") ?? "unset"),
          // Two inputs sharing an id would make a label point at the wrong one.
          dupIds: (() => {
            const seen = new Set(),
              dup = new Set();
            for (const e of document.querySelectorAll("[id]")) (seen.has(e.id) ? dup : seen).add(e.id);
            return [...dup].slice(0, 10);
          })(),
          navType: performance.getEntriesByType("navigation")[0]?.type ?? "(none)",
        }))
        .catch((e) => ({
          text: `(couldn't read the page: ${e.message})`,
          alerts: [],
          fieldsets: [],
          legends: [],
          category: "?",
          hydrates: [],
          dupIds: [],
          navType: "?",
        }));
      const log = pageLogs.get(p) ?? { navs: [], console: [] };
      console.log(
        `--- page ${i} after "${name}": ${p.url()}\n  hydrates: ${seen.hydrates.length} [${seen.hydrates.join(",")}]; navigation type: ${seen.navType}; duplicate ids: ${seen.dupIds.join(" | ") || "(none)"}\n  fieldsets: ${seen.fieldsets.join(" | ") || "(none)"}; legends: ${seen.legends.join(" | ") || "(none)"}\n  category: ${seen.category}\n  alerts: ${seen.alerts.join(" | ") || "(none)"}\n  navigations (${log.navs.length}): ${log.navs.slice(-10).join(" ; ") || "(none)"}\n  console (last 15 of ${log.console.length}):${
          log.console
            .slice(-15)
            .map((c) => `\n    ${c}`)
            .join("") || " (none)"
        }\n  text: ${seen.text}`,
      );
    }
  }
}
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

/** Picks a category by its plain name (the options are indented, so a label match would be fragile). */
async function chooseCategory(page, name) {
  const value = await page
    .getByLabel("Category", { exact: true })
    .locator("option")
    .evaluateAll((opts, n) => opts.find((o) => o.textContent.replace(/^[\s –—-]+/, "").replace(/ \(hidden\)$/, "") === n)?.value, name);
  expect(value, `no category called ${name}`);
  await page.getByLabel("Category", { exact: true }).selectOption(value);
}

/** Opens a page and waits until it has loaded and settled, so a click isn't lost to a page still moving. */
async function go(page, url) {
  // A list refreshes itself after an action (router.refresh); a goto that starts while that is landing is reported as
  // "interrupted by another navigation". Our own goto is the one we want, so ask again once.
  try {
    await page.goto(url);
  } catch (e) {
    if (!/interrupted by another navigation/.test(String(e))) throw e;
    await page.goto(url);
  }
  await page.waitForLoadState("networkidle");
  // Web fonts changing the text's size would move buttons under a click.
  await page.evaluate(() => document.fonts.ready);
  // A page with client-side controls (the editor's form, the list's bulk bar) marks one element data-ready once React has taken over; clicking before then is lost.
  await page.waitForFunction(() => !document.querySelector("[data-hydrates]") || document.querySelector('[data-hydrates][data-ready="true"]'));
  // The site scrolls smoothly; a click that has to scroll first can then see the button still moving.
  await page.addStyleTag({ content: "html{scroll-behavior:auto !important}" });
}

/** The URL the first check saved; a later check fails with a clear message when that check didn't get that far. */
let savedProductUrl;
const needUrl = () => {
  if (!savedProductUrl) throw new Error("no product URL: the first check (create a counted product) didn't finish");
  return savedProductUrl;
};

/**
 * Clicks "Add size" until the new size's group is there. A click that React doesn't act on (the page still
 * settling on a slow machine) is tried again, but only while the group is missing, so a slow render can't
 * add two sizes. Gives up after 5 tries with a message that says which.
 */
async function addSize(page, n) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    if ((await size(page, n).count()) > 0) return;
    await page.getByRole("button", { name: "Add size" }).click();
    if (
      await size(page, n)
        .waitFor({ timeout: 5000 })
        .then(
          () => true,
          () => false,
        )
    )
      return;
  }
  throw new Error(`"Add size" was clicked 5 times and Size ${n} never appeared`);
}

const size = (page, n) => page.getByRole("group", { name: `Size ${n}`, exact: true });

(async () => {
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
    page.on("pageerror", (e) => log.console.length < 500 && log.console.push(`${stamp()} pageerror: ${e.message.replace(/\s+/g, " ").slice(0, 300)}`));
    // THROTTLE=6 slows Chromium's CPU six times, to try the journeys the way a slow CI runner sees them.
    if (process.env.THROTTLE && BROWSER === "chromium") {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.THROTTLE) });
    }
    // Safari's engine logs "… ?_rsc=… due to access control checks" when Next.js cancels a background
    // prefetch because the page navigated first. That is browser noise, not an app error.
    const benign = (t) => /401|403|404|429|Failed to load resource/.test(t) || /_rsc=.*due to access control checks/.test(t);
    // WebKit words "a fetch was cut short because the page navigated" as a plain "Load failed". That is only
    // ignored when this page navigated within 1.5 s of it (before or after); a "Load failed" with no navigation
    // near it is a real failed request and still fails the final check. The console error "TypeError: Load failed" is
    // the same abort caught by our own error.tsx (Save's router.refresh() cut short by the reload; see lib/noise.cjs).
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

  await check("Staff add a counted product with two sizes and opening stock on iPad", async () => {
    await go(staff, BASE + "/admin/products/new");
    const categories = await staff.getByLabel("Category", { exact: true }).locator("option").allTextContents();
    expect(!categories.some((c) => /SPS|LPS|Soft corals/.test(c)), `coral categories offered: ${categories.join(", ")}`);
    // Sub-categories are indented by their depth with non-breaking spaces (plain spaces would collapse in an option).
    const labels = await staff
      .getByLabel("Category", { exact: true })
      .locator("option")
      .evaluateAll((o) => o.map((x) => x.textContent));
    const marine = labels.find((l) => l.trim() === "Marine life");
    const clown = labels.find((l) => l.trim() === "Clownfish");
    expect(marine && !/^[\s\u00a0]/.test(marine), `top-level option is indented: ${JSON.stringify(marine)}`);
    expect(clown && /^\u00a0{2,}\S/.test(clown), `Clownfish isn't indented with non-breaking spaces: ${JSON.stringify(clown)}`);
    await staff.getByLabel("Product name").fill("Journey Pair of Clownfish");
    await chooseCategory(staff, "Clownfish");
    expect(await staff.getByLabel("This is livestock").isChecked(), "livestock isn't ticked for Clownfish");
    await staff.getByLabel("Choose from library").setInputFiles("public/photos/blue-tangs.jpg");
    await staff.getByText("Uploaded", { exact: true }).waitFor();
    await size(staff, 1).getByLabel("Size name").fill("Small");
    await size(staff, 1).getByLabel("Price (S$)", { exact: true }).fill("25");
    await size(staff, 1).getByLabel("Low-stock number").fill("2");
    await size(staff, 1).getByLabel("Opening stock").fill("6");
    await addSize(staff, 2);
    await size(staff, 2).getByLabel("Size name").fill("Large");
    await size(staff, 2).getByLabel("Price (S$)", { exact: true }).fill("40");
    await size(staff, 2).getByLabel("Opening stock").fill("3");
    await staff.getByRole("button", { name: "Create product" }).click();
    await staff.waitForURL(/\/admin\/products\/(?!new$)[^/]+$/);
    savedProductUrl = staff.url();
    await staff.getByRole("heading", { level: 1, name: "Journey Pair of Clownfish" }).waitFor();
    await size(staff, 1).getByText("On hand 6").waitFor();
    await size(staff, 2).getByText("On hand 3").waitFor();
    expect(/^[A-Z0-9-]+$/.test(await size(staff, 1).getByLabel("SKU").inputValue()), "no SKU was given to the first size");
    await noSidewaysScroll(staff, "product editor on iPad");
  });

  await check("Staff publish it (Change prices off); they can't then change its price or add a size", async () => {
    // The owner's decision (2 Dec): publishing a new product needs "Publish" only.
    await go(staff, needUrl());
    await staff.getByRole("button", { name: "Publish", exact: true }).click();
    await staff.getByTestId("product-status").filter({ hasText: "Published" }).waitFor();
    await go(staff, needUrl());
    expect(await size(staff, 1).getByLabel("Price (S$)", { exact: true }).isDisabled(), "price is editable for staff on a published product");
    await staff.getByText("Ask the Owner to change prices.").first().waitFor();
    expect((await staff.getByRole("button", { name: "Add size" }).count()) === 0, "Add size is offered to staff on a published product");
    expect((await staff.getByRole("button", { name: "Publish", exact: true }).count()) === 0, "Publish offered on a published product");
  });

  await check("A size with stock is archived, not removed", async () => {
    await go(staff, needUrl());
    expect((await size(staff, 2).getByRole("button", { name: "Remove" }).count()) === 0, "Remove is offered for a size with stock");
    await size(staff, 2).getByRole("button", { name: "Archive" }).click();
    await staff.getByRole("button", { name: "Save changes" }).click();
    await staff.getByText("Saved.").first().waitFor();
    await staff.reload();
    await size(staff, 2).getByText("Archived", { exact: true }).waitFor();
    await size(staff, 2).getByText("On hand 3").waitFor();
    await size(staff, 2).getByRole("button", { name: "Restore" }).click();
    await staff.getByRole("button", { name: "Save changes" }).click();
    await staff.getByText("Saved.").first().waitFor();
    await staff.reload();
    expect((await size(staff, 2).getByText("Archived", { exact: true }).count()) === 0, "the size is still archived after Restore");
  });

  await check("Owner removes a new size that has no history, and a draft's price stays editable", async () => {
    const owner = await fresh(ipad);
    await signIn(owner, "owner@e2e.test");
    await go(owner, needUrl());
    await addSize(owner, 3);
    await size(owner, 3).getByLabel("Size name").fill("Spare");
    await size(owner, 3).getByLabel("Price (S$)", { exact: true }).fill("55");
    await owner.getByRole("button", { name: "Save changes" }).click();
    await owner.getByText("Saved.").first().waitFor();
    await owner.reload();
    await size(owner, 3).getByLabel("Size name").waitFor();
    await size(owner, 3).getByRole("button", { name: "Remove" }).click();
    await owner.getByRole("button", { name: "Save changes" }).click();
    await owner.getByText("Saved.").first().waitFor();
    await owner.reload();
    expect((await owner.getByRole("group", { name: "Size 3", exact: true }).count()) === 0, "the removed size is still there");
  });

  await check("Brands: add and rename", async () => {
    const owner = await fresh(ipad);
    await signIn(owner, "owner@e2e.test");
    await go(owner, BASE + "/admin/brands");
    await owner.getByLabel("Brand name").fill("Journey Brand");
    await owner.getByRole("button", { name: "Add brand" }).click();
    await owner.getByRole("listitem").filter({ hasText: "Journey Brand" }).waitFor();
    await owner.getByRole("button", { name: "Rename Journey Brand" }).click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByLabel("Brand name").fill("Journey Brand Two");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.waitFor({ state: "detached" });
    await owner.getByRole("listitem").filter({ hasText: "Journey Brand Two" }).waitFor();
    await owner.getByLabel("Brand name").fill("journey brand two");
    await owner.getByRole("button", { name: "Add brand" }).click();
    await owner.getByText("That brand already exists.").waitFor();
    await noSidewaysScroll(owner, "brands on iPad");
  });

  await check("A new brand added from the editor is chosen for the product", async () => {
    await go(staff, needUrl());
    await staff.getByRole("button", { name: "New brand" }).click();
    const dialog = staff.getByRole("dialog");
    await dialog.getByLabel("Brand name").fill("Editor Brand");
    await dialog.getByRole("button", { name: "Add brand" }).click();
    await dialog.waitFor({ state: "detached" });
    const chosen = await staff.getByLabel("Brand", { exact: true }).evaluate((s) => s.selectedOptions[0]?.textContent);
    expect(chosen === "Editor Brand", `brand select shows ${chosen}`);
    // The editor must not have been submitted by the dialog's form.
    expect(staff.url() === needUrl(), "the page moved after adding a brand");
  });

  /** Makes every server action request fail the way a dropped connection does. */
  const dropActions = (page) =>
    page.route("**/*", (route) => (route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.continue()));

  await check("A dropped connection shows a message and the buttons come back (save, new brand)", async () => {
    await go(staff, needUrl());
    await dropActions(staff);
    try {
      await staff.getByRole("button", { name: "Save changes" }).click();
      await staff.getByText("Something went wrong. Check your connection and try again.").first().waitFor({ timeout: 8000 });
      expect(await staff.getByRole("button", { name: "Save changes" }).isEnabled(), "Save changes stayed disabled after the failure");
      await staff.getByRole("button", { name: "New brand" }).click();
      const dialog = staff.getByRole("dialog");
      await dialog.getByLabel("Brand name").fill("Dropped Brand");
      await dialog.getByRole("button", { name: "Add brand" }).click();
      await dialog.getByText("Something went wrong. Check your connection and try again.").waitFor({ timeout: 8000 });
      expect(await dialog.getByRole("button", { name: "Add brand" }).isEnabled(), "Add brand stayed disabled after the failure");
    } finally {
      await staff.unroute("**/*");
    }
  });

  // ── The products list ──
  const lister = await fresh(ipad);
  await signIn(lister, "owner@e2e.test");
  const shownNames = (page) => page.locator("tr[data-product-id] td:nth-child(3) a").allTextContents();

  await check("Filter products by low stock and category, then export", async () => {
    await go(lister, BASE + "/admin/products?status=ALL&view=table");
    await lister.getByRole("button", { name: /^Stock/ }).click();
    await lister.getByRole("checkbox", { name: "Low", exact: true }).check();
    await lister.getByRole("button", { name: "Apply" }).click();
    await lister.waitForURL(/stock=low/);
    await lister.getByText("Stock: Low").waitFor();
    const lowAll = await shownNames(lister);
    expect(lowAll.includes("Yellow Tang"), `Yellow Tang isn't low in: ${lowAll.join(", ")}`);
    expect(!lowAll.includes("Regal Blue Tang"), "Regal Blue Tang (3 left, threshold 2) shown as low");
    await lister.getByRole("button", { name: /^Filter by category/ }).click();
    await lister.getByRole("checkbox", { name: "Tangs", exact: true }).check();
    await lister.getByRole("button", { name: "Apply" }).click();
    await lister.getByText("Category: Tangs").waitFor();
    const shown = await shownNames(lister);
    expect(shown.length > 0 && shown.length < lowAll.length && shown.every((n) => /Tang/.test(n)), `unexpected rows: ${shown.join(", ")}`);
    expect(lister.url().includes("stock=low"), "the stock filter was dropped when the category was added");
    const [download] = await Promise.all([lister.waitForEvent("download"), lister.getByRole("link", { name: "Export to Excel" }).click()]);
    expect(/^coral-fanatics-products-\d{4}-\d{2}-\d{2}\.xlsx$/.test(download.suggestedFilename()), `file name ${download.suggestedFilename()}`);
    mkdirSync("test-results", { recursive: true });
    const file = `test-results/${BROWSER}-products-export.xlsx`;
    await download.saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const names = wb.worksheets[0].getColumn(1).values.slice(2);
    expect(JSON.stringify(names) === JSON.stringify(shown), `sheet ${names} vs screen ${shown}`);
    await noSidewaysScroll(lister, "products list on iPad");
  });

  await check("Select three products and publish; the one without a photo is reported", async () => {
    // Journey Pair of Clownfish has a photo; Yellow Tang and Royal Gramma don't (the seed gives only the fish in the shop's own
    // photos one). Take all three off sale, then try to put them back.
    const three = ["Yellow Tang", "Royal Gramma", "Journey Pair of Clownfish"];
    const pick = async () => {
      for (const n of three) await lister.getByRole("checkbox", { name: `Select ${n}`, exact: true }).check();
    };
    await go(lister, BASE + "/admin/products?status=PUBLISHED&view=table");
    await pick();
    await lister.getByText("3 selected").waitFor();
    await lister.getByRole("button", { name: "Unpublish", exact: true }).click();
    await lister.getByText("3 products unpublished.").waitFor();
    // The list refreshes itself after the action (router.refresh re-reads the current address). Wait until it has
    // dropped the rows, or the next goto can collide with that refresh ("Navigation interrupted by another navigation").
    await lister.getByRole("checkbox", { name: "Select Yellow Tang", exact: true }).waitFor({ state: "detached" });
    await go(lister, BASE + "/admin/products?status=DRAFT&view=table");
    await pick();
    await lister.getByRole("button", { name: "Publish", exact: true }).click();
    await lister.getByText("1 product published.").waitFor();
    await lister.getByText("2 skipped:").waitFor();
    // Same as above: the published one leaves the Draft list once the refresh has landed.
    await lister.getByRole("checkbox", { name: "Select Journey Pair of Clownfish", exact: true }).waitFor({ state: "detached" });
    await lister.getByText("Yellow Tang: No photo").waitFor();
    await lister.getByText("Royal Gramma: No photo").waitFor();
    await go(lister, BASE + "/admin/products?status=PUBLISHED&view=table");
    expect((await shownNames(lister)).includes("Journey Pair of Clownfish"), "the product with a photo wasn't published");
    expect(!(await shownNames(lister)).includes("Yellow Tang"), "a product without a photo was published");
  });

  const phoneStaff = await fresh(phone);
  await signIn(phoneStaff, "staff2@e2e.test");

  await check("No sideways scrolling on a phone for the editor", async () => {
    await go(phoneStaff, BASE + "/admin/products/new");
    await phoneStaff.getByRole("button", { name: "Add size" }).click();
    await noSidewaysScroll(phoneStaff, "new product on a phone");
    await go(phoneStaff, needUrl());
    await phoneStaff.getByRole("heading", { level: 1, name: "Journey Pair of Clownfish" }).waitFor();
    await noSidewaysScroll(phoneStaff, "product on a phone");
    await go(phoneStaff, BASE + "/admin/brands");
    await noSidewaysScroll(phoneStaff, "brands on a phone");
  });

  await check("Staff on a phone can add a size to a draft and save", async () => {
    await go(phoneStaff, BASE + "/admin/products/new");
    await phoneStaff.getByLabel("Product name").fill("Journey Salt Mix");
    await chooseCategory(phoneStaff, "Salt & Testing");
    expect(!(await phoneStaff.getByLabel("This is livestock").isChecked()), "livestock is ticked for Salt & Testing");
    expect((await phoneStaff.getByText("Care", { exact: true }).count()) === 0, "care fields shown for a dry-goods product");
    await size(phoneStaff, 1).getByLabel("Size name").fill("20 kg");
    await size(phoneStaff, 1).getByLabel("Price (S$)", { exact: true }).fill("85.50");
    await phoneStaff.getByRole("button", { name: "Create product" }).click();
    await phoneStaff.waitForURL(/\/admin\/products\/(?!new$)[^/]+$/);
    await phoneStaff.getByTestId("product-status").filter({ hasText: "Draft" }).waitFor();
    expect((await size(phoneStaff, 1).getByLabel("Price (S$)", { exact: true }).inputValue()) === "85.50", "price didn't round-trip");
  });

  await check("Phone: the Filters panel and bulk bar fit", async () => {
    await go(phoneStaff, BASE + "/admin/products?status=ALL&view=table");
    await noSidewaysScroll(phoneStaff, "products list on a phone");
    const vw = phoneStaff.viewportSize().width;
    await phoneStaff.getByRole("button", { name: /^Filters/ }).click();
    const panel = phoneStaff.getByRole("dialog");
    const box = await panel.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= vw + 0.5, `Filters panel is ${box && box.x}..${box && box.x + box.width} on a ${vw}px screen`);
    await panel.getByLabel("Price from (S$)").fill("1");
    await panel.getByRole("button", { name: "Show results" }).click();
    await phoneStaff.getByText("Price: from S$1.00").waitFor();
    await go(phoneStaff, BASE + "/admin/products?status=ALL&view=table");
    const first = phoneStaff.locator("tr[data-product-id] input[type=checkbox]");
    await first.nth(0).check();
    await first.nth(1).check();
    await first.nth(2).check();
    const bar = phoneStaff.getByRole("region", { name: "Bulk actions" });
    await bar.getByText("3 selected").waitFor();
    const b = await bar.boundingBox();
    expect(b && b.x >= 0 && b.x + b.width <= vw + 0.5, `bulk bar is ${b && b.x}..${b && b.x + b.width} on a ${vw}px screen`);
    expect(b && b.y >= 0 && b.y + b.height <= phoneStaff.viewportSize().height + 0.5, "the bulk bar is not on screen");
    for (const btn of await bar.getByRole("button").all()) {
      const bb = await btn.boundingBox();
      expect(bb && bb.height >= 44, `a bulk bar button is ${bb && bb.height}px tall`);
    }
    const tick = await first.nth(0).evaluate((e) => e.closest("label").getBoundingClientRect().toJSON());
    expect(tick.width >= 44 && tick.height >= 44, `the tick's target is ${tick.width}x${tick.height}`);
    await bar.getByRole("button", { name: "Move to…" }).click();
    const pickCat = bar.getByLabel("Move to category");
    const sb = await pickCat.boundingBox();
    expect(sb && sb.x >= 0 && sb.x + sb.width <= vw + 0.5, "the category picker runs off the screen");
    await noSidewaysScroll(phoneStaff, "bulk bar on a phone");
  });

  await check("Phone: Clear all in the Inventory filters also clears Published products only", async () => {
    await go(phoneStaff, BASE + "/admin/inventory?published=1");
    expect(new URL(phoneStaff.url()).searchParams.has("published"), "the published param isn't set to start with");
    await phoneStaff.getByRole("button", { name: /^Filters/ }).click();
    await phoneStaff.getByRole("dialog").getByRole("button", { name: "Clear all" }).click();
    await phoneStaff.waitForURL((u) => !u.searchParams.has("published"));
  });

  // ── Inventory screens ──
  const stockRegion = (page) => page.getByRole("region", { name: "Stock", exact: true });
  // One stock row per size and outlet: the journey's product has its stock at Changi Road (the first outlet).
  const adjustButton = (page, product, sizeName, outlet = "Changi Road (Hexacube)") =>
    page.getByRole("button", { name: `Adjust ${product}, ${sizeName} at ${outlet}`, exact: true });
  const CLOWN = "Journey Pair of Clownfish";
  /** Opens the adjust dialog for a size, picks the reason by its plain name, and returns the dialog. */
  async function openAdjust(page, sizeName, reason) {
    await adjustButton(page, CLOWN, sizeName).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await dialog.getByLabel("Reason").selectOption({ label: reason });
    return dialog;
  }
  const sgDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date(Date.now() + offset * 86_400_000));

  const invStaff = await fresh(ipad);
  await signIn(invStaff, "staff@e2e.test");

  await check("Count a size on iPad: type the counted number, see the new on-hand and one history row", async () => {
    await go(invStaff, needUrl());
    await stockRegion(invStaff).waitFor();
    const dialog = await openAdjust(invStaff, "Small", "Count correction");
    expect((await dialog.getByLabel("Quantity").count()) === 0, "a quantity box is offered for a count");
    await dialog.getByLabel("Counted number").fill("8");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByText("On hand is now 8.").waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "detached" });
    await invStaff.reload();
    await stockRegion(invStaff)
      .getByRole("listitem")
      .filter({ hasText: "Small" })
      .getByText(/On hand\s*8/)
      .first()
      .waitFor();
    const rows = invStaff.getByRole("region", { name: "Recent stock changes" }).getByRole("listitem").filter({ hasText: "Count correction" });
    expect((await rows.count()) === 1, `expected one count row, saw ${await rows.count()}`);
    await rows.first().getByText("+2").waitFor();
    // The same number again changes nothing, and says so calmly.
    const again = await openAdjust(invStaff, "Small", "Count correction");
    await again.getByLabel("Counted number").fill("8");
    await again.getByRole("button", { name: "Save" }).click();
    await again.getByText("No change: the count matches.").waitFor();
    expect((await again.getByRole("alert").count()) === 0, "a no-change count is shown as an error");
    await again.getByRole("button", { name: "Done" }).click();
    await noSidewaysScroll(invStaff, "product stock on iPad");
  });

  await check("Record an in-store sale of 2 at the list price (Staff without Change prices)", async () => {
    await go(invStaff, needUrl());
    const dialog = await openAdjust(invStaff, "Small", "In-store sale");
    await dialog.getByLabel("Quantity").fill("2");
    // Staff without "Change prices" sell at the list price (re-review N2): shown, not typed.
    await dialog.getByText("Sold at the list price: S$50.00. Ask the Owner to record a different price.").waitFor();
    expect((await dialog.getByLabel("Price paid (S$)").count()) === 0, "staff can type another sale price");
    await dialog.getByLabel("Note").fill("Walk-in");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByText("On hand is now 6.").waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
    await invStaff.reload();
    const row = invStaff.getByRole("region", { name: "Recent stock changes" }).getByRole("listitem").filter({ hasText: "In-store sale" });
    await row.first().getByText("-2").waitFor();
    await row.first().getByText("S$50.00").waitFor();
  });

  const invOwner = await fresh(ipad);
  await signIn(invOwner, "owner@e2e.test");

  await check("Receive a delivery of three sizes with one reference", async () => {
    await go(invOwner, BASE + "/admin/inventory/receive");
    const search = invOwner.getByLabel("Search sizes");
    await search.fill("Journey Pair");
    await invOwner.getByRole("button", { name: `Add ${CLOWN}, Small`, exact: true }).click();
    await search.fill("Journey Pair");
    await invOwner.getByRole("button", { name: `Add ${CLOWN}, Large`, exact: true }).click();
    await search.fill("Yellow Tang");
    await invOwner
      .getByRole("button", { name: /^Add Yellow Tang, / })
      .first()
      .click();
    const lines = invOwner.getByRole("list", { name: "Sizes in this delivery" }).getByRole("listitem");
    expect((await lines.count()) === 3, `expected 3 lines, saw ${await lines.count()}`);
    const qty = [5, 4, 3];
    for (let i = 0; i < 3; i++)
      await lines
        .nth(i)
        .getByLabel(/^Quantity/)
        .fill(String(qty[i]));
    await invOwner.getByLabel("Reference").fill("INV-JOURNEY-1");
    await invOwner.getByRole("button", { name: "Receive", exact: true }).click();
    await invOwner.getByText("Received 3 sizes at Changi Road (Hexacube).").waitFor();
    await go(invOwner, BASE + "/admin/inventory/history?ref=INV-JOURNEY-1");
    const n = await invOwner.locator("tr[data-movement-id]").count();
    expect(n === 3, `expected 3 history rows for the delivery, saw ${n}`);
    const text = await invOwner.locator("tr[data-movement-id]").allInnerTexts();
    expect(
      text.every((t) => /Received delivery/.test(t) && /INV-JOURNEY-1/.test(t)),
      `rows: ${text.join(" | ")}`,
    );
  });

  await check("Move stock: two from Changi Road to Yishun makes the Yishun row; a delivery arrives at Yishun", async () => {
    await go(invOwner, needUrl());
    await invOwner
      .getByRole("button", { name: `Move ${CLOWN}, Small from Changi Road (Hexacube)`, exact: true })
      .first()
      .click();
    const dialog = invOwner.getByRole("dialog", { name: "Move stock" });
    await dialog.getByLabel("To outlet").selectOption({ label: "Yishun" });
    await dialog.getByLabel("Quantity").fill("2");
    await dialog.getByRole("button", { name: "Move stock" }).click();
    await dialog.getByText(/^Moved 2 to Yishun\./).waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
    await adjustButton(invOwner, CLOWN, "Small", "Yishun").first().waitFor();
    await go(invOwner, BASE + "/admin/inventory/receive");
    await invOwner.getByLabel("Arrived at").selectOption({ label: "Yishun" });
    await invOwner.getByLabel("Search sizes").fill("Journey Pair");
    await invOwner.getByRole("button", { name: `Add ${CLOWN}, Large`, exact: true }).click();
    await invOwner
      .getByRole("list", { name: "Sizes in this delivery" })
      .getByLabel(/^Quantity/)
      .fill("3");
    await invOwner.getByRole("button", { name: "Receive", exact: true }).click();
    await invOwner.getByText("Received 1 size at Yishun.").waitFor();
    await go(invOwner, BASE + "/admin/inventory/history?outlet=outlet_yishun&type=TRANSFER,RECEIVED");
    const outlets = await invOwner.locator("tr[data-movement-id] [data-outlet-cell]").allInnerTexts();
    expect(outlets.length >= 2 && outlets.every((t) => t.trim() === "Yishun"), `history outlets: ${outlets.join(", ")}`);
  });

  await check("A sale bigger than what's available is refused in words", async () => {
    await go(invStaff, needUrl());
    const dialog = await openAdjust(invStaff, "Large", "In-store sale");
    await dialog.getByLabel("Quantity").fill("999");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: /^Only \d+ available\.$/ })
      .waitFor();
    expect((await dialog.getByText(/On hand is now/).count()) === 0, "the refused sale reported a new on-hand");
    await dialog.getByLabel("Quantity").fill("");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByRole("alert").filter({ hasText: "Enter a whole number." }).waitFor();
  });

  await check("History filtered to in-store sales this week, then exported; the sheet matches", async () => {
    await go(invOwner, BASE + "/admin/inventory/history");
    await invOwner.getByRole("button", { name: /^Filter by type/ }).click();
    await invOwner.getByRole("checkbox", { name: "In-store sale", exact: true }).check();
    await invOwner.getByRole("button", { name: "Apply" }).click();
    await invOwner.waitForURL(/type=SALE_IN_STORE/);
    await invOwner.getByRole("button", { name: /^Filter by date/ }).click();
    await invOwner.getByLabel("From", { exact: true }).fill(sgDay(-6));
    await invOwner.getByLabel("To", { exact: true }).fill(sgDay(0));
    await invOwner.getByRole("button", { name: "Apply" }).click();
    await invOwner.waitForURL(/on=/);
    await invOwner.getByText("Type: In-store sale").waitFor();
    const rows = invOwner.locator("tr[data-movement-id]");
    const n = await rows.count();
    expect(n >= 1, "no in-store sales shown");
    const kinds = await rows.locator("td:nth-child(5)").allInnerTexts();
    expect(
      kinds.every((k) => k.trim().startsWith("In-store sale")),
      `types shown: ${kinds.join(", ")}`,
    );
    const shown = (await rows.locator("td:nth-child(2) a").allInnerTexts()).map((t) => t.trim());
    const [download] = await Promise.all([invOwner.waitForEvent("download"), invOwner.getByRole("link", { name: "Export to Excel" }).click()]);
    expect(/^coral-fanatics-stock-history-\d{4}-\d{2}-\d{2}\.xlsx$/.test(download.suggestedFilename()), `file name ${download.suggestedFilename()}`);
    mkdirSync("test-results", { recursive: true });
    const file = `test-results/${BROWSER}-stock-history-export.xlsx`;
    await download.saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const sheet = wb.worksheets[0];
    const names = sheet.getColumn(2).values.slice(2);
    expect(JSON.stringify(names) === JSON.stringify(shown), `sheet ${names} vs screen ${shown}`);
    expect(
      sheet
        .getColumn(9)
        .values.slice(2)
        .every((v) => typeof v === "number" && v > 0),
      "the sheet has no price paid for a sale",
    );
    await noSidewaysScroll(invOwner, "history on iPad");
  });

  await check("Overview shows the low-stock count and links to it", async () => {
    await go(invOwner, BASE + "/admin");
    // The Overview counts sizes, each once, however many outlets it is low at (review M8).
    const link = invOwner.getByRole("link", { name: /\d+ sizes? low or out at an outlet/ });
    await link.waitFor();
    const count = Number((await link.innerText()).match(/(\d+) sizes? low/)[1]);
    expect(count >= 1, "the seeded low-stock sizes aren't counted");
    await link.click();
    await invOwner.waitForURL(/\/admin\/inventory\?.*state=low/);
    await invOwner.getByRole("region", { name: "Stock levels" }).waitFor();
    const sizes = new Set(await invOwner.locator("tr[data-stock-row]").evaluateAll((rs) => rs.map((r) => r.getAttribute("data-variant")))).size;
    expect(sizes === count, `the Overview says ${count} sizes, the table shows ${sizes}`);
    const states = await invOwner.locator("tr[data-stock-row] [data-stock-state]").allInnerTexts();
    expect(
      states.every((s) => /^(Low|Out)$/.test(s.trim())),
      `states: ${states.join(", ")}`,
    );
    await invOwner.getByRole("link", { name: "Low", exact: true }).waitFor();
  });

  await check("iPad portrait (768 px): Inventory shows cards, with no sideways scroll on the page or inside them", async () => {
    const tab = await fresh({ viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true });
    await signIn(tab, "staff@e2e.test");
    await go(tab, BASE + "/admin/inventory");
    await tab.locator("[data-stock-card]").first().waitFor();
    expect(!(await tab.locator("tr[data-stock-row]").first().isVisible()), "the wide table is shown at 768 px");
    await noSidewaysScroll(tab, "inventory at 768 px");
    const inside = await tab.locator("[data-stock-card]").evaluateAll((cs) => cs.filter((c) => c.scrollWidth > c.clientWidth + 1).length);
    expect(inside === 0, `${inside} stock cards scroll sideways at 768 px`);
    await tab.close();
  });

  await check("Phone: adjust and receive without sideways scrolling", async () => {
    await go(phoneStaff, BASE + "/admin/inventory");
    await noSidewaysScroll(phoneStaff, "stock on a phone");
    const vw = phoneStaff.viewportSize().width;
    await phoneStaff
      .getByRole("button", { name: /^Adjust / })
      .first()
      .click();
    const dialog = phoneStaff.getByRole("dialog");
    const box = await dialog.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= vw + 0.5, `adjust dialog is ${box && box.x}..${box && box.x + box.width} on a ${vw}px screen`);
    for (const btn of await dialog.getByRole("button").all()) {
      const bb = await btn.boundingBox();
      expect(bb && bb.height >= 44, `an adjust button is ${bb && bb.height}px tall`);
    }
    await dialog.getByLabel("Reason").selectOption({ label: "Damaged" });
    await dialog.getByLabel("Quantity").fill("1");
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByText(/On hand is now \d+\./).waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
    await noSidewaysScroll(phoneStaff, "stock after adjusting on a phone");
    await go(phoneStaff, BASE + "/admin/inventory/receive");
    await phoneStaff.getByLabel("Search sizes").fill("Tang");
    await phoneStaff
      .getByRole("button", { name: /^Add Yellow Tang, / })
      .first()
      .click();
    const line = phoneStaff.getByRole("list", { name: "Sizes in this delivery" }).getByRole("listitem").first();
    await line.getByLabel(/^Quantity/).fill("2");
    for (const el of [line.getByLabel(/^Quantity/), phoneStaff.getByRole("button", { name: "Receive", exact: true }), phoneStaff.getByLabel("Reference")]) {
      const bb = await el.boundingBox();
      expect(bb && bb.height >= 44 && bb.x >= 0 && bb.x + bb.width <= vw + 0.5, `a receive control is ${JSON.stringify(bb)} on a ${vw}px screen`);
    }
    await noSidewaysScroll(phoneStaff, "receive on a phone");
    await go(phoneStaff, BASE + "/admin/inventory/history");
    await noSidewaysScroll(phoneStaff, "history on a phone");
  });

  await check("A fish product switched to unique pieces opens its species page", async () => {
    // Fish has the FSH code from the base catalogue (22 Dec): nothing to set up on the Categories page first.
    await go(staff, BASE + "/admin/categories");
    await staff.getByRole("button", { name: "Change ID code for Fish" }).waitFor();
    await go(staff, BASE + "/admin/products/new");
    await staff.getByLabel("Product name").fill("Journey Single Tang");
    await chooseCategory(staff, "Tangs");
    await size(staff, 1).getByLabel("Size name").fill("One");
    await size(staff, 1).getByLabel("Price (S$)", { exact: true }).fill("60");
    await staff.getByRole("button", { name: "Create product" }).click();
    await staff.waitForURL(/\/admin\/products\/(?!new$)[^/]+$/);
    const id = staff.url().split("/").pop();
    await staff.getByRole("heading", { level: 1, name: "Journey Single Tang" }).waitFor();
    // With the connection down, the button reports it and comes back.
    await dropActions(staff);
    try {
      await staff.getByRole("button", { name: "Sell as unique pieces" }).click();
      await staff.getByText("Something went wrong. Check your connection and try again.").first().waitFor({ timeout: 8000 });
      expect(await staff.getByRole("button", { name: "Sell as unique pieces" }).isEnabled(), "Sell as unique pieces stayed disabled after the failure");
    } finally {
      await staff.unroute("**/*");
    }
    await staff.getByRole("button", { name: "Sell as unique pieces" }).click();
    await staff.waitForURL(new RegExp(`/admin/species/${id}`));
    await staff.getByText("This product is now sold as unique pieces. Add pieces on the Livestock page.").waitFor();
    await staff.getByRole("heading", { level: 1, name: "Journey Single Tang" }).waitFor();
  });

  // ── Photo inbox (7 Dec): bulk upload, then items made from ticked photos ──
  const inboxTiles = (page) => page.getByRole("list", { name: "Photos in the inbox" }).getByRole("button");
  /** Waits until the grid shows `n` photos (it refreshes itself a moment after uploads land). */
  async function tilesAre(page, n) {
    await page.waitForFunction((want) => document.querySelectorAll('[aria-label="Photos in the inbox"] button').length === want, n, { timeout: 30_000 });
  }
  const tileKey = async (tile) => (await tile.locator("img").getAttribute("src")).replace(/^\/api\/media\/(uploads\/[^/]+)\/.*$/, "$1");

  await check("Photo inbox on iPad: upload three, a repeat is skipped, tick two, New coral has them in tick order, Save and next", async () => {
    await go(staff, BASE + "/admin/inbox");
    await staff.getByRole("heading", { level: 1, name: "Photo inbox" }).waitFor();
    await staff
      .getByLabel("Add photos")
      .setInputFiles(["public/photos/chalice-orange-teal.jpg", "public/photos/electric-blue-hermit-crabs.jpg", "public/photos/yellow-watchman-goby.jpg"]);
    await staff.getByText("Done: 3 of 3 in the inbox.").waitFor({ timeout: 60_000 });
    await tilesAre(staff, 3);
    // Ordered by file name within one upload.
    const names = await inboxTiles(staff).evaluateAll((b) => b.map((x) => x.getAttribute("aria-label").split(",")[0]));
    expect(names.join("|") === "chalice-orange-teal.jpg|electric-blue-hermit-crabs.jpg|yellow-watchman-goby.jpg", `order: ${names.join(" | ")}`);
    // The same file again is skipped.
    await staff.getByLabel("Add photos").setInputFiles("public/photos/chalice-orange-teal.jpg");
    await staff.getByText("Already in the inbox", { exact: true }).waitFor({ timeout: 30_000 });
    await staff.getByText("Done: 3 of 4 in the inbox, 1 already there.").waitFor();
    // An inbox photo is never on the shop's own photo address.
    const first = await tileKey(inboxTiles(staff).nth(0));
    const shop = await staff.request.get(`${BASE}/media/${first}/400.webp`);
    expect(shop.status() === 404, `the shop's /media served an inbox photo (${shop.status()})`);
    // Tick the third, then the first: that is the photos' order on the coral.
    const order = [await tileKey(inboxTiles(staff).nth(2)), first];
    await inboxTiles(staff).nth(2).click();
    await inboxTiles(staff).nth(0).click();
    await staff.getByText("2 photos ticked").waitFor();
    await staff.getByRole("link", { name: "New coral or unique piece" }).click();
    await staff.waitForURL(/\/admin\/livestock\/new\?inbox=/);
    await staff.getByText("From the photo inbox").nth(1).waitFor();
    const placed = await staff
      .locator("img[src^='/api/media/uploads/']")
      .evaluateAll((i) => i.map((x) => x.getAttribute("src").replace(/^\/api\/media\/(uploads\/[^/]+)\/.*$/, "$1")));
    expect(placed.join() === order.join(), `photos placed ${placed.join()} but ticked ${order.join()}`);
    await staff.getByLabel("Species").fill("Hammer");
    await staff.getByRole("option", { name: /Hammer Coral/ }).click();
    await staff.getByLabel("Price (S$)").fill("95");
    await staff.getByRole("button", { name: "Save and next" }).click();
    await staff.waitForURL(/\/admin\/inbox\?saved=CF-LPS-\d{4}$/);
    const code = new URL(staff.url()).searchParams.get("saved");
    await staff.getByText(`Saved ${code} as a draft.`).waitFor();
    await tilesAre(staff, 1);
    await noSidewaysScroll(staff, "photo inbox on iPad");
    // The coral has both photos, the first ticked as its main photo.
    await go(staff, `${BASE}/admin/livestock/${code}`);
    const onCoral = await staff.locator("img[src^='/api/media/uploads/']").evaluateAll((i) => i.map((x) => x.getAttribute("src")));
    expect(onCoral.length >= 2 && onCoral[0].includes(order[0]), `coral photos: ${onCoral.join(" | ")}`);
  });

  await check("Photo inbox: leaving through a link while photos are uploading asks first, and staying keeps them going (review I2)", async () => {
    await go(staff, BASE + "/admin/inbox");
    await staff.getByText("Adding the same photos or folder again is safe: photos already in the inbox are skipped.").waitFor();
    await inboxTiles(staff).nth(0).click();
    const asked = [];
    const answer = (d) => (asked.push(d.message()), d.dismiss());
    staff.on("dialog", answer);
    try {
      await staff.getByLabel("Add photos").setInputFiles(["public/photos/acropora-frag-yellow-purple.jpg", "public/photos/ricordea-yuma-orange.jpg"]);
      await staff.getByText(/^Uploading: /).waitFor();
      await staff.getByRole("link", { name: "New coral or unique piece" }).click();
      const until = Date.now() + 5000;
      while (!asked.length && Date.now() < until) await staff.waitForTimeout(100);
      expect(
        asked.some((m) => /Photos are still uploading/.test(m)),
        `no question before leaving (asked: ${asked.join(" | ") || "nothing"})`,
      );
      expect(/\/admin\/inbox$/.test(staff.url()), `left the inbox anyway: ${staff.url()}`);
      await staff.getByText("Done: 2 of 2 in the inbox.").waitFor({ timeout: 60_000 });
      await tilesAre(staff, 3);
    } finally {
      staff.off("dialog", answer);
    }
  });

  await check("Photo inbox on a phone: three across, a bar above the menu, New product opens with the photo, Delete asks first", async () => {
    const p = await fresh(phone);
    await signIn(p, "staff@e2e.test");
    await go(p, BASE + "/admin/inbox");
    await p.getByLabel("Add photos").setInputFiles(["public/photos/acropora-lime.jpg", "public/photos/nyos-quantum-skimmer.jpg"]);
    await p.getByText("Done: 2 of 2 in the inbox.").waitFor({ timeout: 60_000 });
    await tilesAre(p, 5);
    const tops = await inboxTiles(p).evaluateAll((b) => b.slice(0, 3).map((x) => Math.round(x.getBoundingClientRect().top)));
    expect(new Set(tops).size === 1, `not three across: tops ${tops.join(", ")}`);
    await inboxTiles(p).nth(1).click();
    const bar = await p.getByRole("region", { name: "Ticked photos" }).boundingBox();
    const nav = await p.getByRole("navigation", { name: "Admin mobile" }).boundingBox();
    expect(bar && nav && bar.y + bar.height <= nav.y + 1, `the action bar overlaps the menu (${JSON.stringify(bar)} / ${JSON.stringify(nav)})`);
    await noSidewaysScroll(p, "photo inbox on a phone");
    await p.getByRole("link", { name: "New product" }).click();
    await p.waitForURL(/\/admin\/products\/new\?inbox=/);
    await p.getByText("From the photo inbox").waitFor();
    await p.getByRole("button", { name: "Save and next" }).waitFor();
    await go(p, BASE + "/admin/inbox");
    await inboxTiles(p).nth(1).click();
    await p.getByRole("button", { name: "Delete", exact: true }).click();
    await p.getByRole("dialog", { name: "Delete 1 photo?" }).waitFor();
    await p.getByRole("button", { name: "Delete photos" }).click();
    await p.getByText("Deleted 1 photo.").waitFor();
    await tilesAre(p, 4);
    await p.close();
  });

  // ── Deleting (owner controls, 10 Dec): Owner and Developer only; anything an order or a hold points at stays ──
  const deleter = await fresh(ipad);
  await signIn(deleter, "owner@e2e.test");

  await check("The Owner deletes a never-ordered product from its editor, and deletes one size of another", async () => {
    // One size of the journey's product (never ordered; its stock and history go with it).
    await go(deleter, needUrl());
    await size(deleter, 2).getByLabel("Size name").waitFor();
    const sizeName = await size(deleter, 2).getByLabel("Size name").inputValue();
    await size(deleter, 2).getByRole("button", { name: "Delete size" }).click();
    const sizeDialog = deleter.getByRole("dialog", { name: `Delete ${sizeName}?` });
    await sizeDialog.getByRole("button", { name: "Delete size" }).click();
    await sizeDialog.waitFor({ state: "detached" });
    await size(deleter, 2).waitFor({ state: "detached" });
    await go(deleter, needUrl());
    expect((await deleter.getByRole("group", { name: "Size 2", exact: true }).count()) === 0, "the deleted size came back after a reload");
    // The last size can't go (delete the product instead), so it offers no Delete size.
    expect((await size(deleter, 1).getByRole("button", { name: "Delete size" }).count()) === 0, "the last size offers Delete size");
    // Then a whole product: Tuxedo Urchin was never ordered.
    await go(deleter, BASE + "/admin/products?status=ALL&view=table&q=Tuxedo");
    await deleter.locator("tr[data-product-id] td:nth-child(3) a", { hasText: "Tuxedo Urchin" }).click();
    await deleter.getByRole("heading", { level: 1, name: "Tuxedo Urchin" }).waitFor();
    await deleter.waitForFunction(() => document.querySelector('[data-hydrates][data-ready="true"]'));
    await deleter.getByRole("button", { name: "Delete product" }).click();
    const dialog = deleter.getByRole("dialog", { name: "Delete Tuxedo Urchin?" });
    await dialog.getByRole("button", { name: "Delete product" }).click();
    await deleter.waitForURL(/\/admin\/products$/);
    await go(deleter, BASE + "/admin/products?status=ALL&view=table");
    expect(!(await shownNames(deleter)).includes("Tuxedo Urchin"), "the deleted product is still listed");
    // An ordered product says why it stays instead of offering the button.
    await go(deleter, BASE + "/admin/products?status=ALL&view=table&q=Emerald");
    await deleter.locator("tr[data-product-id] td:nth-child(3) a", { hasText: "Emerald Crab" }).click();
    await deleter.getByRole("heading", { level: 1, name: "Emerald Crab" }).waitFor();
    await deleter.getByText(/^In \d+ orders?, so it can only be archived\.$/).waitFor();
    expect((await deleter.getByRole("button", { name: "Delete product" }).count()) === 0, "an ordered product offers Delete product");
    await noSidewaysScroll(deleter, "product editor with its Danger section on iPad");
  });

  await check("Bulk delete deletes the allowed products and lists the ones kept, with why", async () => {
    const p = await fresh(phone);
    await signIn(p, "owner@e2e.test");
    await go(p, BASE + "/admin/products?status=ALL&view=table");
    // Six-line Wrasse and Skunk Cleaner Shrimp were never ordered; Regal Blue Tang was.
    for (const n of ["Six-line Wrasse", "Skunk Cleaner Shrimp", "Regal Blue Tang"]) await p.getByRole("checkbox", { name: `Select ${n}`, exact: true }).check();
    const bar = p.getByRole("region", { name: "Bulk actions" });
    await bar.getByText("3 selected").waitFor();
    await bar.getByRole("button", { name: "Delete", exact: true }).click();
    const confirm = p.getByRole("dialog", { name: "Delete 3 products?" });
    await confirm.getByText("Products that were ordered or are held stay, and you'll see which.").waitFor();
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await bar.getByText("2 products deleted.").waitFor();
    await bar.getByText("1 skipped:").waitFor();
    // The summary uses its short words for each reason, as bulk Publish does ("No photo").
    await bar.getByText("Regal Blue Tang: In orders", { exact: true }).waitFor();
    await p.getByRole("checkbox", { name: "Select Six-line Wrasse", exact: true }).waitFor({ state: "detached" });
    const names = await shownNames(p);
    expect(!names.includes("Six-line Wrasse") && !names.includes("Skunk Cleaner Shrimp"), "a deleted product is still listed");
    expect(names.includes("Regal Blue Tang"), "the ordered product was deleted");
    await noSidewaysScroll(p, "bulk delete summary on a phone");
  });

  await check("A product with one size saves without a size name, as Standard", async () => {
    await go(staff, BASE + "/admin/products/new");
    await staff.getByLabel("Product name").fill("Journey Glue Stick");
    await chooseCategory(staff, "Equipment");
    await size(staff, 1).getByLabel("Size name (optional)").waitFor();
    await size(staff, 1).getByLabel("Price (S$)", { exact: true }).fill("9.50");
    await staff.getByRole("button", { name: "Create product" }).click();
    await staff.waitForURL(/\/admin\/products\/(?!new$)[^/]+$/);
    await staff.getByRole("heading", { level: 1, name: "Journey Glue Stick" }).waitFor();
    expect((await size(staff, 1).getByLabel("Size name").inputValue()) === "Standard", "the one size wasn't saved as Standard");
  });

  await check("Pre-order: the switch asks for the wait, saves, and isn't offered for livestock", async () => {
    await go(staff, BASE + "/admin/products/new");
    await staff.getByLabel("Product name").fill("Journey Giant Cabinet");
    await chooseCategory(staff, "Equipment");
    await size(staff, 1).getByLabel("Price (S$)", { exact: true }).fill("1200");
    await staff.getByLabel("Pre-order", { exact: false }).first().check();
    await staff.getByRole("button", { name: "Create product" }).click();
    await staff.getByText("Say how long the pre-order wait usually is", { exact: false }).waitFor();
    await staff.getByLabel("Expected wait").fill("usually 3–4 weeks");
    await staff.getByRole("button", { name: "Create product" }).click();
    await staff.waitForURL(/\/admin\/products\/(?!new$)[^/]+$/);
    await staff.getByRole("heading", { level: 1, name: "Journey Giant Cabinet" }).waitFor();
    expect(await staff.getByLabel("Pre-order", { exact: false }).first().isChecked(), "the pre-order switch wasn't saved");
    expect((await staff.getByLabel("Expected wait").inputValue()) === "usually 3–4 weeks", "the wait wasn't saved");
    // Livestock is never ordered in: the switch isn't there for a fish.
    await go(staff, BASE + "/admin/products/new");
    await chooseCategory(staff, "Tangs");
    expect(
      (await staff.getByLabel("Expected wait").count()) === 0 && (await staff.getByText("Ordered in for each customer", { exact: false }).count()) === 0,
      "pre-order offered for livestock",
    );
  });

  await check("No JavaScript errors during the product journeys", async () => {
    const all = [...errors, ...strayLoadFailed()];
    expect(all.length === 0, all.slice(0, 3).join(" | "));
  });

  await browser.close();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed (${BROWSER})`);
  process.exit(failed ? 1 : 0);
})();
