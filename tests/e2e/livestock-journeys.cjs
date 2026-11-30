/**
 * Coral journeys (Phase 3 Part 1): adding corals on iPad and phone, the board, in-store sales and undo.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start
 *   BASE_URL=http://localhost:3000 node tests/e2e/livestock-journeys.cjs      (BROWSER=webkit for Safari's engine)
 * Re-run e2e:setup before each run. Exits non-zero if any check fails.
 */
const { readFileSync } = require("node:fs");
const playwright = require("playwright");
const { totp } = require("./lib/totp.cjs");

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

async function noSidewaysScroll(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow <= 0, `${label}: ${overflow}px wider than the screen`);
}

(async () => {
  const browser = await playwright[BROWSER].launch();
  const errors = [];
  const fresh = async (opts) => {
    const page = await (await browser.newContext(opts)).newPage();
    pages.push(page);
    // Safari's engine logs "… ?_rsc=… due to access control checks" when Next.js cancels a background
    // prefetch because the page navigated first. That is browser noise, not an app error.
    const benign = (t) => /401|403|404|429|Failed to load resource/.test(t) || /_rsc=.*due to access control checks/.test(t);
    page.on("pageerror", (e) => !/_rsc=.*due to access control checks/.test(e.message) && errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !benign(m.text()) && errors.push(m.text()));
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
    await staff.getByRole("button", { name: "Publish now" }).click();
    await staff.waitForURL(/\/admin\/livestock\/CF-SFT-0053$/);
    await noSidewaysScroll(staff, "coral detail on a phone");
  });

  await check("Staff can't change the price of a published coral", async () => {
    await staff.goto(BASE + "/admin/livestock/CF-SPS-0143");
    expect(await staff.getByLabel("Price (S$)").isDisabled(), "price is editable for staff");
    await staff.getByText("Ask the Owner to change prices").waitFor();
  });

  await check("No sideways scrolling on a phone for the board and new coral", async () => {
    await staff.goto(BASE + "/admin/livestock");
    await noSidewaysScroll(staff, "board on a phone");
    await staff.goto(BASE + "/admin/livestock/new");
    await noSidewaysScroll(staff, "new coral on a phone");
  });

  await check("Photos aren't reachable signed out", async () => {
    expect(photoUrl, "no photo URL captured");
    const anon = await browser.newContext();
    const res = await anon.request.get(BASE + photoUrl);
    expect(res.status() === 404, `status ${res.status()}`);
    await anon.close();
  });

  await check("No JavaScript errors during the coral journeys", async () => {
    expect(errors.length === 0, errors.slice(0, 3).join(" | "));
  });

  await browser.close();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed (${BROWSER})`);
  process.exit(failed ? 1 : 0);
})();
