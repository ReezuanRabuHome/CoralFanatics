/**
 * Phase 6 screenshots: the operations screens on desktop, iPad and phone, signed in as the Owner (who sees everything).
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST HITPAY_API_BASE=http://localhost:4010 HITPAY_API_KEY=e2e-hitpay-key \
 *     HITPAY_WEBHOOK_SALT=e2e-hitpay-salt EMAIL_TRANSPORT=log npm start
 *   DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 OUT=docs/design/phase6 node tests/e2e/phase6-screenshots.cjs
 *
 * Adds the journey orders first (`npm run e2e:setup -- --paid-orders`, paid and scheduled today, written straight to
 * the test database), then writes <n>-<screen>-<desktop|ipad|phone>.jpg: the Overview, the orders list, an order, its
 * packing slip, the customers list, a customer with the PDPA tools, Reports, Settings, the audit log and System; then
 * the outlets screens: Settings → Outlets, Inventory by outlet, a collection order with its moves, the livestock board
 * with its Outlet column, and the shop's outlet filter and "At Yishun".
 * Re-run e2e:setup before running it again.
 */
const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");
const { chromium, devices } = require("playwright");
const { totp } = require("./lib/totp.cjs");
const { testDatabaseUrl } = require("./lib/checkout-env.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "docs/design/phase6";
const { password: PASSWORD, secrets } = JSON.parse(fs.readFileSync(".e2e/totp.json", "utf8"));

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }],
  ["ipad", { ...devices["iPad Pro 11"] }],
  ["phone", { ...devices["iPhone 13"] }],
];

async function freshCode(secret) {
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 3000) await new Promise((r) => setTimeout(r, left + 200));
  return totp(secret);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const made = execSync("npm run -s e2e:setup -- --paid-orders", { env: { ...process.env, DATABASE_URL: testDatabaseUrl() }, encoding: "utf8" });
  const line = made.split("\n").find((l) => l.startsWith("PAID_ORDERS "));
  if (!line) throw new Error(`e2e:setup --paid-orders printed no order numbers:\n${made}`);
  const ORDERS = JSON.parse(line.slice("PAID_ORDERS ".length));

  const browser = await chromium.launch();
  try {
    for (const [name, opts] of contexts) {
      const context = await browser.newContext({ ...opts, reducedMotion: "reduce" });
      const page = await context.newPage();
      const settled = () => page.waitForFunction(() => [...document.querySelectorAll("[data-hydrates]")].every((e) => e.getAttribute("data-ready") === "true"));
      const shot = async (step, url, prepare) => {
        await page.goto(BASE + url, { waitUntil: "load" });
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => document.fonts.ready);
        await settled();
        if (prepare) await prepare();
        await page.waitForTimeout(400);
        const file = path.join(OUT, `${step}-${name}.jpg`);
        await page.screenshot({ path: file, type: "jpeg", quality: 80, fullPage: true });
        console.log(file);
      };

      await page.goto(BASE + "/admin/sign-in");
      await page.getByLabel("Email").fill("owner@e2e.test");
      await page.getByLabel("Password").fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL(/\/admin\/two-factor$/);
      await page.getByLabel("Code from your authenticator app").fill(await freshCode(secrets["owner@e2e.test"]));
      await page.getByRole("button", { name: "Verify" }).click();
      await page.waitForURL(BASE + "/admin");

      await shot("1-overview", "/admin");
      await shot("2-orders-list", "/admin/orders");
      await shot("3-order-detail", `/admin/orders/${ORDERS.slip}`);
      await shot("4-packing-slip", `/admin/orders/${ORDERS.slip}/packing-slip`);
      await shot("5-customers-list", "/admin/customers");
      await page.goto(BASE + "/admin/customers?q=Journey%20Packer");
      const customer = await page.locator("main [data-customer-id] a").filter({ visible: true }).first().getAttribute("href");
      await shot("6-customer-detail", customer);
      await shot("7-reports", "/admin/reports");
      await shot("8-settings", "/admin/settings");
      await shot("9-audit-log", "/admin/settings/audit", async () => {
        await page.locator("[data-audit-id]").filter({ visible: true }).first().getByText("Show details").click();
      });
      await shot("10-system", "/admin/system");
      // The outlets screens (outlets design, 2 Dec).
      await shot("11-outlets", "/admin/settings/outlets");
      await shot("12-inventory-outlets", "/admin/inventory");
      await shot("13-order-collection-moves", `/admin/orders/${ORDERS.collection}`);
      await shot("14-livestock-outlets", "/admin/livestock?status=ALL&view=table");
      await shot("15-shop-equipment-yishun", "/equipment?outlet=yishun");
      await shot("16-shop-coral", "/corals/sps/yellow-purple-acropora/cf-sps-0144");
      await context.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
