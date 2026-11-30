/**
 * Admin journey checks: sign-in, two-factor, roles and Users & roles, from a staff member's point of view.
 *
 * Needs a server on the TEST database, prepared first:
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start
 *   BASE_URL=http://localhost:3000 node tests/e2e/admin-journeys.cjs
 * Re-run e2e:setup before each run (journeys change users). Exits non-zero if any check fails.
 */
const { readFileSync } = require("node:fs");
const { chromium, devices } = require("playwright");
const { totp } = require("./lib/totp.cjs");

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
  const browser = await chromium.launch();
  const errors = [];
  const fresh = async (opts = {}) => {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !/401|403|429|Failed to load resource/.test(m.text()) && errors.push(m.text()));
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

  await check("Phone: sign-in page fits without sideways scrolling", async () => {
    const p = await fresh({ ...devices["iPhone 13"] });
    await p.goto(BASE + "/admin/sign-in");
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow <= 0, `page is ${overflow}px wider than the screen`);
  });

  await check("No JavaScript errors during the admin journeys", async () => {
    expect(errors.length === 0, errors.slice(0, 3).join(" | "));
  });

  await browser.close();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
