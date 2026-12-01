/**
 * Phase 5 screenshots: the checkout steps on desktop and phone, with a real order through the fake HitPay.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST HITPAY_API_BASE=http://localhost:4010 HITPAY_API_KEY=e2e-hitpay-key \
 *     HITPAY_WEBHOOK_SALT=e2e-hitpay-salt EMAIL_TRANSPORT=log npm start          (the usual 15-minute hold reads best)
 *   BASE_URL=http://localhost:3000 OUT=docs/design/phase5 node tests/e2e/phase5-screenshots.cjs
 *
 * Writes <step>-<desktop|phone>.jpg: the form, the hold panel, the fake HitPay page, a failed payment with Try again,
 * the return page confirming (and once HitPay says paid), the confirmation, and order lookup. The script starts the
 * fake HitPay itself.
 */
const fs = require("node:fs");
const path = require("node:path");
const { chromium, devices } = require("playwright");
const { startFakeHitPay } = require("./lib/checkout-env.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "docs/design/phase5";

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, "/corals/sps/walt-disney-acropora/cf-sps-0141", "10.66.0.1"],
  ["phone", { ...devices["iPhone 13"] }, "/corals/sps/fox-flame-acropora/cf-sps-0142", "10.66.0.2"],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const fake = await startFakeHitPay(BASE);
  const browser = await chromium.launch();
  try {
    for (const [name, opts, coral, ip] of contexts) {
      const context = await browser.newContext({ ...opts, reducedMotion: "reduce", extraHTTPHeaders: { "x-forwarded-for": ip } });
      const page = await context.newPage();
      await page.clock.install();
      const shot = async (step, full = true) => {
        await page.waitForTimeout(700);
        const file = path.join(OUT, `${step}-${name}.jpg`);
        await page.screenshot({ path: file, type: "jpeg", quality: 80, fullPage: full });
        console.log(file);
      };
      const add = async (url) => {
        await page.goto(BASE + url, { waitUntil: "load" });
        await page.waitForLoadState("networkidle");
        await page.getByRole("button", { name: "Add to bag" }).filter({ visible: true }).first().click();
        await page.getByRole("dialog", { name: "Your bag" }).waitFor();
        await page.waitForTimeout(500);
      };
      await add(coral);
      await add("/equipment/alkalinity-test-kit");
      await page.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
      await page.waitForURL(/\/checkout\/?$/);
      await page.locator('form[data-ready="true"]').waitFor();
      const email = `${name}@example.com`;
      await page.fill("#email", email);
      await page.fill("#name", "Alex Tan");
      await page.fill("#phone", "9123 4567");
      await page.getByRole("checkbox").check();
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot("1-checkout-form");

      await page.getByRole("button", { name: /^Pay S\$/ }).click();
      const panel = page.getByRole("dialog", { name: "Held for you while you pay" });
      await panel.waitFor();
      const number = (await panel.locator("[data-order-number]").innerText()).trim();
      await shot("2-hold-panel", false);

      await panel.getByRole("link", { name: "Pay now" }).click();
      await page.waitForURL(/:4010\/checkout\//);
      await shot("3-hitpay-fake");

      await page.getByRole("button", { name: "Fail", exact: true }).click();
      await page.locator('[data-hold-mode="failed"]').waitFor();
      await shot("4-payment-failed");

      await page.getByRole("button", { name: "Try again" }).click();
      await page.waitForURL(/:4010\/checkout\//);
      await fake.post("/test/webhooks", { hold: true });
      await page.getByRole("button", { name: "Pay", exact: true }).click();
      await page.locator('[data-hold-mode="confirming"]').waitFor();
      await shot("5-return-confirming");
      await page.clock.fastForward(65_000);
      await page.locator('[data-hold-mode="received"]').waitFor({ timeout: 20_000 });
      await shot("6-return-payment-received");
      await fake.post("/test/webhooks", { hold: false });
      await page.clock.runFor(6_000);
      await page.waitForURL(/\/checkout\/confirmation/, { timeout: 20_000 });
      await page.getByRole("heading", { name: /^Thank you/ }).waitFor();
      await shot("7-confirmation");

      await page.goto(BASE + "/order-lookup", { waitUntil: "load" });
      await page.locator('form[data-ready="true"]').waitFor();
      await shot("8-order-lookup");
      await page.fill("#number", number);
      await page.fill("#email", email);
      await page.getByRole("button", { name: "Check order" }).click();
      await page.locator("[data-order-summary]").waitFor();
      await shot("9-order-lookup-result");
      await context.close();
    }
  } finally {
    await browser.close();
    await fake.stop();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
