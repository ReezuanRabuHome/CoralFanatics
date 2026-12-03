/**
 * Screenshots for version 2 of the owner review file (docs/owner-review/coral-fanatics-review.html): the screens
 * version 1 could only describe in text.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST HITPAY_API_BASE=http://localhost:4010 HITPAY_API_KEY=e2e-hitpay-key \
 *     HITPAY_WEBHOOK_SALT=e2e-hitpay-salt HOLD_MINUTES=15 EMAIL_TRANSPORT=log npm start
 *   DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 OUT=docs/design/owner-review-v2 node tests/e2e/owner-review-screenshots.cjs
 *
 * Writes, on desktop and phone: checkout with "Collect from" (Yishun chosen) and with delivery and its fee line; one
 * paid order through the fake HitPay (desktop). Then, as the Owner: Products > Import (empty and with the template's
 * preview), Help, the product editor and the new-coral form. Then the order emails: the paid order's confirmation,
 * "ready for collection", "out for delivery" and "cancelled" (from the e2e:setup --paid-orders orders), sent by the
 * worker to .emails/ (EMAIL_TRANSPORT=log) and rendered offline in the browser.
 * The script starts the fake HitPay and the worker itself. Test data only. Re-run e2e:setup before running it again.
 * TOTP_FILE overrides .e2e/totp.json (the test users' password and two-factor secrets).
 */
const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");
const { chromium, devices } = require("playwright");
const { totp } = require("./lib/totp.cjs");
const { startFakeHitPay, startWorker, testDatabaseUrl } = require("./lib/checkout-env.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "docs/design/owner-review-v2";
const { password: PASSWORD, secrets } = JSON.parse(fs.readFileSync(process.env.TOTP_FILE || ".e2e/totp.json", "utf8"));
/** Words that must not appear on any screen in the owner's file. */
const FORBIDDEN = /claude|anthropic|openai|generated|generator|\bAI\b/i;

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, "10.67.0.1"],
  ["phone", { ...devices["iPhone 13"] }, "10.67.0.2"],
];

async function freshCode(secret) {
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 3000) await new Promise((r) => setTimeout(r, left + 200));
  return totp(secret);
}

async function settle(page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => [...document.querySelectorAll("[data-hydrates]")].every((e) => e.getAttribute("data-ready") === "true"));
  await page.addStyleTag({ content: "html{scroll-behavior:auto !important}" });
}

async function go(page, url) {
  await page.goto(BASE + url, { waitUntil: "load" });
  await settle(page);
}

function shooter(page, name) {
  return async (step, { full = true } = {}) => {
    await page.waitForTimeout(600);
    const text = await page.evaluate(() => document.body.innerText);
    const m = text.match(FORBIDDEN);
    if (m) throw new Error(`${step}-${name} shows "${m[0]}"`);
    const file = path.join(OUT, `${step}-${name}.jpg`);
    await page.screenshot({ path: file, type: "jpeg", quality: 80, fullPage: full });
    console.log(file);
  };
}

async function signIn(page) {
  await page.goto(BASE + "/admin/sign-in");
  await page.getByLabel("Email").fill("owner@e2e.test");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/admin\/two-factor$/);
  await page.getByLabel("Code from your authenticator app").fill(await freshCode(secrets["owner@e2e.test"]));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL(BASE + "/admin");
}

