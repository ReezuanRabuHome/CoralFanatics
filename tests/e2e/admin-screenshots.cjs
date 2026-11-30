/**
 * Admin screenshots (sign-in, two-factor setup, Overview, orders, livestock, a section page), desktop and phone.
 * Needs a freshly prepared TEST database (npm run e2e:setup) and a server on it.
 *
 *   BASE_URL=http://localhost:3000 OUT=docs/design/admin-rev4 node tests/e2e/admin-screenshots.cjs
 */
const { readFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");
const { chromium, devices } = require("playwright");
const { totp } = require("./lib/totp.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "screenshots";
const { password, secrets } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }],
  ["phone", { ...devices["iPhone 13"] }],
];

async function signIn(page, email) {
  await page.goto(BASE + "/admin/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

(async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const shot = async (page, name, ctxName) => {
    await page.waitForTimeout(600);
    // The floating site-wide prototype label covers content in still images; admin screens carry their own marker.
    await page.evaluate(() => document.querySelector("[data-prototype-marker]")?.remove());
    const file = path.join(OUT, `${name}-${ctxName}.jpg`);
    // Phone shots show one screen as the person sees it (full-page capture misplaces the fixed tab bar).
    await page.screenshot({ path: file, type: "jpeg", quality: 82, fullPage: ctxName === "desktop" });
    console.log(file);
  };
  for (const [ctxName, opts] of contexts) {
    // Signed out: the sign-in page.
    let page = await (await browser.newContext(opts)).newPage();
    await page.goto(BASE + "/admin/sign-in");
    await shot(page, "sign-in", ctxName);
    await page.context().close();

    // Two-factor setup, at the QR step (staff2 is asked to set it up only by this flow, so use the setup page directly).
    page = await (await browser.newContext(opts)).newPage();
    await signIn(page, "staff2@e2e.test");
    await page.waitForURL(BASE + "/admin");
    await page.goto(BASE + "/admin/two-factor/setup");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("img", { name: /QR code/ }).waitFor();
    await shot(page, "two-factor-setup", ctxName);
    await page.context().close();

    // Owner overview.
    page = await (await browser.newContext(opts)).newPage();
    await signIn(page, "owner@e2e.test");
    await page.waitForURL(/\/admin\/two-factor$/);
    const left = 30_000 - (Date.now() % 30_000);
    if (left < 3000) await page.waitForTimeout(left + 200);
    await page.getByLabel("Code from your authenticator app").fill(totp(secrets["owner@e2e.test"]));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(BASE + "/admin");
    await shot(page, "overview-owner", ctxName);
    for (const [name, url] of [
      ["orders", "/admin/orders"],
      ["order-detail", "/admin/orders/CF-10042"],
      ["livestock", "/admin/livestock"],
      ["section-reports", "/admin/reports"],
    ]) {
      await page.goto(BASE + url);
      await shot(page, name, ctxName);
    }
    await page.context().close();
  }
  await browser.close();
})();
