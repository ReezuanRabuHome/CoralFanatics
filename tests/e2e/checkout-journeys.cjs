/**
 * Checkout journeys (Phase 5): real orders, the fake HitPay, the webhook and the worker, from a shopper's side.
 *
 * The script starts the fake HitPay itself (its own process, port 4010) and a worker (every 2 seconds), and stops
 * both at the end. The app server must be started against the test database with the matching settings:
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup          (re-run before each run)
 *   npm run build
 *   DATABASE_URL=$DATABASE_URL_TEST HITPAY_API_BASE=http://localhost:4010 HITPAY_API_KEY=e2e-hitpay-key \
 *     HITPAY_WEBHOOK_SALT=e2e-hitpay-salt HOLD_MINUTES=1 EMAIL_TRANSPORT=log npm start
 *   DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 node tests/e2e/checkout-journeys.cjs   (BROWSER=webkit for Safari's engine)
 *
 * Test values only: never a real HitPay key or salt. HOLD_MINUTES=1 makes the hold-expiry journey take about a minute
 * (it runs, with the late-webhook and the no-webhook journeys, after the other checks; all three wait in real time
 * and never drive the page's clock). Each shopper gets their own address (X-Forwarded-For) so the per-visitor limits
 * don't meet. Exits non-zero if any check fails.
 */
const { existsSync, readdirSync, readFileSync, mkdirSync } = require("node:fs");
const playwright = require("playwright");
const { AxeBuilder } = require("@axe-core/playwright");
const { Client } = require("pg");
const { isNavigationAbortedFetch, FETCH_ABORTED_SAME_ORIGIN } = require("./lib/noise.cjs");
const { startFakeHitPay, startWorker, testDatabaseUrl } = require("./lib/checkout-env.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const BROWSER = process.env.BROWSER || "chromium";
const { password: PASSWORD } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));
const { devices } = playwright;
const desktop = { viewport: { width: 1440, height: 900 } };
const phone = devices["iPhone 13"];

const results = [];
const pages = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", `${name}: ${e.message.split("\n")[0]}`]);
    mkdirSync("test-results", { recursive: true });
    for (const [i, p] of pages.entries())
      if (!p.isClosed()) await p.screenshot({ path: `test-results/checkout-${results.length}-${i}.png`, fullPage: true }).catch(() => {});
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventually(what, fn, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}
const money = (cents) => `S$${(cents / 100).toFixed(2)}`;