/** Presses an order's Advance button and confirms it (the customer is emailed). */
async function advance(page, button, status) {
  await page.getByRole("button", { name: button, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: button, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByTestId("fulfilment-status").filter({ hasText: status }).waitFor();
  await settle(page);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const startedAt = Date.now();
  const made = execSync("npm run -s e2e:setup -- --paid-orders", { env: { ...process.env, DATABASE_URL: testDatabaseUrl() }, encoding: "utf8" });
  const line = made.split("\n").find((l) => l.startsWith("PAID_ORDERS "));
  if (!line) throw new Error(`e2e:setup --paid-orders printed no order numbers:\n${made}`);
  const ORDERS = JSON.parse(line.slice("PAID_ORDERS ".length));

  const fake = await startFakeHitPay(BASE);
  const worker = await startWorker();
  const browser = await chromium.launch();
  try {
    // 1. Checkout: "Collect from" and the delivery fee line.
    for (const [name, opts, ip] of contexts) {
      const context = await browser.newContext({ ...opts, reducedMotion: "reduce", extraHTTPHeaders: { "x-forwarded-for": ip } });
      const page = await context.newPage();
      const shot = shooter(page, name);
      const add = async (url) => {
        await go(page, url);
        await page.getByRole("button", { name: "Add to bag" }).filter({ visible: true }).first().click();
        await page.getByRole("dialog", { name: "Your bag" }).waitFor();
        await page.waitForTimeout(400);
      };
      if (name === "desktop") await add("/corals/sps/walt-disney-acropora/cf-sps-0141");
      await add("/equipment/alkalinity-test-kit");
      await page.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
      await page.waitForURL(/\/checkout\/?$/);
      await page.locator('form[data-ready="true"]').waitFor();
      await settle(page);
      await page.fill("#email", `${name}@example.com`);
      await page.fill("#name", "Alex Tan");
      await page.fill("#phone", "9123 4567");

      const collectFrom = page.getByRole("group", { name: "Collect from" });
      await collectFrom.getByText("Yishun", { exact: true }).click();
      if (name === "desktop") {
        await page.evaluate(() => window.scrollTo(0, 0));
        await shot("1-checkout-collect-from");
      } else {
        await collectFrom.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.evaluate(() => window.scrollBy(0, -150));
        await shot("1-checkout-collect-from", { full: false });
      }

      await page.getByText("Deliver to me", { exact: true }).click();
      await page.getByTestId("free-delivery").waitFor();
      if (name === "desktop") {
        await page.evaluate(() => window.scrollTo(0, 0));
        await shot("2-checkout-delivery-fee");
      } else {
        await page.getByTestId("free-delivery").evaluate((el) => el.scrollIntoView({ block: "center" }));
        await shot("2-checkout-delivery-fee", { full: false });
      }

      if (name === "desktop") {
        // Pay for a collection at Yishun, so the worker sends its confirmation email.
        await page.getByText("Collect in store", { exact: true }).click();
        await collectFrom.getByText("Yishun", { exact: true }).click();
        await page.getByRole("checkbox").check();
        await page.getByRole("button", { name: /^Pay S\$/ }).click();
        const panel = page.getByRole("dialog", { name: "Held for you while you pay" });
        await panel.waitFor();
        await panel.getByRole("link", { name: "Pay now" }).click();
        await page.waitForURL(/:4010\/checkout\//);
        await page.getByRole("button", { name: "Pay", exact: true }).click();
        await page.waitForURL(/\/checkout\/confirmation/, { timeout: 30_000 });
      }
      await context.close();
    }

    // 2. The admin screens, as the Owner.
    for (const [name, opts] of contexts) {
      const context = await browser.newContext({ ...opts, reducedMotion: "reduce" });
      const page = await context.newPage();
      const shot = shooter(page, name);
      await signIn(page);

      await go(page, "/admin/products/import");
      if (name === "desktop") await shot("3-import-empty");
      await page.locator("#import-file").setInputFiles("public/templates/products-import-template.csv");
      await page.locator("tr[data-import-line]").first().waitFor({ state: "attached" });
      await settle(page);
      await shot("4-import-preview");

      await go(page, "/admin/help");
      await shot("5-help", { full: name === "desktop" });

      await go(page, "/admin/products?status=ALL&view=table");
      await page.getByRole("link", { name: "Regal Blue Tang", exact: true }).filter({ visible: true }).first().click();
      await page.getByRole("heading", { level: 1, name: "Regal Blue Tang" }).waitFor();
      await settle(page);
      await shot("6-product-editor");

      await go(page, "/admin/livestock/new");
      await page.getByLabel("Choose from library").setInputFiles("public/photos/acropora-green-yellow-polyps.jpg");
      await page.getByText("Uploaded").first().waitFor();
      await page.getByLabel("Species").fill("Green");
      await page.getByRole("option", { name: /Green & Gold Acropora/ }).click();
      await page.getByLabel("Price (S$)").fill("220");
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot("7-new-coral");

      if (name === "desktop") {
        // The orders the emails come from.
        await go(page, `/admin/orders/${ORDERS.collection}`);
        await advance(page, "Mark preparing", "Preparing");
        await advance(page, "Mark ready for collection", "Ready for collection");
        await go(page, `/admin/orders/${ORDERS.delivery}`);
        await advance(page, "Mark preparing", "Preparing");
        await advance(page, "Mark out for delivery", "Out for delivery");
        await go(page, `/admin/orders/${ORDERS.slip}`);
        await page.getByRole("button", { name: "Cancel order" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        await dialog.getByLabel("Reason").fill("Out of stock at both outlets");
        await dialog.getByRole("button", { name: "Cancel order" }).click();
        await dialog.waitFor({ state: "detached" });
        await page.getByTestId("fulfilment-status").filter({ hasText: "Cancelled" }).waitFor();
      }
      await context.close();
    }

    // 3. The emails the worker wrote, rendered offline.
    const wanted = ["order-confirmation", "ready-for-collection", "out-for-delivery", "order-cancelled", "order-new-owner"];
    const found = new Map();
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      for (const f of fs.existsSync(".emails") ? fs.readdirSync(".emails") : []) {
        if (!f.endsWith(".html") || fs.statSync(path.join(".emails", f)).mtimeMs < startedAt) continue;
        const t = wanted.find((w) => f.includes(`-${w}-`));
        if (t && !found.has(t)) found.set(t, path.join(".emails", f));
      }
      if (wanted.slice(0, 4).every((t) => found.has(t))) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const context = await browser.newContext({ viewport: { width: 640, height: 900 }, deviceScaleFactor: 2 });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    for (const [i, t] of wanted.entries()) {
      const file = found.get(t);
      if (!file) {
        console.warn(`No ${t} email was written`);
        continue;
      }
      const html = fs.readFileSync(file, "utf8");
      await page.setContent(html, { waitUntil: "load" });
      await shooter(page, "email")(`8${String.fromCharCode(97 + i)}-${t}`);
    }
    await context.close();
  } finally {
    await browser.close();
    await worker.stop();
    await fake.stop();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
