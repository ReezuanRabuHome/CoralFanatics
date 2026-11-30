/**
 * Phase 3 Part 1 screenshots for the owner (desktop, iPad, phone) and a recording of adding a coral on iPad.
 * Uses only the shop's real photos (public/photos/). Needs a freshly prepared TEST database and a server on it.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   BASE_URL=http://localhost:3000 OUT=docs/design/phase3 node tests/e2e/phase3-screenshots.cjs
 */
const { readFileSync, mkdirSync, renameSync, readdirSync, rmSync } = require("node:fs");
const path = require("node:path");
const { chromium, devices } = require("playwright");
const { totp } = require("./lib/totp.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "screenshots";
const { password, secrets } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));

// Real shop photos for the matching sample corals (docs/planning/placeholders.md, photo mapping).
const PHOTOS = [
  ["CF-SPS-0146", "acropora-lime.jpg"],
  ["CF-SPS-0145", "acropora-green-yellow-polyps.jpg"],
  ["CF-SPS-0144", "acropora-frag-yellow-purple.jpg"],
  ["CF-LPS-0089", "hammer-green.jpg"],
  ["CF-LPS-0090", "chalice-orange-teal.jpg"],
  ["CF-SFT-0051", "ricordea-yuma-orange.jpg"],
];

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }],
  ["ipad", { ...devices["iPad Pro 11"] }],
  ["phone", { ...devices["iPhone 13"] }],
];

async function signIn(page) {
  await page.goto(BASE + "/admin/sign-in");
  await page.getByLabel("Email").fill("owner@e2e.test");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/admin\/two-factor$/);
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 3000) await page.waitForTimeout(left + 200);
  await page.getByLabel("Code from your authenticator app").fill(totp(secrets["owner@e2e.test"]));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL(BASE + "/admin");
}

async function shot(page, name, ctxName, { full = ctxName === "desktop" } = {}) {
  await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelector("[data-prototype-marker]")?.remove());
  const file = path.join(OUT, `${name}-${ctxName}.jpg`);
  await page.screenshot({ path: file, type: "jpeg", quality: 82, fullPage: full });
  console.log(file);
}

(async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();

  // 1. Attach the real shop photos through the admin, as staff would.
  {
    const page = await (await browser.newContext(contexts[0][1])).newPage();
    await signIn(page);
    for (const [code, file] of PHOTOS) {
      await page.goto(`${BASE}/admin/livestock/${code}`);
      await page.getByLabel("Choose from library").setInputFiles(`public/photos/${file}`);
      await page.getByRole("button", { name: "Add 1 photo" }).click();
      await page.getByText("Photos added.").waitFor();
    }
    await page.context().close();
  }

  // 2. Screens on each device.
  for (const [ctxName, opts] of contexts) {
    const page = await (await browser.newContext(opts)).newPage();
    await signIn(page);
    await page.goto(BASE + "/admin/livestock");
    await shot(page, "livestock-board", ctxName);
    await page.goto(BASE + "/admin/livestock?status=ALL&view=table");
    await shot(page, "livestock-table", ctxName);
    // Filters: SPS and a price range, with the chips showing; then a header menu (or the phone panel).
    await page.goto(BASE + "/admin/livestock?status=ALL&view=table&price=50~200");
    await page.getByRole("button", { name: /^Filter by category/ }).click();
    await page.getByRole("checkbox", { name: "SPS", exact: true }).check();
    await page.getByRole("button", { name: "Apply" }).click();
    await page.getByText("Category: SPS").waitFor();
    await shot(page, "livestock-filtered", ctxName);
    if (ctxName === "phone") {
      await page.getByRole("button", { name: /^Filters/ }).click();
      await page.getByRole("dialog").waitFor();
      await shot(page, "livestock-filters", ctxName, { full: false });
    } else {
      await page.getByRole("button", { name: "Species", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await shot(page, "livestock-column-menu", ctxName, { full: false });
    }
    await page.keyboard.press("Escape");
    await page.goto(BASE + "/admin/livestock/CF-SPS-0146");
    await shot(page, "coral-detail", ctxName);
    await page.getByRole("button", { name: "Mark sold in store" }).click();
    await page.getByRole("dialog").waitFor();
    await shot(page, "mark-sold-confirm", ctxName, { full: false });
    await page.keyboard.press("Escape");
    await page.goto(BASE + "/admin/livestock/new");
    await page.getByLabel("Choose from library").setInputFiles("public/photos/acropora-green-yellow-polyps.jpg");
    await page.getByText("Uploaded").first().waitFor();
    await page.getByLabel("Species").fill("Green");
    await page.getByRole("option", { name: /Green & Gold Acropora/ }).click();
    await page.getByLabel("Price (S$)").fill("220");
    await shot(page, "new-coral", ctxName);
    await page.goto(BASE + "/admin/categories");
    await shot(page, "categories", ctxName);
    await page.goto(BASE + "/admin/species");
    await page.getByRole("link", { name: "Fox Flame Acropora" }).click();
    await page.waitForURL(/\/admin\/species\//);
    await shot(page, "species-edit", ctxName);
    await page.context().close();
  }

  // 3. A recording of adding a coral on iPad.
  {
    const dir = path.join(OUT, ".video");
    const ctx = await browser.newContext({ ...devices["iPad Pro 11"], recordVideo: { dir, size: { width: 834, height: 1194 } } });
    const page = await ctx.newPage();
    await signIn(page);
    await page.goto(BASE + "/admin/livestock");
    await page.waitForTimeout(1200);
    await page.getByRole("link", { name: "New coral" }).first().click();
    await page.waitForURL(/\/admin\/livestock\/new/);
    await page.waitForTimeout(800);
    await page.getByLabel("Choose from library").setInputFiles("public/photos/hammer-green.jpg");
    await page.getByText("Uploaded").first().waitFor();
    await page.waitForTimeout(1000);
    await page.getByLabel("Species").pressSequentially("Hammer", { delay: 120 });
    await page.waitForTimeout(600);
    await page.getByRole("option", { name: /Hammer Coral/ }).click();
    await page.getByLabel("Price (S$)").pressSequentially("120", { delay: 150 });
    await page.getByLabel("Approximate size (optional)").pressSequentially("6 cm", { delay: 120 });
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Publish now" }).click();
    await page.waitForURL(/\/admin\/livestock\/CF-LPS-/);
    await page.waitForTimeout(2500);
    await ctx.close();
    const video = readdirSync(dir).find((f) => f.endsWith(".webm"));
    renameSync(path.join(dir, video), path.join(OUT, "new-coral-ipad.webm"));
    rmSync(dir, { recursive: true, force: true });
    console.log(path.join(OUT, "new-coral-ipad.webm"));
  }
  await browser.close();
})();