(async () => {
  const db = new Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;

  // Memberships for the Member code checks (memberships design): TAN88 10% on everything, active today; OLD12 ended
  // yesterday; DRY15 15% on Equipment and Additives (the top-level categories, by id). Days are Singapore days.
  const sections = (await q(`SELECT id FROM "Category" WHERE "parentId" IS NULL AND slug IN ('equipment', 'additives') ORDER BY slug`)).map((r) => r.id);
  for (const [code, rate, covers, from, to] of [
    ["TAN88", 10, [], -30, 300],
    ["OLD12", 10, [], -400, -1],
    ["DRY15", 15, sections, -30, 300],
  ]) {
    await q(
      `INSERT INTO "Membership" (id, code, name, phone, "ratePercent", "coversAll", "coverSectionIds", "startsOn", "endsOn", "updatedAt")
       VALUES ($1, $2, 'E2E Member', '+6591230000', $3, $4, $5::text[],
         (now() AT TIME ZONE 'Asia/Singapore')::date + $6::int, (now() AT TIME ZONE 'Asia/Singapore')::date + $7::int, now())
       ON CONFLICT DO NOTHING`,
      [`e2e-member-${code.toLowerCase()}`, code, rate, covers.length === 0, covers, from, to],
    );
    await q(`INSERT INTO "MembershipCode" (code, "membershipId") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [code, `e2e-member-${code.toLowerCase()}`]);
  }
  const fake = await startFakeHitPay(BASE);
  const worker = await startWorker();
  const browser = await playwright[BROWSER].launch();
  const errors = [];
  const loadFailed = [];
  const strayLoadFailed = () => loadFailed.filter((l) => !l.navAt.some((n) => Math.abs(n - l.at) <= 1500)).map((l) => `${l.text} (no navigation within 1.5 s)`);

  /** A shopper in their own browser, with their own address for the per-visitor limits. */
  let visitor = 0;
  const fresh = async (opts) => {
    const context = await browser.newContext({ ...opts, extraHTTPHeaders: { "x-forwarded-for": `10.77.0.${++visitor}` } });
    const page = await context.newPage();
    page.visitorIp = `10.77.0.${visitor}`;
    pages.push(page);
    // 404s are expected here (the order status without its cookie); Safari's engine words aborted fetches its own way.
    const benign = (t) => /401|403|404|429|Failed to load resource/.test(t) || /_rsc=.*due to access control checks/.test(t);
    const navAt = [];
    page.on("framenavigated", (f) => f === page.mainFrame() && navAt.push(Date.now()));
    page.on("pageerror", (e) =>
      e.message === "Load failed" || FETCH_ABORTED_SAME_ORIGIN.test(e.message)
        ? loadFailed.push({ at: Date.now(), navAt, text: e.message })
        : !/_rsc=.*due to access control checks/.test(e.message) && errors.push(`${page.url()}: ${e.message}`),
    );
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      if (isNavigationAbortedFetch(m.text()) || FETCH_ABORTED_SAME_ORIGIN.test(m.text()))
        return void loadFailed.push({ at: Date.now(), navAt, text: m.text() });
      if (!benign(m.text())) errors.push(`${page.url()}: ${m.text()}`);
    });
    return page;
  };

  async function noSidewaysScroll(page, label) {
    // Against the screen's own width: on a phone, a page wider than the screen widens innerWidth with it.
    const width = page.viewportSize().width;
    const overflow = (await page.evaluate(() => document.documentElement.scrollWidth)) - width;
    expect(overflow <= 0, `${label}: ${overflow}px wider than the screen`);
  }

  /** Opens a product or coral page and adds it (optionally a size, a quantity) to the bag. */
  async function addToBag(page, path, { size, qty = 1, name } = {}) {
    await page.goto(BASE + path, { waitUntil: "load" });
    await page.waitForLoadState("networkidle");
    if (size) await page.getByRole("button", { name: size }).click();
    for (let i = 1; i < qty; i++) await page.getByRole("button", { name: "Increase quantity" }).filter({ visible: true }).first().click();
    await page.getByRole("button", { name: "Add to bag" }).filter({ visible: true }).first().click();
    const drawer = page.getByRole("dialog", { name: "Your bag" });
    await drawer.waitFor();
    if (name) await drawer.getByText(name).first().waitFor();
    return drawer;
  }

  /** From the open bag to a checkout form that is ready to use. */
  async function toCheckout(page) {
    await page.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
    await page.waitForURL(/\/checkout\/?$/);
    await page.locator('form[data-hydrates][data-ready="true"]').waitFor();
  }

  async function fillContact(page, { email, name = "Alex Tan", phone: tel = "9123 4567" }) {
    await page.fill("#email", email);
    await page.fill("#name", name);
    await page.fill("#phone", tel);
  }

  /** Presses Pay and waits for the hold panel; returns it and the order number. */
  async function placeOrder(page) {
    await page.getByRole("button", { name: /^Pay S\$/ }).click();
    const panel = page.getByRole("dialog", { name: "Held for you while you pay" });
    // Placing an order reserves stock and calls the (fake) HitPay; on a busy CI runner with WebKit this can take
    // longer than 15 s.
    await panel.waitFor({ timeout: 30_000 });
    const number = (await panel.locator("[data-order-number]").innerText()).trim();
    expect(/^CF-\d{5,}$/.test(number), `odd order number ${number}`);
    return { panel, number };
  }

  /** On the hold panel: Pay now, then the given button on the fake HitPay page. */
  async function payAtHitPay(page, panel, button = "Pay") {
    const href = await panel.getByRole("link", { name: "Pay now" }).getAttribute("href");
    expect(/^http:\/\/(localhost|127\.0\.0\.1):4010\/checkout\/fake_/.test(href || ""), `Pay now goes to ${href}`);
    await panel.getByRole("link", { name: "Pay now" }).click();
    await page.waitForURL(/:4010\/checkout\/fake_/);
    await page.getByRole("button", { name: button, exact: true }).click();
  }

  async function confirmationFor(page, number) {
    await page.waitForURL(new RegExp(`/checkout/confirmation\\?order=${number}$`), { timeout: 20_000 });
    await page.getByRole("heading", { name: /^Thank you/ }).waitFor();
    expect((await page.locator("[data-order-number]").innerText()).trim() === number, "another order number on the confirmation");
  }

  const orderRow = async (number) =>
    (await q(`SELECT status::text, "paymentStatus"::text AS paid, "totalCents" AS total FROM "Order" WHERE number = $1`, [number]))[0];
  const stock = async (slug, size) =>
    (
      await q(
        // A size's stock across every outlet (one row per outlet since the outlets design).
        `SELECT SUM(i."onHand")::int AS "onHand", SUM(i.reserved)::int AS reserved FROM "InventoryItem" i JOIN "ProductVariant" v ON v.id = i."variantId" JOIN "Product" p ON p.id = v."productId" WHERE p.slug = $1 AND v.name = $2`,
        [slug, size],
      )
    )[0];

  // Member codes (memberships design).
  const memberField = (p) => p.locator("#member-code");
  /** Types a code and presses Apply. */
  async function applyCode(p, code) {
    await memberField(p).fill(code);
    await p.getByRole("button", { name: "Apply", exact: true }).click();
  }
  const memberOrder = async (number) =>
    (await q(`SELECT "discountCents" AS discount, "memberCode" AS code, "totalCents" AS total FROM "Order" WHERE number = $1`, [number]))[0];

  /* ───────── Real time: waits out a one-minute hold (started near the end, below) ───────── */
  const startExpiry = () =>
    (async () => {
      const p = await fresh(desktop);
      await addToBag(p, "/corals/sps/yellow-purple-acropora/cf-sps-0144", { name: "Yellow & Purple Acropora" });
      await toCheckout(p);
      await fillContact(p, { email: "expiry@example.com", name: "Lee Wong" });
      await p.getByRole("checkbox").check();
      const { panel, number } = await placeOrder(p);
      const ends = Date.parse(await panel.getAttribute("data-hold-ends-at"));
      expect(ends - Date.now() < 90_000, "the hold is longer than a minute: start the server with HOLD_MINUTES=1");
      expect((await panel.locator("[data-status-flip]").getAttribute("data-status")) === "RESERVED", "the coral isn't shown held");
      return { p, panel, number, ends };
    })();

  /* ───────── Real time: a payment whose webhook is held back past the hold's end ───────── */
  // The shopper pays at once, but HitPay's webhook for this order alone is held back (the fake's per-order hold) until
  // after the worker has released the hold. The return page must never say the order wasn't paid; it shows
  // "Payment received, confirming…" from HitPay's own word, and the confirmation once the late webhook arrives.
  const unpaidWords = /wasn.t paid|weren.t charged|not charged|Nothing was charged|hold has ended/i;
  /** Every text change on every page this shopper sees is checked against `words`; returns what matched. */
  async function watchWords(page, words) {
    const said = [];
    await page.exposeFunction("__cfSaid", (t) => said.push(t));
    await page.addInitScript((source) => {
      const re = new RegExp(source, "i");
      const look = () => {
        const t = document.body ? document.body.innerText : "";
        if (re.test(t)) window.__cfSaid(t.slice(0, 300));
      };
      new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
      document.addEventListener("DOMContentLoaded", look);
    }, words.source);
    return said;
  }
  const startLate = () =>
    (async () => {
      const p = await fresh(desktop);
      // Words saying the order wasn't paid, on any page this shopper sees.
      const said = await watchWords(p, unpaidWords);
      await addToBag(p, "/corals/lps/orange-teal-chalice/cf-lps-0090", { name: "Orange & Teal Chalice" });
      await toCheckout(p);
      await fillContact(p, { email: "latepay@example.com", name: "Wong Mei" });
      await p.getByRole("checkbox").check();
      const { panel, number } = await placeOrder(p);
      const ends = Date.parse(await panel.getAttribute("data-hold-ends-at"));
      await fake.post("/test/webhooks", { hold: true, reference: number });
      await payAtHitPay(p, panel);
      await p.waitForURL(new RegExp(`/checkout/return\\?order=${number}`));
      // The worker releases the hold (the webhook still hasn't come).
      await eventually("the worker's release", async () => (await orderRow(number)).status === "EXPIRED", Math.max(20_000, ends - Date.now() + 30_000));
      // HitPay (the fake) says the payment went through: the page says so, without the link that leads to Cancel.
      await p.locator('[data-hold-mode="received"]').waitFor({ timeout: 30_000 });
      // A fresh load after the hold ended asks HitPay before saying anything, and shows the same.
      await p.reload({ waitUntil: "load" });
      await p.locator('[data-hold-mode="received"]').waitFor({ timeout: 20_000 });
      expect((await p.locator("[data-hold-message]").innerText()) === "Payment received, confirming…", "received words after the hold ended");
      expect((await p.locator("[data-back-to-checkout]").count()) === 0, "Back to checkout is offered after HitPay took the money");
      return { p, number, said };
    })();

  /* ───────── Real time: no webhook yet, so after a minute the return page asks HitPay ───────── */
  // In real time, not with page.clock: the page asks with ?check=1 once it has waited a minute (ReturnStatus), and
  // driving its clock from here was not reliable on WebKit (see .superpowers/sdd/2026-12-01-phase6-operations/
  // webkit-flake-2-report.md). Started near the end, with the other two real-time journeys. This order's hold
  // is lengthened to 3 minutes in the database (HOLD_MINUTES=1 would end it before the page's minute is up), so the
  // check comes from the "waited a minute" path while the hold lasts; the late-webhook journey covers the ended one.
  const endedWords = /hold (has )?ended/i;
  const startNoWebhook = () =>
    (async () => {
      const p = await fresh(desktop);
      // The hold never reads as ended on this shopper's pages: not before "Payment received", not after.
      const said = await watchWords(p, endedWords);
      await addToBag(p, "/equipment/alkalinity-test-kit", { name: "Alkalinity Test Kit" });
      await toCheckout(p);
      await fillContact(p, { email: "late@example.com", name: "Daniel Goh" });
      const { panel, number } = await placeOrder(p);
      // Held for this order only (the fake's per-order hold), like the late-webhook journey running beside this one, so
      // neither journey's release can send, or keep back, the other's webhook.
      await fake.post("/test/webhooks", { hold: true, reference: number });
      const longer = await db.query(
        `UPDATE "Order" SET "reservationExpiresAt" = now() + interval '3 minutes' WHERE number = $1 AND status = 'PENDING_PAYMENT' RETURNING id`,
        [number],
      );
      expect(longer.rowCount === 1, "couldn't lengthen the order's hold");
      await db.query(`UPDATE "StockReservation" SET "expiresAt" = now() + interval '3 minutes' WHERE "orderId" = $1 AND status = 'ACTIVE'`, [
        longer.rows[0].id,
      ]);
      // Every answer the shop gives this page about the order, and when each check=1 request went out.
      const statusPath = `/api/orders/${number}/status`;
      const answers = [];
      const checksSent = [];
      p.on("request", (r) => void (r.url().includes(`${statusPath}?check=1`) && checksSent.push(Date.now())));
      p.on("response", (r) => {
        if (!r.url().includes(statusPath)) return;
        const a = { check: r.url().includes("check=1"), http: r.status(), word: undefined, error: null };
        a.read = r.json().then(
          (b) => void (a.word = b.status),
          (e) => void ((a.word = null), (a.error = e.message.split("\n")[0])),
        );
        answers.push(a);
      });
      const told = () => answers.map((a) => `${a.check ? "check " : ""}${a.http} ${a.word ?? a.error ?? "?"}`).join(", ") || "none";
      // The real response to a check=1 request that says HitPay took the money. Waited for from before the shopper pays.
      const confirming = p.waitForResponse(
        async (r) => r.url().includes(`${statusPath}?check=1`) && r.ok() && (await r.json().catch(() => null))?.status === "confirming",
        { timeout: 100_000 },
      );
      confirming.catch(() => {});
      try {
        await payAtHitPay(p, panel);
        await p.waitForURL(new RegExp(`/checkout/return\\?order=${number}`));
        const openedAt = Date.now();
        await p.locator('[data-hold-mode="confirming"]').waitFor();
        // A way out if HitPay never answers: checkout shows this hold again, with Cancel.
        expect((await p.locator("[data-back-to-checkout]").getAttribute("href")) === "/checkout", "no Back to checkout link");
        expect((await p.locator("[data-hold-message]").innerText()) === "Confirming your payment…", "confirming words");
        await confirming.catch((e) => {
          throw new Error(`no answer to the page's check with HitPay said "confirming" (answers: ${told()}): ${e.message.split("\n")[0]}`);
        });
        await p.locator('[data-hold-mode="received"]').waitFor({ timeout: 15_000 });
        expect((await p.locator("[data-hold-message]").innerText()) === "Payment received, confirming…", "received words");
        // HitPay took the money: no way back to checkout (and its Cancel) from here.
        expect((await p.locator("[data-back-to-checkout]").count()) === 0, "Back to checkout is offered after HitPay took the money");
        // That check never marks the order paid: only the webhook does.
        expect((await orderRow(number)).paid === "PENDING", "the order was marked paid without the webhook");
        // The page asked because it had waited a minute, not because the hold ended: no check before then, and every
        // answer before HitPay's yes was "waiting" (never "expired", which would send the page down the ended path).
        expect(
          checksSent.length > 0 && checksSent[0] - openedAt >= 55_000,
          `the page asked HitPay ${((checksSent[0] - openedAt) / 1000).toFixed(1)} s after it opened`,
        );
        await Promise.all(answers.map((a) => a.read));
        const yes = answers.findIndex((a) => a.check && a.word === "confirming");
        expect(yes >= 0, `the page's own answers have no "confirming" (${told()})`);
        expect(
          answers.slice(0, yes).every((a) => a.http === 200 && (a.word === "waiting" || a.error)),
          `answers before HitPay's yes: ${told()}`,
        );
      } finally {
        await fake.post("/test/webhooks", { hold: false, reference: number });
      }
      await confirmationFor(p, number);
      expect(said.length === 0, `a page said the hold had ended: ${said[0]}`);
    })();

  /* ───────── Coral only, collection ───────── */
  let paidCoral = null;
  await check("Coral-only collection: pay, confirmation shows the order, the coral is Sold on the shop", async () => {
    const p = await fresh(desktop);
    const coral = "/corals/sps/walt-disney-acropora/cf-sps-0141";
    await addToBag(p, coral, { name: "Walt Disney Acropora" });
    await toCheckout(p);
    await fillContact(p, { email: "coral@example.com", name: "Alex Tan" });
    await p.getByRole("heading", { name: "Livestock terms" }).waitFor();
    await p.getByRole("checkbox").check();
    const { panel, number } = await placeOrder(p);
    expect((await panel.locator("[data-status-flip]").getAttribute("data-status")) === "RESERVED", "the coral isn't shown held");
    expect((await panel.innerText()).includes(money(16_000)), "the panel doesn't show the server's total");
    expect((await orderRow(number)).status === "PENDING_PAYMENT", "the order isn't waiting for payment");
    // The order cookie is stored: HttpOnly and SameSite=Lax always, Secure behind https. Over http://localhost it
    // must not be Secure, or Safari's engine drops it and every page after this says "No order to show".
    const cookie = (await p.context().cookies()).find((c) => c.name === "cf_order");
    expect(cookie, "the browser didn't keep the order cookie");
    expect(
      cookie.httpOnly && cookie.sameSite === "Lax" && cookie.secure === BASE.startsWith("https:"),
      `order cookie is ${JSON.stringify({ ...cookie, value: "…" })}`,
    );
    await payAtHitPay(p, panel);
    await confirmationFor(p, number);
    await p.getByRole("heading", { name: "Thank you, Alex" }).waitFor();
    expect(/^Order confirmed/.test(await p.title()), `tab title is "${await p.title()}"`);
    const body = await p.locator("main").innerText();
    for (const text of ["Walt Disney Acropora", "CF-SPS-0141", "Total paid", money(16_000), "Collection", "coral@example.com"])
      expect(body.includes(text), `confirmation is missing "${text}"`);
    await p.locator('[data-status-flip][data-status="SOLD"]').first().waitFor();
    await p.getByRole("button", { name: /Bag, 0 items/ }).waitFor({ timeout: 5000 });
    expect(await orderRow(number).then((o) => o.status === "CONFIRMED" && o.paid === "PAID"), "the order isn't paid in the database");

    // The worker sends the confirmation email (the log transport writes it to .emails/).
    await eventually(
      "the confirmation email",
      () => existsSync(".emails") && readdirSync(".emails").some((f) => f.endsWith(`-order-confirmation-${number}.html`)),
    );

    // The shop shows the coral Sold, with no way to buy it.
    await p.goto(BASE + coral, { waitUntil: "load" });
    await p.locator('[data-status-flip][data-status="SOLD"]').first().waitFor();
    expect((await p.getByRole("button", { name: "Add to bag" }).count()) === 0, "a sold coral still offers Add to bag");
    expect(await p.getByText("This piece has found a new home.").isVisible(), "sold explanation missing");

    // Staff see it Sold online in the admin, with the order number.
    const staff = await fresh({ viewport: { width: 1280, height: 900 } });
    await staff.goto(BASE + "/admin/sign-in");
    await staff.getByLabel("Email").fill("staff@e2e.test");
    await staff.getByLabel("Password").fill(PASSWORD);
    await staff.getByRole("button", { name: "Sign in" }).click();
    await staff.waitForURL(BASE + "/admin");
    await staff.goto(BASE + "/admin/livestock/CF-SPS-0141");
    await staff.getByTestId("coral-status").filter({ hasText: "Sold" }).waitFor();
    await staff.getByText(new RegExp(`Sold online for S\\$160\\.00, order ${number}\\.`)).waitFor();
    paidCoral = { number, email: "coral@example.com" };
    await staff.close();
  });

  /* ───────── Dry goods, delivery, on a phone ───────── */
  await check("Dry goods by delivery", async () => {
    const p = await fresh(phone);
    const glue = await stock("coral-frag-glue", "20 g");
    await addToBag(p, "/additives/coral-frag-glue", { qty: 2, name: "Coral Frag Glue" });
    await addToBag(p, "/equipment/alkalinity-test-kit", { name: "Alkalinity Test Kit" });
    await toCheckout(p);
    expect((await p.getByRole("heading", { name: "Livestock terms" }).count()) === 0, "livestock terms shown for dry goods");
    expect((await p.getByRole("checkbox").count()) === 0, "a terms box is shown for dry goods");
    await p.getByText("Deliver to me").click();
    // The delivery fee (owner, 2 Dec): S$15 below S$200 of items, with how much more makes it free.
    const fee = p.getByTestId("free-delivery");
    await fee.getByText("Free delivery from S$200").waitFor();
    await fee.getByText(`Add ${money(20000 - (2 * 1200 + 3600))} more for free delivery`).waitFor();
    expect((await p.getByText("S$15, free from S$200").count()) === 1, "the delivery choice doesn't show the fee rule");
    await fillContact(p, { email: "delivery@example.com", name: "Priya Nair", phone: "+65 6123 4567" });
    await p.fill("#postal", "12345");
    await p.fill("#street", "10 Bayfront Avenue");
    await p.fill("#unit", "#12-34");
    // The postal code is checked here with the server's own words.
    await p.getByRole("button", { name: /^Pay S\$/ }).click();
    await p.getByRole("alert").filter({ hasText: "Please enter a 6-digit postal code." }).waitFor();
    expect((await p.getByRole("dialog", { name: "Held for you while you pay" }).count()) === 0, "an order was placed with a bad postal code");
    await p.fill("#postal", "018956");
    const { panel, number } = await placeOrder(p);
    const total = 2 * 1200 + 3600 + 1500;
    expect((await panel.innerText()).includes(money(total)), `the panel's total isn't ${money(total)}`);
    await noSidewaysScroll(p, "hold panel");
    await payAtHitPay(p, panel);
    await confirmationFor(p, number);
    const body = await p.locator("main").innerText();
    for (const text of ["Delivery", "10 Bayfront Avenue, #12-34, Singapore 018956", money(1500), money(total), "Coral Frag Glue", "× 2", "Alkalinity Test Kit"])
      expect(body.includes(text), `confirmation is missing "${text}"`);
    expect((await p.locator("[data-status-flip]").count()) === 0, "a status flip on a dry-goods order");
    await noSidewaysScroll(p, "confirmation");
    const after = await stock("coral-frag-glue", "20 g");
    expect(after.onHand === glue.onHand - 2 && after.reserved === 0, `glue stock is ${JSON.stringify(after)} (was ${JSON.stringify(glue)})`);
  });

  /* ───────── Coral, fish and dry goods together ───────── */
  let mixedPage = null;
  await check("Mixed order", async () => {
    const p = await fresh(desktop);
    const fish = await stock("royal-gramma", "Standard");
    const salt = await stock("reef-salt-mix", "7 kg");
    await addToBag(p, "/corals/sps/green-gold-acropora/cf-sps-0145", { name: "Green & Gold Acropora" });
    await addToBag(p, "/marine-life/fish/royal-gramma", { name: "Royal Gramma" });
    await addToBag(p, "/equipment/reef-salt-mix", { size: /7 kg/, name: "Reef Salt Mix" });
    await toCheckout(p);
    await fillContact(p, { email: "mixed@example.com", name: "Chen Wei" });
    await p.getByRole("checkbox").check();
    const { panel, number } = await placeOrder(p);
    expect((await panel.locator("li").count()) === 3, "the panel doesn't list three lines");
    await payAtHitPay(p, panel);
    await confirmationFor(p, number);
    const body = await p.locator("main").innerText();
    for (const text of ["Green & Gold Acropora", "CF-SPS-0145", "Royal Gramma", "Reef Salt Mix", "7 kg", money(22_000 + 4_500 + 4_800)])
      expect(body.includes(text), `confirmation is missing "${text}"`);
    expect((await p.locator('[data-status-flip][data-status="SOLD"]').count()) === 1, "the coral isn't shown sold");
    expect((await stock("royal-gramma", "Standard")).onHand === fish.onHand - 1, "fish stock didn't go down");
    expect((await stock("reef-salt-mix", "7 kg")).onHand === salt.onHand - 1, "salt stock didn't go down");
    expect((await q(`SELECT status::text FROM "Specimen" WHERE code = 'CF-SPS-0145'`))[0].status === "SOLD", "coral not sold");
    mixedPage = p;
  });

  /* ───────── A pre-order (pre-order design, 29 Dec) ───────── */
  await check("Pre-order: sells with none in stock, no day at checkout, delivered with the rest; stock untouched", async () => {
    // The skimmer becomes a pre-order with nothing in stock, for this check only.
    await q(`UPDATE "Product" SET "preOrder" = true, "preOrderWait" = 'usually 2–3 weeks' WHERE slug = 'nyos-quantum-protein-skimmer'`);
    await q(
      `UPDATE "InventoryItem" SET "onHand" = 0 WHERE "variantId" IN (SELECT v.id FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" WHERE p.slug = 'nyos-quantum-protein-skimmer')`,
    );
    try {
      const p = await fresh(desktop);
      await p.goto(BASE + "/equipment/nyos-quantum-protein-skimmer", { waitUntil: "load" });
      await p.getByText("Pre-order: ordered in for you, usually 2–3 weeks.").waitFor();
      await p.getByText("Pre-orders can't be cancelled once paid.", { exact: false }).waitFor();
      const drawer = await addToBag(p, "/equipment/nyos-quantum-protein-skimmer", { name: "Quantum Protein Skimmer" });
      await drawer.getByText("Pre-order, usually 2–3 weeks").waitFor();
      await addToBag(p, "/additives/coral-frag-glue", { name: "Coral Frag Glue" });
      await drawer.getByText("This order will be ready when the pre-order item arrives", { exact: false }).waitFor();
      await toCheckout(p);
      await p.getByText("Deliver to me").click();
      await p.getByTestId("pre-order-day").waitFor();
      expect((await p.locator("#date").count()) === 0, "a date is asked for an order with a pre-order");
      await p.getByText("Pre-orders are ordered in for you and can’t be cancelled once paid.").waitFor();
      await fillContact(p, { email: "preorder@example.com", name: "Ali Rahman" });
      await p.fill("#postal", "018956");
      await p.fill("#street", "10 Bayfront Avenue");
      const { panel, number } = await placeOrder(p);
      await payAtHitPay(p, panel);
      await confirmationFor(p, number);
      await p.getByText("We'll contact you to arrange the day when your pre-order item arrives", { exact: false }).first().waitFor();
      const [o] = await q(`SELECT "hasPreOrder", "scheduledDate", "deliveryFeeCents", "paymentStatus"::text AS paid FROM "Order" WHERE number = $1`, [number]);
      expect(o.hasPreOrder === true && o.scheduledDate === null, `order is ${JSON.stringify(o)}`);
      expect(o.deliveryFeeCents === 0 && o.paid === "PAID", `fee or payment is ${JSON.stringify(o)} (69,000 + 1,200 is over S$200: free)`);
      const [held] = await q(
        `SELECT COALESCE(SUM(r.quantity), 0)::int AS n FROM "StockReservation" r JOIN "InventoryItem" i ON i.id = r."inventoryItemId" JOIN "ProductVariant" v ON v.id = i."variantId" JOIN "Product" p ON p.id = v."productId" JOIN "Order" o ON o.id = r."orderId" WHERE o.number = $1 AND p.slug = 'nyos-quantum-protein-skimmer'`,
        [number],
      );
      expect(held.n === 0, "stock was held for the pre-order line");
      const skimmer = await stock("nyos-quantum-protein-skimmer", "Model to be confirmed");
      expect(skimmer.onHand === 0, `the pre-order's stock row moved: ${JSON.stringify(skimmer)}`);
    } finally {
      await q(`UPDATE "Product" SET "preOrder" = false, "preOrderWait" = NULL WHERE slug = 'nyos-quantum-protein-skimmer'`);
    }
  });

  /* ───────── A failed payment, then Try again ───────── */
  await check("Payment fails, then succeeds on Try again", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/corals/sps/fox-flame-acropora/cf-sps-0142", { name: "Fox Flame Acropora" });
    await toCheckout(p);
    await fillContact(p, { email: "retry@example.com", name: "Nur Aisyah" });
    await p.getByRole("checkbox").check();
    const { panel, number } = await placeOrder(p);
    await payAtHitPay(p, panel, "Fail");
    await p.waitForURL(new RegExp(`/checkout/return\\?order=${number}`));
    const message = p.locator("[data-hold-message]");
    await eventually("the failed-payment message", async () =>
      /^Payment didn.t go through\. Your items are still held for \d\d:\d\d\.$/.test(await message.innerText()),
    );
    // Screen readers hear a still sentence, not the ticking time.
    const live = p.locator("[data-hold-live]");
    const heard = await live.innerText();
    await sleep(1500);
    expect(heard === "Payment didn't go through. Your items are still held." && (await live.innerText()) === heard, `the live region says "${heard}"`);
    expect((await message.getAttribute("aria-hidden")) === "true", "the timed sentence is read out too");
    expect((await q(`SELECT status::text FROM "Specimen" WHERE code = 'CF-SPS-0142'`))[0].status === "RESERVED", "the coral isn't still held");
    const first = (await fake.paymentRequests()).filter((r) => r.form.reference_number === number);
    expect(first.length === 1, `${first.length} payment requests before Try again`);
    await p.getByRole("button", { name: "Try again" }).click();
    await p.waitForURL(/:4010\/checkout\/fake_/);
    const again = (await fake.paymentRequests()).filter((r) => r.form.reference_number === number);
    expect(again.length === 2, `${again.length} payment requests after Try again`);
    // The failed page was closed at HitPay, so only the new one can take money.
    const firstId = (
      await q(
        `SELECT p."providerPaymentRequestId" AS id FROM "Payment" p JOIN "Order" o ON o.id = p."orderId" WHERE o.number = $1 ORDER BY p."createdAt" LIMIT 1`,
        [number],
      )
    )[0].id;
    expect((await fake.closed()).includes(firstId), "the failed HitPay request wasn't closed");
    await p.getByRole("button", { name: "Pay", exact: true }).click();
    await confirmationFor(p, number);
    const payments = await q(`SELECT p.status::text FROM "Payment" p JOIN "Order" o ON o.id = p."orderId" WHERE o.number = $1 ORDER BY p."createdAt"`, [
      number,
    ]);
    expect(payments.map((x) => x.status).join(",") === "FAILED,COMPLETED", `payments are ${payments.map((x) => x.status)}`);
    expect((await q(`SELECT count(*)::int AS n FROM "Order" WHERE "contactEmail" = 'retry@example.com'`))[0].n === 1, "Try again made a second order");
  });

  /* ───────── Order lookup ───────── */
  await check("Order lookup by number and email", async () => {
    expect(paidCoral, "needs the paid coral order from the first journey");
    const p = await fresh(desktop);
    await p.goto(BASE + "/order-lookup", { waitUntil: "load" });
    await p.locator('form[data-hydrates][data-ready="true"]').waitFor();
    // A wrong email, then a wrong number: the same words, whichever was wrong.
    await p.fill("#number", paidCoral.number);
    await p.fill("#email", "someone.else@example.com");
    await p.getByRole("button", { name: "Check order" }).click();
    // (Next.js keeps an empty role=alert route announcer on every page, so the lookup's own alert is the one in the form.)
    const alert = p.locator("form [role=alert]");
    await alert.waitFor();
    const miss = await alert.innerText();
    expect(/We couldn.t find that order\./.test(miss), `miss says "${miss}"`);
    await p.fill("#number", "CF-99999");
    await p.fill("#email", paidCoral.email);
    // Wait for the second answer itself (the first miss's words are still on screen until it comes).
    const answered = p.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/order-lookup");
    await p.getByRole("button", { name: "Check order" }).click();
    await answered;
    await p.getByRole("button", { name: "Check order" }).waitFor(); // back from "Checking…"
    expect((await alert.innerText()) === miss, "the second miss has other words");
    // The right pair, in other letters and with spaces, finds it.
    await p.fill("#number", ` ${paidCoral.number.toLowerCase()} `);
    await p.fill("#email", paidCoral.email.toUpperCase());
    await p.getByRole("button", { name: "Check order" }).click();
    const summary = p.locator("[data-order-summary]");
    await summary.waitFor();
    expect((await summary.locator("[data-order-status]").innerText()) === "Paid, being prepared", "status words");
    const text = await summary.innerText();
    for (const t of [`Order ${paidCoral.number}`, "Walt Disney Acropora", "CF-SPS-0141", money(16_000), "Collection:", "Payment confirmed"])
      expect(text.includes(t), `the summary is missing "${t}"`);
    expect(!text.includes(paidCoral.email) && !text.includes("9123"), "the summary shows contact details");
  });

  /* ───────── Phone width ───────── */
  const startedAt = new Date().toISOString().replace(/[:.]/g, "-");
  await check("Collection at Yishun: its own days (no Sunday) and times (nothing after 7pm); the order and email name it", async () => {
    const p = await fresh(phone);
    await addToBag(p, "/marine-life/fish/yellow-watchman-goby", { name: "Yellow Watchman Goby" });
    await toCheckout(p);
    const collectFrom = p.getByRole("group", { name: "Collect from" });
    await collectFrom.getByText("Yishun", { exact: true }).click();
    expect(await p.locator('input[name="collectionOutletId"][value="outlet_yishun"]').isChecked(), "Yishun isn't chosen");
    const dates = await p.locator("#date option").allInnerTexts();
    expect(dates.length === 6 && dates.every((d) => !/Sunday/.test(d)), `Yishun offers ${dates.join(" | ")}`);
    for (const value of await p.locator("#date option").evaluateAll((os) => os.map((o) => o.value))) {
      await p.selectOption("#date", value);
      const times = await p.locator("#slot option").allInnerTexts();
      expect(times.length > 0 && times.every((t) => t === "12:00 – 16:00" || t === "16:00 – 19:00"), `Yishun times on ${value}: ${times.join(", ")}`);
    }
    await noSidewaysScroll(p, "checkout, collect from Yishun");
    await fillContact(p, { email: "yishun@example.com", name: "Lim Wei Jie" });
    await p.getByRole("checkbox").check();
    const { panel, number } = await placeOrder(p);
    const [row] = await q(`SELECT o."collectionOutletId" AS outlet FROM "Order" o WHERE o.number = $1`, [number]);
    expect(row.outlet === "outlet_yishun", `the order is for ${row.outlet}`);
    await payAtHitPay(p, panel);
    await confirmationFor(p, number);
    await p.locator("main [data-collect-from]").filter({ hasText: "236 Yishun Ring Road" }).waitFor();
    const file = await eventually(
      "the confirmation email",
      // The newest: order numbers start again after each e2e:setup, so older runs' files can share the number.
      () =>
        existsSync(".emails") &&
        readdirSync(".emails")
          .filter((f) => f.endsWith(`-order-confirmation-${number}.html`) && f > startedAt)
          .sort()
          .pop(),
      30_000,
    );
    const mail = readFileSync(`.emails/${file}`, "utf8");
    expect(/236 Yishun Ring Road/.test(mail) && /Closed on Sunday/.test(mail) && !/to be confirmed\. Our stores/.test(mail), "the email doesn't name Yishun");
  });

  await check("Phone: checkout without sideways scrolling", async () => {
    for (const device of [phone, { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }]) {
      const p = await fresh(device);
      await addToBag(p, "/marine-life/fish/yellow-watchman-goby", { name: "Yellow Watchman Goby" });
      await toCheckout(p);
      await noSidewaysScroll(p, "checkout");
      await p.getByText("Deliver to me").click();
      await noSidewaysScroll(p, "checkout, delivery");
      await p.getByText("Collect in store").click();
      // A member code applied on a phone: the field, the words and the discount line fit the screen.
      await applyCode(p, "TAN88");
      await p.getByRole("status").filter({ hasText: "Member code applied: 10% off items" }).waitFor();
      await noSidewaysScroll(p, "checkout, member code applied");
      await fillContact(p, { email: "phone@example.com", name: "Tan Mei Ling", phone: "8123 456" });
      await p.getByRole("checkbox").check();
      // A short phone number is caught here, with the server's own words.
      await p.getByRole("button", { name: /^Pay S\$/ }).click();
      await p.getByRole("alert").filter({ hasText: "Please enter an 8-digit Singapore phone number." }).waitFor();
      await p.fill("#phone", "8123 4567");
      const { panel, number } = await placeOrder(p);
      await noSidewaysScroll(p, "hold panel");
      // Cancel gives the goby back at once.
      await panel.getByRole("button", { name: "Cancel and return to checkout" }).click();
      await panel.waitFor({ state: "detached" });
      expect((await orderRow(number)).status === "CANCELLED", "cancel didn't release the order");
      expect((await stock("yellow-watchman-goby", "Standard")).reserved === 0, "the goby is still held");
      await p.goto(BASE + "/order-lookup", { waitUntil: "load" });
      await noSidewaysScroll(p, "order lookup");
      await p.goto(BASE + `/checkout/return?order=${number}`, { waitUntil: "load" });
      await noSidewaysScroll(p, "return page");
      await p.close();
    }
  });

  /* ───────── Member codes (memberships design) ───────── */
  await check("Member code: valid, applied with Enter, removed and applied again; HitPay is asked for the discounted total", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/additives/coral-frag-glue", { qty: 2, name: "Coral Frag Glue" });
    await addToBag(p, "/equipment/alkalinity-test-kit", { name: "Alkalinity Test Kit" });
    await toCheckout(p);
    await p.getByText("Deliver to me").click();
    await fillContact(p, { email: "member@example.com", name: "Tan Wei Ming" });
    await p.fill("#postal", "018956");
    await p.fill("#street", "10 Bayfront Avenue");
    // Items 60.00, delivery 15.00: Pay 75.00 before the code.
    await p.getByRole("button", { name: "Pay S$75.00" }).waitFor();
    // Enter in the field applies the code; it never submits the (complete, valid) payment form.
    await memberField(p).fill("tan88");
    await memberField(p).press("Enter");
    await p.getByRole("status").filter({ hasText: "Member code applied: 10% off items" }).waitFor();
    await sleep(500);
    expect((await p.getByRole("dialog", { name: "Held for you while you pay" }).count()) === 0, "Enter in the member code field submitted the form");
    expect((await q(`SELECT 1 FROM "Order" WHERE "contactEmail" = 'member@example.com'`)).length === 0, "Enter placed an order");
    const line = p.getByTestId("member-discount");
    expect((await line.innerText()).replace(/\s+/g, " ").trim() === "Member discount (10%) −S$6.00", `discount line reads "${await line.innerText()}"`);
    await p.getByRole("button", { name: "Pay S$69.00" }).waitFor();
    // Remove: the line goes, the total goes back.
    await p.getByRole("button", { name: /^Remove/ }).click();
    await line.waitFor({ state: "detached" });
    await p.getByRole("button", { name: "Pay S$75.00" }).waitFor();
    expect((await memberField(p).inputValue()) === "tan88", "Remove cleared the typed code");
    // Applied again with the button.
    await p.getByRole("button", { name: "Apply", exact: true }).click();
    await p.getByRole("button", { name: "Pay S$69.00" }).waitFor();
    const { panel, number } = await placeOrder(p);
    expect((await panel.innerText()).includes(money(6900)), "the hold panel doesn't show the discounted total");
    // The Held-for-you panel shows the discount row above the total too (the rate and amount, never the code).
    const held = (await panel.getByTestId("hold-member-discount").innerText()).replace(/\s+/g, " ").trim();
    expect(held === "Member discount (10%) −S$6.00", `the hold panel's discount row reads "${held}"`);
    expect(!(await panel.innerText()).includes("TAN88"), "the hold panel shows the member code");
    const o = await memberOrder(number);
    expect(o.discount === 600 && o.code === "TAN88" && o.total === 6900, `the order is ${JSON.stringify(o)}`);
    // HitPay (the fake) was asked for the discounted total.
    const asked = (await fake.paymentRequests()).filter((r) => r.form?.reference_number === number).map((r) => r.form.amount);
    expect(asked.length === 1 && asked[0] === "69.00", `HitPay was asked for ${asked.join(", ") || "nothing"}`);
    await payAtHitPay(p, panel);
    await confirmationFor(p, number);
    expect((await p.locator("main").innerText()).includes(money(6900)), "the confirmation doesn't show the discounted total");
    expect((await orderRow(number)).paid === "PAID", "the order isn't paid");
    // The confirmation shows the discount row (the rate, never the code).
    const totals = (await p.locator("main dl").last().innerText()).replace(/\s+/g, " ");
    expect(totals.includes("Member discount (10%) −S$6.00"), `the confirmation's totals read "${totals}"`);
    expect(!(await p.locator("main").innerText()).includes("TAN88"), "the confirmation shows the member code");
    // The emails queued with the payment carry the discount: the rate, the code (only the owner's email shows it) and the amount.
    const mails = await q(`SELECT template, payload->'memberDiscount' AS m FROM "EmailOutbox" WHERE payload->>'number' = $1 ORDER BY template`, [number]);
    expect(mails.length >= 2, `${mails.length} emails were queued`);
    for (const m of mails)
      expect(m.m && m.m.ratePercent === 10 && m.m.code === "TAN88" && m.m.cents === 600, `the ${m.template} email's memberDiscount is ${JSON.stringify(m.m)}`);
  });

  await check("Member code: unknown", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/additives/coral-frag-glue", { name: "Coral Frag Glue" });
    await toCheckout(p);
    await applyCode(p, "NOPE99");
    const alert = p.getByRole("alert").filter({ hasText: "We don't recognise this code. Check it, or ask us in the shop." });
    await alert.waitFor();
    expect((await memberField(p).getAttribute("aria-describedby")) === (await alert.getAttribute("id")), "the field isn't described by its error");
    expect((await p.getByTestId("member-discount").count()) === 0, "a discount line for an unknown code");
    await p.getByRole("button", { name: "Pay S$12.00" }).waitFor();
  });

  await check("Member code: ended", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/additives/coral-frag-glue", { name: "Coral Frag Glue" });
    await toCheckout(p);
    await applyCode(p, "OLD12");
    await p.getByRole("alert").filter({ hasText: "This membership has ended. Ask us in the shop to renew it." }).waitFor();
    expect((await p.getByTestId("member-discount").count()) === 0, "a discount line for an ended code");
  });

  await check("Member code: covers nothing in the bag", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/corals/lps/duncan-coral/cf-lps-0086", { name: "Duncan Coral" });
    await toCheckout(p);
    await applyCode(p, "DRY15");
    await p.getByRole("status").filter({ hasText: "Member code applied: 15% off equipment and additives" }).waitFor();
    // Said plainly, with no "−S$0.00" row and no list of every item.
    await p.getByText("This membership doesn't cover the items in your bag.").waitFor();
    expect((await p.getByTestId("member-discount").count()) === 0, "a discount line for a code that covers nothing");
    expect((await p.getByText(/doesn't cover: /).count()) === 0, "the items are listed as well");
    await p.getByRole("button", { name: `Pay ${money(4500)}` }).waitFor();
  });

  await check("Member code: covers some items", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/corals/lps/duncan-coral/cf-lps-0086", { name: "Duncan Coral" });
    await addToBag(p, "/additives/coral-frag-glue", { name: "Coral Frag Glue" });
    await toCheckout(p);
    await fillContact(p, { email: "dry15@example.com", name: "Lim Hui Min" });
    await p.getByRole("checkbox").check();
    await applyCode(p, "dry15");
    await p.getByRole("status").filter({ hasText: "Member code applied: 15% off equipment and additives" }).waitFor();
    await p.getByText("The member discount doesn't cover: CF-LPS-0086.").waitFor();
    expect((await p.getByTestId("member-discount").innerText()).includes("−S$1.80"), "the discount isn't 15% of the glue");
    // Coral 45.00 + glue 12.00 − 1.80, collected.
    await p.getByRole("button", { name: `Pay ${money(4500 + 1200 - 180)}` }).waitFor();
    const { panel, number } = await placeOrder(p);
    expect((await panel.innerText()).includes(money(4500 + 1200 - 180)), "the hold panel doesn't show the discounted total");
    expect((await panel.getByTestId("hold-member-discount").innerText()).includes("−S$1.80"), "the hold panel's discount row isn't 15% of the glue");
    await payAtHitPay(p, panel);
    await confirmationFor(p, number);
    const o = await memberOrder(number);
    expect(o.discount === 180 && o.code === "DRY15", `the order is ${JSON.stringify(o)}`);
  });

  /* ───────── A changed bag, and a lost answer ───────── */
  await check("A changed bag gets a fresh attempt, not the old order", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/equipment/reef-salt-mix", { size: /7 kg/, name: "Reef Salt Mix" });
    await toCheckout(p);
    await fillContact(p, { email: "changed@example.com", name: "Ravi Kumar" });
    // The first answer is lost on the way back: the order is placed, the page never hears.
    const keys = [];
    let lose = true;
    await p.route("**/checkout", async (route) => {
      const req = route.request();
      if (req.method() !== "POST") return route.continue();
      keys.push(JSON.parse(req.postData() || "[]")[0]?.idempotencyKey);
      if (!lose) return route.continue();
      lose = false;
      await route.fetch();
      return route.abort("failed");
    });
    await p.getByRole("button", { name: /^Pay S\$/ }).click();
    await p.getByRole("alert").filter({ hasText: "We couldn't reach the shop" }).waitFor();
    const lost = await eventually(
      "the lost order",
      async () => (await q(`SELECT number FROM "Order" WHERE "contactEmail" = 'changed@example.com'`))[0]?.number,
    );
    // The shopper adds one more in the bag, then pays again: a new attempt and a new order for the new bag.
    await p.getByRole("button", { name: /^Bag/ }).click();
    const drawer = p.getByRole("dialog", { name: "Your bag" });
    await drawer.getByRole("button", { name: "Increase quantity" }).click();
    await p.keyboard.press("Escape");
    await p.locator("form aside").getByText("× 2").first().waitFor();
    const { panel, number } = await placeOrder(p);
    expect(number !== lost, `the changed bag got the old order ${lost}`);
    expect(keys.length === 2 && keys[0] && keys[1] && keys[0] !== keys[1], `keys were ${JSON.stringify(keys)}`);
    expect((await p.getByText("Your bag changed").count()) === 0, "the page reused the old key");
    expect((await panel.innerText()).includes("× 2"), "the panel doesn't show the new quantity");
    const lines = await q(`SELECT o.number, i.quantity FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId" WHERE o.number = ANY($1) ORDER BY o.number`, [
      [lost, number],
    ]);
    expect(
      JSON.stringify(lines.map((l) => [l.number, l.quantity])) ===
        JSON.stringify([
          [lost, 1],
          [number, 2],
        ]),
      `lines ${JSON.stringify(lines)}`,
    );
    await panel.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await panel.waitFor({ state: "detached" });
  });

  await check("A lost answer, pressed again unchanged, finds the same order and can still cancel it", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/additives/two-part-calcium-alkalinity", { name: "Two-part Calcium" });
    await toCheckout(p);
    await fillContact(p, { email: "lost@example.com", name: "Siti Rahman" });
    let lose = true;
    await p.route("**/checkout", async (route) => {
      if (route.request().method() !== "POST" || !lose) return route.continue();
      lose = false;
      await route.fetch();
      return route.abort("failed");
    });
    await p.getByRole("button", { name: /^Pay S\$/ }).click();
    await p.getByRole("alert").filter({ hasText: "We couldn't reach the shop" }).waitFor();
    const lost = await eventually("the lost order", async () => (await q(`SELECT number FROM "Order" WHERE "contactEmail" = 'lost@example.com'`))[0]?.number);
    const { panel, number } = await placeOrder(p);
    expect(number === lost, `pressing again made ${number} instead of finding ${lost}`);
    // The cookie came with the repeat, so this browser can still cancel it.
    await panel.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await panel.waitFor({ state: "detached" });
    expect((await orderRow(number)).status === "CANCELLED", "cancel didn't work after the lost answer");
    expect((await q(`SELECT count(*)::int AS n FROM "Order" WHERE "contactEmail" = 'lost@example.com'`))[0].n === 1, "a second order was made");
  });

  await check("Too many tries keeps the attempt: pressing Pay again later repeats the same one; Escape keeps the hold", async () => {
    const p = await fresh(desktop);
    await addToBag(p, "/additives/coral-frag-glue", { name: "Coral Frag Glue" });
    await toCheckout(p);
    await fillContact(p, { email: "busy@example.com", name: "Goh Ah Kow" });
    const keys = [];
    await p.route("**/checkout", async (route) => {
      if (route.request().method() === "POST") keys.push(JSON.parse(route.request().postData() || "[]")[0]?.idempotencyKey);
      return route.continue();
    });
    // This visitor has used up the minute's checkout attempts.
    const key = `checkout:${p.visitorIp}`;
    await q(`INSERT INTO "RequestLimit" ("key", "windowStart", "count") VALUES ($1, $2::timestamp, 10)`, [key, new Date().toISOString().replace("Z", "")]);
    await p.getByRole("button", { name: /^Pay S\$/ }).click();
    await p.getByRole("alert").filter({ hasText: "Too many attempts" }).waitFor();
    await q(`DELETE FROM "RequestLimit" WHERE "key" = $1`, [key]);
    const { panel, number } = await placeOrder(p);
    expect(keys.length === 2 && keys[0] && keys[0] === keys[1], `keys were ${JSON.stringify(keys)}`);
    // While the dialog is open the page behind it is inert (the form, the header), and only then. (The closed bag
    // drawer is inert by design, so the check is on the form and the header.)
    const behind = () => p.evaluate(() => ["form", "[data-site-header]"].map((sel) => !!document.querySelector(sel)?.closest("[inert]")));
    expect((await behind()).every(Boolean), "the checkout page behind the hold dialog isn't inert");
    expect(!(await panel.evaluate((el) => !!el.closest("[inert]"))), "the hold dialog itself is inert");
    // Escape closes the panel but keeps the hold; Pay shows the same hold again (no new order).
    await p.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    expect(!(await behind()).some(Boolean), "the checkout page stayed inert after the hold dialog closed");
    expect((await orderRow(number)).status === "PENDING_PAYMENT", "Escape cancelled the order");
    await p.getByRole("button", { name: /^Pay S\$/ }).click();
    const again = p.getByRole("dialog", { name: "Held for you while you pay" });
    await again.waitFor();
    expect((await again.locator("[data-order-number]").innerText()).trim() === number, "Pay after Escape showed another order");
    expect(keys.length === 2, `Pay after Escape sent another checkout request (${keys.length})`);
    await again.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await again.waitFor({ state: "detached" });
    expect((await orderRow(number)).status === "CANCELLED", "cancel after Escape didn't release the order");
  });

  /* ───────── Back from HitPay without paying ───────── */
  await check("Back from HitPay without paying: checkout shows the same hold again, and the bag keeps its items", async () => {
    const p = await fresh(phone);
    await addToBag(p, "/corals/sps/pink-birdsnest/cf-sps-0133", { name: "Pink Birdsnest" });
    await addToBag(p, "/marine-life/fish/yellow-watchman-goby", { name: "Yellow Watchman Goby" });
    await toCheckout(p);
    await fillContact(p, { email: "back@example.com", name: "Tan Wei Ming" });
    await p.getByRole("checkbox").check();
    const { panel, number } = await placeOrder(p);
    await panel.getByRole("link", { name: "Pay now" }).click();
    await p.waitForURL(/:4010\/checkout\/fake_/);
    await p.goBack();
    await p.waitForURL(/\/checkout\/?$/);
    // A fresh load (not the browser's saved copy) finds the order through its cookie and opens its hold again.
    await p.reload({ waitUntil: "load" });
    const again = p.getByRole("dialog", { name: "Held for you while you pay" });
    await again.waitFor();
    expect((await again.locator("[data-order-number]").innerText()).trim() === number, "a different order on return");
    expect((await again.locator("[data-status-flip]").getAttribute("data-status")) === "RESERVED", "the coral isn't shown held");
    // The bag, looked up again with the cookie, still holds both lines while they are held for this shopper.
    await again.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await again.waitFor({ state: "detached" });
    expect((await orderRow(number)).status === "CANCELLED", "cancel didn't release the order");
    await p.reload({ waitUntil: "load" });
    await p.locator('form[data-hydrates][data-ready="true"]').waitFor();
    const aside = await p.locator("form aside").innerText();
    expect(aside.includes("Pink Birdsnest") && aside.includes("Yellow Watchman Goby"), `the bag lost lines: ${aside}`);
    expect((await q(`SELECT count(*)::int AS n FROM "Order" WHERE "contactEmail" = 'back@example.com'`))[0].n === 1, "a second order was made");
  });

  /* ───────── The order cookie ───────── */
  await check("The return page shows nothing without the order cookie", async () => {
    expect(paidCoral, "needs the paid coral order from the first journey");
    const p = await fresh(desktop);
    for (const path of [`/checkout/return?order=${paidCoral.number}`, `/checkout/confirmation?order=${paidCoral.number}`, "/checkout/confirmation"]) {
      await p.goto(BASE + path, { waitUntil: "load" });
      await p.locator("[data-not-on-device]").waitFor();
      expect(!/confirmed/i.test(await p.title()), `${path} is titled "${await p.title()}"`);
      expect((await p.locator("[data-not-on-device]").innerText()) === "We couldn’t find that order on this device. Use order lookup.", "wording");
      const body = await p.locator("main").innerText();
      expect(!body.includes("Walt Disney") && !body.includes("S$160") && !body.includes("coral@example.com"), `${path} shows something of the order`);
      expect(await p.getByRole("link", { name: "Look up an order" }).isVisible(), "no link to order lookup");
    }
    // The status itself: 404 with no cookie, and with a made-up one.
    for (const cookie of [null, `cf_order=${paidCoral.number}.${"A".repeat(43)}`]) {
      const res = await p.request.get(`${BASE}/api/orders/${paidCoral.number}/status`, { headers: cookie ? { cookie } : {} });
      expect(res.status() === 404 && (await res.text()) === "", `status answered ${res.status()}`);
      expect(res.headers()["cache-control"] === "no-store", "status is cacheable");
    }
  });

  /* ───────── Store details (owner controls): the Owner's delivery fee is what checkout shows and charges ───────── */
  await check("A delivery fee saved in Store details is what checkout shows and charges", async () => {
    // As the Owner's Settings save would store it: S$12, free from S$300. The shop reads it through a 5-second cache.
    await q(`INSERT INTO "Setting" (key, value, "updatedAt") VALUES ('store', $1::jsonb, now())`, [
      JSON.stringify({ deliveryFeeCents: 1200, freeFromCents: 30000 }),
    ]);
    try {
      await sleep(6000);
      const p = await fresh(desktop);
      await addToBag(p, "/equipment/alkalinity-test-kit", { name: "Alkalinity Test Kit" });
      await toCheckout(p);
      await p.getByText("Deliver to me").click();
      expect((await p.getByText("S$12, free from S$300").count()) === 1, "the delivery choice doesn't show the saved fee rule");
      const delivery = p.locator("form aside dl > div").filter({ has: p.locator("dt", { hasText: /^Delivery$/ }) });
      expect((await delivery.locator("dd").innerText()).trim() === money(1200), `the Delivery line says ${await delivery.locator("dd").innerText()}`);
      await p.getByTestId("free-delivery").getByText("Free delivery from S$300").waitFor();
      await fillContact(p, { email: "storefee@example.com", name: "Lim Hui Min" });
      await p.fill("#postal", "018956");
      await p.fill("#street", "10 Bayfront Avenue");
      await p.getByRole("button", { name: `Pay ${money(3600 + 1200)}` }).waitFor();
      const { panel, number } = await placeOrder(p);
      expect((await panel.innerText()).includes(money(3600 + 1200)), `the hold panel's total isn't ${money(3600 + 1200)}`);
      const o = (await q(`SELECT "deliveryFeeCents" AS fee, "totalCents" AS total FROM "Order" WHERE number = $1`, [number]))[0];
      expect(o.fee === 1200 && o.total === 4800, `the order was priced with a fee of ${o.fee} and a total of ${o.total}`);
      // Give the test kit back for the checks that follow.
      await panel.getByRole("button", { name: "Cancel and return to checkout" }).click();
      await panel.waitFor({ state: "detached" });
      await p.close();
    } finally {
      await q(`DELETE FROM "Setting" WHERE key = 'store'`);
    }
    // The code's fee again once the cache has let the row go (the real-time journeys below start straight after).
    await sleep(6000);
  });

  /* ───────── The three real-time journeys, run together after the others ─────────
     They wait out real minutes (a held webhook, a one-minute hold, the page's one-minute HitPay check). Run alongside
     the other checks they starved a busy CI runner on WebKit, and a different check timed out on each run; run here,
     only they share the browser, which adds about a minute and a half. */
  const expiry = startExpiry();
  const late = startLate();
  const noWebhook = startNoWebhook();
  for (const j of [expiry, late, noWebhook]) j.catch(() => {});

  /* ───────── No webhook yet: the return page asks HitPay after a minute ───────── */
  await check("No webhook after a minute: the return page asks HitPay and shows Payment received, confirming…", async () => {
    await noWebhook;
  });

  /* ───────── A payment confirmed after the hold ended ───────── */
  await check("A webhook held back past the hold's end: the return page never says the order wasn't paid, then confirms it", async () => {
    const { p, number, said } = await late;
    // The late webhook arrives: the items were still free, so the order is paid (and flagged for the owner).
    await fake.post("/test/webhooks", { hold: false, reference: number });
    await confirmationFor(p, number);
    const o = (await q(`SELECT status::text, "paymentStatus"::text AS paid, "reviewReason" FROM "Order" WHERE number = $1`, [number]))[0];
    expect(o.status === "CONFIRMED" && o.paid === "PAID", `the late payment left the order ${o.status}/${o.paid}`);
    expect(o.reviewReason === "Paid after the hold expired; items were still available", `review reason ${o.reviewReason}`);
    expect((await q(`SELECT status::text FROM "Specimen" WHERE code = 'CF-LPS-0090'`))[0].status === "SOLD", "the coral isn't sold");
    expect(said.length === 0, `a page said the order wasn't paid: ${said[0]}`);
  });

  /* ───────── The hold running out ───────── */
  await check("Hold expiry with HOLD_MINUTES=1 releases the coral", async () => {
    const { p, panel, number, ends } = await expiry;
    await p
      .locator("[data-hold-message]")
      .filter({ hasText: "The hold ended and the items are back on sale." })
      .waitFor({ timeout: Math.max(5_000, ends - Date.now() + 15_000) });
    expect((await panel.locator("[data-status-flip]").getAttribute("data-status")) === "AVAILABLE", "the panel didn't flip the coral back");
    // The worker releases it (every 2 seconds here): the shop offers it again.
    await eventually("the worker's release", async () => (await orderRow(number)).status === "EXPIRED", 20_000);
    const shop = await fresh(phone);
    await shop.goto(BASE + "/corals/sps/yellow-purple-acropora/cf-sps-0144", { waitUntil: "load" });
    await shop.locator('[data-status-flip][data-status="AVAILABLE"]').first().waitFor();
    expect((await shop.getByRole("button", { name: "Add to bag" }).filter({ visible: true }).count()) > 0, "the released coral can't be bought");
    // The shopper's bag still has it, to check out again; the return page says the hold ended.
    await panel.getByRole("button", { name: "Start again" }).click();
    await panel.waitFor({ state: "detached" });
    await p.locator("form aside").getByText("Yellow & Purple Acropora").first().waitFor();
    await p.reload({ waitUntil: "load" });
    await p.locator('form[data-hydrates][data-ready="true"]').waitFor();
    await p.locator("form aside").getByText("Yellow & Purple Acropora").first().waitFor();
    await p.goto(BASE + `/checkout/return?order=${number}`, { waitUntil: "load" });
    await p.getByRole("heading", { name: "Your hold has ended" }).waitFor();
    const ended = await p.locator("[data-hold-ended]").innerText();
    expect(!/wasn.t paid|not charged/i.test(ended) && /If you completed the payment, we.ll email you/.test(ended), `the ended page says "${ended}"`);
    await shop.close();
  });

  /* ───────── Accessibility of the new pages ───────── */
  await check("Axe finds no serious or critical issues on checkout, the hold panel, confirmation and lookup", async () => {
    const problems = [];
    const scan = async (page, label, include) => {
      const builder = new AxeBuilder({ page });
      if (include) builder.include(include);
      const { violations } = await builder.analyze();
      for (const v of violations.filter((x) => x.impact === "serious" || x.impact === "critical")) {
        // The one accepted exception (docs/design-issues-for-review.md, Storefront 15): the quiet "Photo placeholder" label.
        const nodes = v.nodes.filter((n) => !(v.id === "color-contrast" && />Photo placeholder<\/span>/.test(n.html)));
        if (nodes.length)
          problems.push(
            `${label}: ${v.id} on ${nodes
              .map((n) => n.target.join(" "))
              .slice(0, 3)
              .join(" | ")}`,
          );
      }
    };
    if (mixedPage) await scan(mixedPage, "confirmation");
    const p = await fresh({ ...desktop, reducedMotion: "reduce" });
    await addToBag(p, "/marine-life/fish/yellow-watchman-goby", { name: "Yellow Watchman Goby" });
    await toCheckout(p);
    await scan(p, "checkout");
    // Once more with a member code applied, and once with its error showing.
    await applyCode(p, "NOPE99");
    await p.getByRole("alert").filter({ hasText: "We don't recognise this code." }).waitFor();
    await scan(p, "checkout, member code refused");
    await applyCode(p, "TAN88");
    await p.getByRole("status").filter({ hasText: "Member code applied" }).waitFor();
    await scan(p, "checkout, member code applied");
    await fillContact(p, { email: "axe@example.com" });
    await p.getByRole("checkbox").check();
    const { panel } = await placeOrder(p);
    // The checkout form behind the dialog was scanned above; here only the dialog itself (the form's Pay button
    // changes state behind the modal while it opens, which made this scan flaky on WebKit).
    await scan(p, "hold panel", '[role="dialog"]');
    await panel.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await panel.waitFor({ state: "detached" });
    await p.goto(BASE + "/order-lookup", { waitUntil: "load" });
    await scan(p, "order lookup");
    await p.goto(BASE + "/checkout/return?order=CF-10001", { waitUntil: "load" });
    await scan(p, "return page without the cookie");
    expect(problems.length === 0, problems.join("\n"));
  });

  await check("No JavaScript errors", async () => {
    const all = [...errors, ...strayLoadFailed()];
    expect(all.length === 0, all.slice(0, 3).join(" | "));
  });

  await browser.close();
  await worker.stop();
  await fake.stop();
  await db.end();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter(([s]) => s === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed && process.env.SHOW_WORKER_LOG) console.log(worker.output());
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
