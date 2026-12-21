/**
 * Coral journeys (Phase 3 Part 1): adding corals on iPad and phone, the board, in-store sales and undo.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start
 *   BASE_URL=http://localhost:3000 node tests/e2e/livestock-journeys.cjs      (BROWSER=webkit for Safari's engine)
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
async function check(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", `${name}: ${e.message.split("\n")[0]}`]);
    // Keep a picture of every open page for the failure (test-results/ is uploaded by CI on failure).
    for (const [i, p] of pages.entries()) await p.screenshot({ path: `test-results/livestock-${results.length}-${i}.png`, fullPage: true }).catch(() => {});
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

/** Opens a page and waits until it has settled, so a navigation the app started itself can't cut it short. */
async function go(page, url) {
  await page.waitForLoadState("networkidle");
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector("[data-hydrates]") || document.querySelector('[data-hydrates][data-ready="true"]'));
}

async function noSidewaysScroll(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow <= 0, `${label}: ${overflow}px wider than the screen`);
}

(async () => {
  const browser = await playwright[BROWSER].launch();
  const errors = [];
  const loadFailed = [];
  const strayLoadFailed = () => loadFailed.filter((l) => !l.navAt.some((n) => Math.abs(n - l.at) <= 1500)).map(() => "Load failed");
  const fresh = async (opts) => {
    const page = await (await browser.newContext(opts)).newPage();
    pages.push(page);
    // Safari's engine logs "… ?_rsc=… due to access control checks" when Next.js cancels a background
    // prefetch because the page navigated first. That is browser noise, not an app error.
    const benign = (t) => /401|403|404|429|Failed to load resource/.test(t) || /_rsc=.*due to access control checks/.test(t);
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
  const ipad = devices["iPad Pro 11"];
  const phone = devices["iPhone 13"];
  let photoUrl;

  const owner = await fresh(ipad);
  await signIn(owner, "owner@e2e.test");

  await check("Owner adds a coral on iPad: photo, species, price, draft, then publish", async () => {
    await owner.goto(BASE + "/admin/livestock/new");
    await owner.getByLabel("Choose from library").setInputFiles("public/photos/hammer-green.jpg");
    await owner.getByText("Smaller than recommended for zoom").first().waitFor();
    await owner.getByLabel("Species").fill("Hammer");
    await owner.getByRole("option", { name: /Hammer Coral/ }).click();
    await owner.getByLabel("Price (S$)").fill("120");
    await owner.getByLabel("Approximate size (optional)").fill("6 cm");
    // The notes are public on the shop's coral page, and the field says so.
    await owner.getByText("Shown on the shop.", { exact: true }).waitFor();
    expect((await owner.getByLabel("Notes for this piece (optional)").getAttribute("aria-describedby")) === "notes-hint", "the hint isn't tied to the field");
    await owner.getByRole("button", { name: "Save as draft" }).click();
    await owner.waitForURL(/\/admin\/livestock\/CF-LPS-0091$/);
    expect(await owner.getByRole("heading", { level: 1, name: /CF-LPS-0091/ }).isVisible(), "new coral ID missing from the heading");
    photoUrl = await owner.locator("img[src^='/api/media/']").first().getAttribute("src");
    await owner.getByRole("button", { name: "Publish" }).click();
    await owner.getByTestId("coral-status").filter({ hasText: "Available" }).waitFor();
    await noSidewaysScroll(owner, "coral detail on iPad");
  });

  await check("Searching from any tab finds a coral by ID across every status", async () => {
    await owner.goto(BASE + "/admin/livestock?status=RESERVED");
    await owner.getByLabel("Search by ID or species").fill("0142");
    await owner.getByLabel("Search by ID or species").press("Enter");
    await owner.waitForURL(/q=0142/);
    await owner.getByText("CF-SPS-0142").first().waitFor();
  });

  await check("Board tabs and search find a coral by ID", async () => {
    await owner.goto(BASE + "/admin/livestock");
    await owner.getByRole("link", { name: /^Reserved/ }).click();
    await owner.waitForURL(/status=RESERVED/);
    await owner.getByText("CF-SPS-0139").first().waitFor();
    expect((await owner.getByText("CF-SPS-0142").count()) === 0, "an available coral shows under Reserved");
    await owner.getByRole("link", { name: /^All/ }).click();
    await owner.waitForURL(/status=ALL/);
    await owner.getByLabel("Search by ID or species").fill("0142");
    await owner.getByLabel("Search by ID or species").press("Enter");
    await owner.getByText("CF-SPS-0142").first().waitFor();
    await noSidewaysScroll(owner, "board on iPad");
  });

  await check("Mark sold in store asks for confirmation and records the price", async () => {
    await owner.goto(BASE + "/admin/livestock/CF-SPS-0142");
    await owner.getByText("Shown on the shop.", { exact: true }).waitFor();
    await owner.getByRole("button", { name: "Mark sold in store" }).click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByText("Mark CF-SPS-0142 as sold in store?").waitFor();
    await dialog.getByLabel("Price paid (S$)").fill("80");
    await dialog.getByRole("button", { name: "Mark sold" }).click();
    await owner.getByTestId("coral-status").filter({ hasText: "Sold" }).waitFor();
    await owner.getByText("Sold in store for S$80.00").first().waitFor();
  });

  await check("Owner undoes an in-store sale; the ID stays", async () => {
    await owner.getByRole("button", { name: "Undo sale" }).click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByLabel("Why are you undoing this?").fill("Marked the wrong frag");
    await dialog.getByRole("button", { name: "Undo sale" }).click();
    await owner.getByTestId("coral-status").filter({ hasText: "Available" }).waitFor();
    expect(owner.url().endsWith("/admin/livestock/CF-SPS-0142"), "the coral's address changed");
    await owner.getByText("In-store sale undone: Marked the wrong frag").waitFor();
  });

  await check("A coral in a checkout can't be marked sold", async () => {
    await owner.goto(BASE + "/admin/livestock/CF-SPS-0139");
    await owner.getByText("CF-10043").first().waitFor();
    expect((await owner.getByRole("button", { name: "Mark sold in store" }).count()) === 0, "mark sold offered on a reserved coral");
  });

  const shownCodes = (page) => page.locator("[data-coral-code]").evaluateAll((els) => els.map((e) => e.getAttribute("data-coral-code")));

  await check("Category SPS, then Acropora, narrows the board and keeps the tab", async () => {
    await owner.goto(BASE + "/admin/livestock?status=ALL");
    await owner.getByRole("button", { name: /^Filter by category/ }).click();
    await owner.getByRole("checkbox", { name: "SPS", exact: true }).check();
    await owner.getByRole("button", { name: "Apply" }).click();
    await owner.waitForURL(/cat=/);
    const sps = await shownCodes(owner);
    expect(sps.length > 0 && sps.every((c) => c.startsWith("CF-SPS-")), `not all SPS: ${sps.slice(0, 5)}`);
    await owner.getByRole("button", { name: /^Filter by category/ }).click();
    await owner.getByRole("checkbox", { name: "SPS", exact: true }).uncheck();
    await owner.getByRole("checkbox", { name: "Acropora", exact: true }).check();
    await owner.getByRole("button", { name: "Apply" }).click();
    await owner.getByText("Category: Acropora").waitFor();
    const acro = await shownCodes(owner);
    expect(acro.length > 0 && acro.length <= sps.length, `Acropora ${acro.length} vs SPS ${sps.length}`);
    await owner.getByRole("link", { name: /^Sold/ }).click();
    await owner.waitForURL(/status=SOLD/);
    expect(owner.url().includes("cat="), "the category was dropped when changing tab");
    await noSidewaysScroll(owner, "filtered board on iPad");
  });

  await check("Sorting by price both ways in the table", async () => {
    await owner.goto(BASE + "/admin/livestock?status=ALL&view=table");
    const prices = () => owner.locator("tr[data-price]").evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-price"))));
    await owner.getByRole("button", { name: "Price", exact: true }).click();
    await owner.getByRole("button", { name: "Sort low to high" }).click();
    await owner.waitForURL(/sort=price&dir=asc/);
    const up = await prices();
    expect(up.length > 2 && up.every((v, i) => i === 0 || up[i - 1] <= v), `not ascending: ${up.slice(0, 6)}`);
    await owner.getByRole("button", { name: /^Price, sorted/ }).click();
    await owner.getByRole("button", { name: "Sort high to low" }).click();
    await owner.waitForURL(/sort=price&dir=desc/);
    const down = await prices();
    expect(
      down.every((v, i) => i === 0 || down[i - 1] >= v),
      `not descending: ${down.slice(0, 6)}`,
    );
  });

  await check("A column filter shows a chip; removing it restores the list", async () => {
    await owner.goto(BASE + "/admin/livestock?status=ALL&view=table");
    const before = (await shownCodes(owner)).length;
    await owner.getByRole("button", { name: "Price", exact: true }).click();
    await owner.getByLabel("From (S$)").fill("80");
    await owner.getByLabel("To (S$)").fill("90");
    await owner.getByRole("button", { name: "Apply" }).click();
    await owner.waitForURL((u) => u.searchParams.get("price") === "80~90");
    await owner.getByText("Price: S$80.00 – S$90.00").waitFor();
    const narrowed = await owner.locator("tr[data-price]").evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-price"))));
    expect(narrowed.length < before && narrowed.every((v) => v >= 8000 && v <= 9000), `prices ${narrowed}`);
    await owner.getByRole("button", { name: "Remove Price filter" }).click();
    await owner.waitForURL((u) => !u.searchParams.has("price"));
    await owner
      .locator("[data-coral-code]")
      .nth(before - 1)
      .waitFor();
    expect((await shownCodes(owner)).length === before, "the list didn't come back");
  });

  await check("Clearing the Status column filter shows every status, not just Available", async () => {
    await owner.goto(BASE + "/admin/livestock?status=ALL&view=table");
    expect((await owner.getByRole("button", { name: "Status", exact: true }).count()) === 1, "Status header looks filtered on All");
    await owner.getByRole("button", { name: "Status", exact: true }).click();
    await owner.getByRole("checkbox", { name: "Sold", exact: true }).check();
    await owner.getByRole("button", { name: "Apply" }).click();
    await owner.waitForURL((u) => u.searchParams.get("status") === "SOLD");
    await owner.getByRole("button", { name: /^Status, filtered/ }).click();
    await owner.getByRole("button", { name: "Clear" }).click();
    await owner.waitForURL((u) => u.searchParams.get("status") === "ALL");
    await owner.locator('nav[aria-label="Status"] a[aria-current="page"]', { hasText: "All" }).waitFor();
  });

  await check("A filter the server ignores doesn't mark the column", async () => {
    await owner.goto(BASE + "/admin/livestock?status=ALL&view=table&price=abc");
    expect((await owner.getByRole("button", { name: "Price", exact: true }).count()) === 1, "Price header looks filtered for price=abc");
    await owner.setViewportSize({ width: 600, height: 900 });
    await owner.reload();
    expect((await owner.getByRole("button", { name: "Filters", exact: true }).count()) === 1, "Filters shows a count for price=abc");
    await owner.setViewportSize(ipad.viewport);
  });

  await check("Filter controls are at least 44 px to tap", async () => {
    await owner.goto(BASE + "/admin/livestock?status=ALL&view=table&price=80~90");
    const remove = await owner.getByRole("button", { name: "Remove Price filter" }).boundingBox();
    expect(remove && remove.width >= 44 && remove.height >= 44, `chip remove button ${remove && remove.width}x${remove && remove.height}`);
    const head = await owner.getByRole("button", { name: /^Price, filtered/ }).boundingBox();
    expect(head && head.height >= 44, `header trigger height ${head && head.height}`);
  });

  await check("Export downloads the rows shown", async () => {
    await owner.goto(BASE + "/admin/livestock?status=ALL&view=table&sort=price&dir=desc");
    const shown = await shownCodes(owner);
    const [download] = await Promise.all([owner.waitForEvent("download"), owner.getByRole("link", { name: "Export to Excel" }).click()]);
    expect(/^coral-fanatics-corals-\d{4}-\d{2}-\d{2}\.xlsx$/.test(download.suggestedFilename()), `file name ${download.suggestedFilename()}`);
    mkdirSync("test-results", { recursive: true });
    const file = `test-results/${BROWSER}-export.xlsx`;
    await download.saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ids = wb.worksheets[0].getColumn(1).values.slice(2);
    expect(JSON.stringify(ids) === JSON.stringify(shown), `sheet ${ids.slice(0, 4)} vs screen ${shown.slice(0, 4)}`);
  });

  const staff = await fresh(phone);
  await signIn(staff, "staff@e2e.test");

  await check("Staff add a coral on a phone with a new species", async () => {
    await staff.goto(BASE + "/admin/livestock/new");
    await staff.getByLabel("Choose from library").setInputFiles("public/photos/ricordea-yuma-orange.jpg");
    await staff.getByRole("img", { name: /Photo 1/ }).waitFor();
    await staff.getByRole("button", { name: "New species" }).click();
    const dialog = staff.getByRole("dialog");
    await dialog.getByLabel("Species name").fill("Green Toadstool Leather");
    await dialog.getByLabel("Category").selectOption({ label: "Soft corals › Mushrooms" });
    await dialog.getByRole("button", { name: "Create species" }).click();
    await dialog.waitFor({ state: "detached" });
    expect((await staff.getByLabel("Species").inputValue()) === "Green Toadstool Leather", "new species not selected");
    await staff.getByLabel("Price (S$)").fill("45");
    // Staff publish new corals with "Publish" alone, "Change prices" off (the owner's decision, 2 Dec).
    await staff.getByRole("button", { name: "Publish now" }).click();
    await staff.waitForURL(/\/admin\/livestock\/CF-SFT-0053$/);
    await staff.getByTestId("coral-status").filter({ hasText: "Available" }).waitFor();
    expect((await staff.getByText("Ask the Owner to publish").count()) === 0, "the old Ask the Owner copy is still shown");
    await noSidewaysScroll(staff, "coral detail on a phone");
  });

  await check("Staff can't change the price of a published coral", async () => {
    await staff.goto(BASE + "/admin/livestock/CF-SPS-0143");
    expect(await staff.getByLabel("Price (S$)").isDisabled(), "price is editable for staff");
    await staff.getByText("Ask the Owner to change prices").waitFor();
  });

  await check("Staff move a coral to Yishun on a phone; its history says so", async () => {
    await staff.goto(BASE + "/admin/livestock/CF-SPS-0143");
    await staff.getByText("At Changi Road (Hexacube)").first().waitFor();
    await staff.getByLabel("Move to outlet").selectOption({ label: "Yishun" });
    await staff.getByRole("button", { name: "Move", exact: true }).click();
    await staff.getByText("CF-SPS-0143 is now at Yishun.").waitFor();
    await staff.locator("[data-coral-outlet]").filter({ hasText: "At Yishun" }).waitFor();
    await staff.getByText("Moved from Changi Road (Hexacube) to Yishun").first().waitFor();
    await noSidewaysScroll(staff, "coral page after a move");
  });

  await check("The board's Outlet filter shows only the pieces at Yishun", async () => {
    await staff.goto(BASE + "/admin/livestock?status=ALL&view=table&outlet=outlet_yishun");
    const outlets = await staff.locator("[data-outlet-cell]").allInnerTexts();
    expect(outlets.length > 0, "no pieces at Yishun");
    expect(
      outlets.every((t) => t.trim() === "Yishun"),
      `the Yishun filter shows ${[...new Set(outlets)].join(", ")}`,
    );
    await staff.getByText("Outlet: Yishun").first().waitFor();
  });

  await check("No sideways scrolling on a phone for the board and new coral", async () => {
    await staff.goto(BASE + "/admin/livestock");
    await noSidewaysScroll(staff, "board on a phone");
    await staff.goto(BASE + "/admin/livestock/new");
    await noSidewaysScroll(staff, "new coral on a phone");
  });

  await check("On a phone, the Filters panel sets a filter and a sort", async () => {
    await staff.goto(BASE + "/admin/livestock?status=ALL&view=table");
    await noSidewaysScroll(staff, "table on a phone");
    await staff.getByRole("button", { name: /^Filters/ }).click();
    const panel = staff.getByRole("dialog");
    await panel.getByLabel("Sort by").selectOption({ label: "Price, low to high" });
    await panel.getByLabel("Price from (S$)").fill("50");
    await panel.getByRole("button", { name: "Show results" }).click();
    await staff.waitForURL((u) => u.searchParams.get("sort") === "price" && u.searchParams.get("price") === "50~");
    await staff.getByText("Price: from S$50.00").waitFor();
    await noSidewaysScroll(staff, "filtered table on a phone");
  });

  await check("From the bare Livestock address, the Filters panel keeps the Available default", async () => {
    await staff.goto(BASE + "/admin/livestock");
    await staff.getByRole("button", { name: /^Filters/ }).click();
    const panel = staff.getByRole("dialog");
    expect(await panel.getByRole("checkbox", { name: "Available", exact: true }).isChecked(), "Available isn't ticked for the Available tab");
    await panel.getByRole("checkbox", { name: "SPS", exact: true }).check();
    await panel.getByRole("button", { name: "Show results" }).click();
    await staff.waitForURL((u) => u.searchParams.has("cat"));
    expect(new URL(staff.url()).searchParams.get("status") === "AVAILABLE", `status became ${new URL(staff.url()).searchParams.get("status")}`);
  });

  await check("Clear all in the phone panel also clears the search", async () => {
    await staff.goto(BASE + "/admin/livestock?status=SOLD&view=table&q=acro&price=50~");
    await staff.getByRole("button", { name: /^Filters/ }).click();
    await staff.getByRole("dialog").getByRole("button", { name: "Clear all" }).click();
    await staff.waitForURL((u) => !u.searchParams.has("q") && !u.searchParams.has("price"));
    const u = new URL(staff.url());
    expect(u.searchParams.get("status") === "SOLD" && u.searchParams.get("view") === "table", `kept status/view: ${u.search}`);
  });

  await check("Owner gives Fish a code and lists a unique fish", async () => {
    await go(owner, BASE + "/admin/categories");
    await owner.getByRole("button", { name: "Add ID code for Fish" }).click();
    const code = owner.getByRole("dialog").getByLabel("ID code");
    expect((await code.getAttribute("placeholder")) === "FSH", "FSH not suggested in the code field");
    await code.fill("fsh");
    await owner.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await owner.getByText("Code saved.").waitFor();
    await owner.getByRole("dialog").waitFor({ state: "detached" });
    // The category row shows the code once the page has refreshed.
    await owner.getByRole("button", { name: "Change ID code for Fish" }).waitFor();
    await go(owner, BASE + "/admin/livestock/new");
    await owner.getByLabel("Choose from library").setInputFiles("public/photos/hammer-green.jpg");
    await owner.getByText("Smaller than recommended for zoom").first().waitFor();
    await owner.getByRole("button", { name: "New species" }).click();
    const dialog = owner.getByRole("dialog");
    await dialog.getByLabel("Species name").fill("Yellow Tang");
    await dialog.getByLabel("Category").selectOption({ label: "Fish" });
    await dialog.getByRole("button", { name: "Create species" }).click();
    await dialog.waitFor({ state: "detached" });
    await owner.getByLabel("Price (S$)").fill("55");
    await owner.getByRole("button", { name: "Save as draft" }).click();
    await owner.waitForURL(/\/admin\/livestock\/CF-FSH-0001$/);
    await go(owner, BASE + "/admin/livestock?status=DRAFT");
    await owner
      .getByRole("link", { name: /CF-FSH-0001/ })
      .first()
      .waitFor();
    await noSidewaysScroll(owner, "livestock board with a fish");
  });

  await check("Photos aren't reachable signed out", async () => {
    expect(photoUrl, "no photo URL captured");
    const anon = await browser.newContext();
    const res = await anon.request.get(BASE + photoUrl);
    expect(res.status() === 404, `status ${res.status()}`);
    await anon.close();
  });

  // ── Deleting (owner controls, 10 Dec): Owner and Developer only; an ID is never used again ──
  await check("The Owner deletes a coral; the next coral gets a new ID", async () => {
    // CF-LPS-0091 is the coral the first check added: never ordered, so it can go.
    await go(owner, BASE + "/admin/livestock/CF-LPS-0091");
    await owner.getByRole("button", { name: "Delete coral" }).click();
    const dialog = owner.getByRole("dialog", { name: "Delete CF-LPS-0091?" });
    await dialog.getByText("Its ID is never used again.", { exact: false }).waitFor();
    await dialog.getByRole("button", { name: "Delete coral" }).click();
    // The bare board address redirects to its Available default: wait for that, or the next goto races the redirect (WebKit).
    await owner.waitForURL(/\/admin\/livestock\?status=AVAILABLE$/);
    const res = await owner.goto(BASE + "/admin/livestock/CF-LPS-0091");
    expect(res.status() === 404, `the deleted coral's page returned ${res.status()}`);
    // The next LPS coral takes the next number, not the deleted one's.
    await go(owner, BASE + "/admin/livestock/new");
    await owner.getByLabel("Choose from library").setInputFiles("public/photos/hammer-green.jpg");
    await owner.getByText("Smaller than recommended for zoom").first().waitFor();
    await owner.getByLabel("Species").fill("Hammer");
    await owner.getByRole("option", { name: /Hammer Coral/ }).click();
    await owner.getByLabel("Price (S$)").fill("95");
    await owner.getByRole("button", { name: "Save as draft" }).click();
    await owner.waitForURL(/\/admin\/livestock\/CF-LPS-\d{4}$/);
    expect(owner.url().endsWith("/CF-LPS-0092"), `the next coral is ${owner.url().split("/").pop()}, not CF-LPS-0092`);
    // A coral in a checkout says why it stays instead of offering the button.
    await go(owner, BASE + "/admin/livestock/CF-SPS-0139");
    await owner.getByText("Held in a checkout right now, so it can't be deleted.").waitFor();
    expect((await owner.getByRole("button", { name: "Delete coral" }).count()) === 0, "a held coral offers Delete coral");
  });

  await check("The Owner deletes an empty species; one with corals says Delete or move its N corals first", async () => {
    await go(owner, BASE + "/admin/species/new");
    await owner.getByLabel("Species name").fill("Journey Empty Species");
    await owner.getByLabel("Category").selectOption({ label: "Soft corals › Mushrooms" });
    await owner.getByRole("button", { name: "Create species" }).click();
    await owner.waitForURL(/\/admin\/species\/(?!new$)[^/]+$/);
    await owner.getByRole("button", { name: "Delete species" }).click();
    const dialog = owner.getByRole("dialog", { name: "Delete Journey Empty Species?" });
    await dialog.getByRole("button", { name: "Delete species" }).click();
    await owner.waitForURL(/\/admin\/species$/);
    await owner.getByRole("heading", { level: 1, name: "Species" }).waitFor();
    expect((await owner.getByRole("link", { name: "Journey Empty Species", exact: true }).count()) === 0, "the deleted species is still listed");
    // Hammer Coral has corals: its Danger section says what to do first.
    await go(owner, BASE + "/admin/species?q=Hammer");
    await owner.getByRole("link", { name: "Hammer Coral", exact: true }).click();
    await owner.waitForURL(/\/admin\/species\/(?!new$)[^/]+$/);
    await owner.getByText(/^Delete or move its \d+ corals? first\.$/).waitFor();
    expect((await owner.getByRole("button", { name: "Delete species" }).count()) === 0, "a species with corals offers Delete species");
    await noSidewaysScroll(owner, "species page with its Danger section on iPad");
  });

  await check("No JavaScript errors during the coral journeys", async () => {
    const all = [...errors, ...strayLoadFailed()];
    expect(all.length === 0, all.slice(0, 3).join(" | "));
  });

  await browser.close();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed (${BROWSER})`);
  process.exit(failed ? 1 : 0);
})();
