/**
 * Consumer journey checks, written from a shopper's point of view.
 *
 * Run against a running site started with the checkout settings (the script starts the fake HitPay on port 4010
 * itself, for the checkout steps; see tests/e2e/checkout-journeys.cjs for the full list):
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run build && DATABASE_URL=$DATABASE_URL_TEST HITPAY_API_BASE=http://localhost:4010 HITPAY_API_KEY=e2e-hitpay-key \
 *     HITPAY_WEBHOOK_SALT=e2e-hitpay-salt HOLD_MINUTES=1 EMAIL_TRANSPORT=log npm start
 *   BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs
 * Requires Playwright with Chromium available (`require("playwright")`).
 * Exits non-zero if any check fails.
 */
const { readFileSync } = require("node:fs");
const { chromium, devices } = require("playwright");
const { AxeBuilder } = require("@axe-core/playwright");
const { startFakeHitPay } = require("./lib/checkout-env.cjs");
const BASE = process.env.BASE_URL || "http://localhost:3000";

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

/** On the open hold panel: Pay now, then Pay on the fake HitPay page. */
async function payAtHitPay(page) {
  await page.getByRole("dialog", { name: "Held for you while you pay" }).getByRole("link", { name: "Pay now" }).click();
  await page.waitForURL(/:4010\/checkout\//);
  await page.getByRole("button", { name: "Pay", exact: true }).click();
}

(async () => {
  const fake = await startFakeHitPay(BASE);
  const browser = await chromium.launch();
  /**
   * Each browser is its own visitor, with its own address (X-Forwarded-For), as in the checkout journeys: the per-visitor
   * limits (two unpaid orders at once, the checkout and bag limits) then count each shopper alone.
   */
  let visitor = 0;
  const newVisitor = (opts = {}) => browser.newContext({ ...opts, extraHTTPHeaders: { ...opts.extraHTTPHeaders, "x-forwarded-for": `10.88.0.${++visitor}` } });
  const errors = [];
  const watch = (page) => {
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  };

  /* ───────── Mobile shopper: coral + dry goods, delivery ───────── */
  const m = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
  watch(m);

  await check("Homepage loads with hero headline", async () => {
    await m.goto(BASE + "/", { waitUntil: "load" });
    expect(await m.getByRole("heading", { level: 1, name: "Lime Acropora" }).isVisible(), "hero headline missing");
  });

  await check("Both stores' addresses and hours are in the footer and the Visit block, with no sideways scroll on a phone", async () => {
    for (const where of [m.locator("footer"), m.locator("#visit")]) {
      for (const text of [
        "160 Changi Road",
        "#B1-04 Hexacube",
        "Singapore 419728",
        "Monday to Sunday, 12pm to 8pm",
        "236 Yishun Ring Road",
        "Singapore 760236",
        "Monday to Saturday, 12pm to 7pm",
        "Closed on Sunday",
      ])
        expect((await where.getByText(text, { exact: true }).count()) > 0, `"${text}" missing`);
      expect((await where.getByText(/address to be confirmed|hours to be confirmed/i).count()) === 0, "the old placeholder is still shown");
    }
    const wide = await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(!wide, "the homepage scrolls sideways on a phone");
  });

  await check("Mobile menu opens, shows links and closes on navigation", async () => {
    await m.getByRole("button", { name: "Open menu" }).click();
    const nav = m.getByRole("navigation", { name: "Mobile" });
    await nav.getByRole("link", { name: "Corals" }).waitFor();
    await nav.getByRole("link", { name: "Corals" }).click();
    await m.waitForURL(/\/corals\/sps/);
    await m.getByRole("link", { name: "Check an order" }).waitFor({ state: "hidden", timeout: 2000 });
  });

  await check("Coral listing filter narrows results and can be cleared", async () => {
    const cards = m.locator("main ul li a[href*='/corals/']");
    const before = await cards.count();
    await m.getByRole("button", { name: /^Filter/ }).click();
    await m
      .getByRole("dialog", { name: "Filter corals" })
      .getByRole("button", { name: /^Montipora/ })
      .click();
    await m.getByRole("button", { name: /^Show \d+ results/ }).click();
    await m.waitForTimeout(300);
    const after = await cards.count();
    expect(after > 0 && after < before, `filter did not narrow (${before} → ${after})`);
    await m.getByRole("button", { name: "Clear all" }).click();
    await m.waitForTimeout(200);
    expect((await cards.count()) === before, "clear all did not restore results");
  });

  await check("A shopper filters by outlet: corals at Yishun, products in stock there, on a phone and with the keyboard", async () => {
    // Coral listing: the Outlet group in the filter sheet, written into the address.
    await m.goto(BASE + "/corals/sps", { waitUntil: "load" });
    await m.getByRole("button", { name: /^Filter/ }).click();
    const sheet = m.getByRole("dialog", { name: "Filter corals" });
    await sheet.getByRole("button", { name: /^Yishun/ }).click();
    await m.getByRole("button", { name: /^Show \d+ results/ }).click();
    await m.waitForURL(/outlet=yishun/);
    const outlets = await m.locator("main ul li a[href*='/corals/'] [data-outlet]").allInnerTexts();
    expect(outlets.length > 0 && outlets.every((t) => t.trim() === "At Yishun"), `coral outlets after the filter: ${outlets.join(", ")}`);
    let wide = await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(!wide, "the coral listing scrolls sideways on a phone");
    // A coral page says where the piece is.
    await m.goto(BASE + "/corals/sps/yellow-purple-acropora/cf-sps-0144", { waitUntil: "load" });
    await m.locator("main [data-outlet]").filter({ hasText: "At Yishun" }).first().waitFor();
    // Equipment: outlet chips (links), keeping the type chip; the chosen one is marked for screen readers.
    await m.goto(BASE + "/equipment", { waitUntil: "load" });
    const filter = m.getByRole("navigation", { name: "Filter by outlet" });
    await filter.getByRole("link", { name: "Yishun" }).focus();
    await m.keyboard.press("Enter");
    await m.waitForURL(/\/equipment\?outlet=yishun/);
    await filter.getByRole("link", { name: "Yishun" }).and(m.locator("[aria-current=page]")).waitFor();
    const notes = await m.locator("main ul li a[href*='/equipment/']").allInnerTexts();
    expect(notes.length > 0 && notes.every((t) => /In stock at [^\n]*Yishun/.test(t)), `products shown at Yishun: ${notes.length}`);
    wide = await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(!wide, "the equipment listing scrolls sideways on a phone");
    // New arrivals and search have the same chips.
    await m.goto(BASE + "/new-arrivals?outlet=yishun", { waitUntil: "load" });
    const arrivals = await m.locator("main [data-outlet]").allInnerTexts();
    expect(
      arrivals.every((t) => t.trim() === "At Yishun"),
      `new arrivals at Yishun: ${arrivals.join(", ")}`,
    );
    await m.goto(BASE + "/search?q=acropora", { waitUntil: "load" });
    await m.getByRole("navigation", { name: "Filter by outlet" }).getByRole("link", { name: "Changi Road" }).click();
    await m.waitForURL(/q=acropora&outlet=changi-road/);
    // The canonical address never carries the filter.
    const canonical = await m.goto(BASE + "/new-arrivals?outlet=yishun").then(() => m.locator('link[rel="canonical"]').getAttribute("href"));
    expect(!canonical || !canonical.includes("outlet"), `canonical is ${canonical}`);
  });

  await check("Coral page: add to bag, cannot add the same piece twice", async () => {
    await m.goto(BASE + "/corals/lps/hammer-coral/cf-lps-0089", { waitUntil: "load" });
    await m.getByRole("button", { name: "Add to bag" }).last().click();
    await m.getByRole("dialog", { name: "Your bag" }).waitFor();
    await m.getByRole("button", { name: "Continue shopping" }).click();
    const btn = m.getByRole("button", { name: /In your bag/ }).last();
    expect(await btn.isDisabled(), "specimen button should be disabled once in bag");
  });

  await check("Reserved coral cannot be bought", async () => {
    await m.goto(BASE + "/corals/sps/fox-flame-acropora/cf-sps-0139", { waitUntil: "load" });
    expect((await m.getByRole("button", { name: "Add to bag" }).count()) === 0, "reserved piece shows Add to bag");
    expect(await m.getByText(/Someone is checking out with this piece/).isVisible(), "reserved explanation missing");
  });

  await check("Dry goods: choose size, quantity capped at stock with a message", async () => {
    await m.goto(BASE + "/equipment/reef-salt-mix", { waitUntil: "load" });
    await m.getByRole("button", { name: /22 kg/ }).click();
    const inc = m.getByRole("button", { name: "Increase quantity" }).last();
    while (!(await inc.isDisabled())) await inc.click();
    await m.getByRole("button", { name: "Add to bag" }).last().click();
    await m.getByRole("button", { name: "Continue shopping" }).click();
    // Opening the drawer looks the bag up again: the note must still be there once that answer is in.
    const looked = m.waitForResponse((r) => r.url().includes("/api/bag/resolve"));
    await m.getByRole("button", { name: "Add to bag" }).last().click();
    await looked;
    await m.waitForTimeout(300);
    const notice = m.getByRole("dialog", { name: "Your bag" }).getByRole("status");
    expect(/We only have 3 of Reef Salt Mix, so your bag now holds 3\./.test(await notice.innerText()), "no stock-limit message");
  });

  await check("Checkout: missing details are pointed out, not silently blocked", async () => {
    await m.getByRole("link", { name: "Checkout" }).click();
    await m.waitForURL(/\/checkout\/?$/);
    await m.locator('form[data-ready="true"]').waitFor();
    await m.getByRole("button", { name: /^Pay/ }).click();
    expect(await m.getByRole("alert").filter({ hasText: "highlighted" }).isVisible(), "no validation message");
    expect(/\/checkout\/?$/.test(m.url()), "should stay on checkout");
  });

  await check("Checkout: phone number with a space is accepted", async () => {
    await m.fill("#phone", "8123 4567");
    expect(await m.$eval("#phone", (el) => el.checkValidity()), "'8123 4567' rejected");
  });

  await check("Checkout: delivery, pay, confirmation, bag emptied", async () => {
    await m.fill("#email", "shopper@example.com");
    await m.fill("#name", "Alex Tan");
    await m.getByText("Deliver to me").click();
    await m.fill("#postal", "123456");
    await m.fill("#street", "Blk 123 Example Street 45");
    await m.locator("input[type=checkbox][required]").check();
    expect(await m.getByText("no GST is charged").isVisible(), "no-GST note missing");
    expect((await m.getByText(/^GST$/).count()) === 0, "a GST line is still shown");
    await m.getByRole("button", { name: /^Pay/ }).click();
    await m.getByRole("heading", { name: "Held for you while you pay" }).waitFor();
    await payAtHitPay(m);
    await m.waitForURL(/\/checkout\/confirmation/, { timeout: 15000 });
    await m.getByRole("heading", { name: /Thank you, Alex/ }).waitFor({ timeout: 3000 });
    expect(await m.getByText("Reef Salt Mix").isVisible(), "ordered item missing on confirmation");
    await m.waitForTimeout(500);
    expect((await m.locator('[data-status-flip][data-status="SOLD"]').count()) > 0, "coral not shown as sold");
    await m
      .getByRole("button", { name: /Bag, 0 items/ })
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    expect((await m.getByRole("button", { name: /Bag, 0 items/ }).count()) === 1, "bag not emptied");
  });

  await check("Order lookup finds the order just placed", async () => {
    const number = (await m.locator("[data-order-number]").innerText()).trim();
    await m.goto(BASE + "/order-lookup", { waitUntil: "load" });
    await m.locator('form[data-ready="true"]').waitFor();
    await m.fill("#number", number);
    await m.fill("#email", "shopper@example.com");
    await m.getByRole("button", { name: "Check order" }).click();
    await m.getByText("Payment confirmed").waitFor({ timeout: 5000 });
    expect(await m.getByText("Paid, being prepared").isVisible(), "order status not shown");
  });

  /* ───────── Desktop shopper: search, browse, collection ───────── */
  const d = await (await newVisitor({ viewport: { width: 1440, height: 900 } })).newPage();
  watch(d);

  await check("Search finds by name and by specimen ID", async () => {
    // Results come from the server after the box has updated the address, so wait for them.
    await d.goto(BASE + "/search", { waitUntil: "load" });
    await d.locator("[data-hydrates][data-ready]").waitFor();
    // One main heading, even before any words are typed (screen readers and the page outline need it).
    expect((await d.getByRole("heading", { level: 1 }).count()) === 1, "search page has no single h1");
    await d.getByPlaceholder(/Search corals/).fill("tang");
    await d.getByText("Regal Blue Tang").first().waitFor({ timeout: 8000 });
    await d.getByPlaceholder(/Search corals/).fill("0146");
    await d.getByText("Lime Acropora").first().waitFor({ timeout: 8000 });
  });

  await check("Typing in the search box updates the address and results without losing focus", async () => {
    await d.goto(BASE + "/search", { waitUntil: "load" });
    await d.locator("[data-hydrates][data-ready]").waitFor();
    const box = d.getByPlaceholder(/Search corals/);
    await box.click();
    const entries = await d.evaluate(() => history.length);
    await box.pressSequentially("lime acro", { delay: 60 });
    await d.waitForURL((u) => u.pathname === "/search" && u.searchParams.get("q") === "lime acro", { timeout: 8000 });
    await d.getByText("Lime Acropora").first().waitFor({ timeout: 8000 });
    expect(await box.evaluate((el) => el === document.activeElement), "the search box lost focus");
    // The caret stays at the end, so more typing continues the word.
    await box.pressSequentially("pora", { delay: 60 });
    await d.waitForURL((u) => u.searchParams.get("q") === "lime acropora", { timeout: 8000 });
    expect((await box.inputValue()) === "lime acropora", `box says "${await box.inputValue()}"`);
    expect((await d.evaluate(() => history.length)) === entries, "typing added history entries");
    // A word that matches nothing shows the empty message; clearing the box shows the popular searches.
    await box.fill("zzzzq");
    await d.getByText(/No results for/).waitFor({ timeout: 8000 });
    await d.getByRole("button", { name: "Clear search" }).click();
    await d.getByText("Popular searches").waitFor();
    await d.waitForURL((u) => u.pathname === "/search" && u.search === "", { timeout: 8000 });
  });

  await check("The search box follows the address when it changes from outside the box", async () => {
    await d.goto(BASE + "/search?q=lime", { waitUntil: "load" });
    await d.locator("[data-hydrates][data-ready]").waitFor();
    const box = d.getByPlaceholder(/Search corals/);
    expect((await box.inputValue()) === "lime", `box says "${await box.inputValue()}"`);
    await d.getByText("Lime Acropora").first().waitFor();
    // The header's search link goes to /search with no words: the box must empty, not keep "lime".
    await d.getByRole("banner").getByRole("link", { name: "Search" }).click();
    await d.waitForURL((u) => u.pathname === "/search" && u.search === "", { timeout: 8000 });
    await d.waitForFunction(() => document.querySelector("input")?.value === "", null, { timeout: 5000 });
    await d.getByText("Popular searches").waitFor();
    // Typing still works after that, and the answer to what was typed doesn't wipe the box.
    await box.pressSequentially("hammer", { delay: 80 });
    await d.waitForURL((u) => u.searchParams.get("q") === "hammer", { timeout: 8000 });
    await d.getByText("Hammer Coral").first().waitFor({ timeout: 8000 });
    expect((await box.inputValue()) === "hammer", `box says "${await box.inputValue()}"`);
    // The back button is also a change from outside: it returns to the earlier address, with its words.
    await d.goBack();
    await d.waitForFunction(() => document.querySelector("input")?.value === "lime", null, { timeout: 5000 });
  });

  await check("Just landed rail drifts, and pauses on hover (desktop)", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    const track = d.locator("[data-rail-track]");
    await d.locator("[data-rail]").scrollIntoViewIfNeeded();
    const x = () => track.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
    const a = await x();
    await d.waitForTimeout(1200);
    const b = await x();
    expect(b < a, `rail did not drift (${a} → ${b})`);
    await d.locator("[data-rail]").hover();
    const c = await x();
    await d.waitForTimeout(800);
    expect(Math.abs((await x()) - c) < 1, "rail did not pause on hover");
    expect((await d.locator("[data-rail-track] [aria-hidden=true] a, [data-rail-track] a[tabindex='-1']").count()) > 0, "duplicates not hidden");
  });

  await check("Reduced motion: hero is shown at once and the rail is a plain row", async () => {
    const r = await (await newVisitor({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } })).newPage();
    watch(r);
    await r.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    const h1 = r.getByRole("heading", { level: 1 });
    expect((await h1.evaluate((el) => getComputedStyle(el.querySelector(".line > span")).transform)) === "none", "hero still animating");
    expect((await r.locator("[data-rail-track]").evaluate((el) => getComputedStyle(el).animationName)) === "none", "rail animates");
    await r.close();
  });

  await check("Without JavaScript the hero text is visible", async () => {
    const n = await (await newVisitor({ javaScriptEnabled: false })).newPage();
    await n.goto(BASE + "/", { waitUntil: "load" });
    await n.waitForTimeout(2600);
    expect(await n.getByRole("heading", { level: 1, name: "Lime Acropora" }).isVisible(), "hero hidden without JS");
    await n.close();
  });

  await check("Living hero: the water moves behind the photo, never over it, and the today strip reads the shop's own facts", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    expect((await d.locator("[data-hero] .hero-water").getAttribute("aria-hidden")) === "true", "the hero's water is not hidden from screen readers");
    // The photo is on top: the point at its centre belongs to the photo, not to a light layer.
    const onTop = await d.evaluate(() => {
      const r = document.querySelector("[data-hero] .hero-mask").getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!el?.closest(".hero-mask") && !el.closest(".hero-water");
    });
    expect(onTop, "a decorative layer sits over the hero photo");
    const blob = d.locator("[data-hero] .hero-blobs i").first();
    const t0 = await blob.evaluate((el) => getComputedStyle(el).transform);
    await d.waitForTimeout(1500);
    expect((await blob.evaluate((el) => getComputedStyle(el).transform)) !== t0, "the light in the hero does not drift");
    const strip = d.locator("[data-today]");
    const text = await strip.locator(".today-set").first().innerText();
    for (const fact of ["Changi Road open", "Yishun", "Delivery S$15, free from S$200"]) expect(text.includes(fact), `"${fact}" missing from the today strip`);
    expect(/\d+ corals? listed in the last 7 days/.test(text), "the new corals count is missing from the today strip");
    await strip.waitFor();
    expect((await strip.getAttribute("data-moving")) === "true", "the today strip does not move");
    expect((await strip.locator(".today-set:not([aria-hidden=true])").count()) === 1, "the strip's copies are read out");
    // The stop a keyboard lands on while it moves is named, not an unnamed group.
    const stop = strip.locator("[tabindex='0']");
    expect(
      (await stop.count()) === 1 && (await stop.getAttribute("role")) === "region" && (await stop.getAttribute("aria-label")) === "Today at the shop",
      "the moving strip's focus stop has no region role and name",
    );
    const x = () => strip.locator("[data-today-track]").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
    const a = await x();
    await d.waitForTimeout(1000);
    expect((await x()) < a, "the today strip does not drift");
    await strip.hover();
    const b = await x();
    await d.waitForTimeout(700);
    expect(Math.abs((await x()) - b) < 1, "the today strip does not stop on hover");
  });

  await check("Reduced motion: the hero's water and the today strip stand still, everything shown", async () => {
    const r = await (await newVisitor({ reducedMotion: "reduce", ...devices["iPhone 13"] })).newPage();
    watch(r);
    await r.goto(BASE + "/", { waitUntil: "load" });
    expect((await r.locator("[data-hero] .hero-float").evaluate((el) => getComputedStyle(el).animationName)) === "none", "the hero photo floats");
    expect(
      (await r
        .locator("[data-hero] .hero-blobs i")
        .first()
        .evaluate((el) => getComputedStyle(el).animationName)) === "none",
      "the hero light drifts",
    );
    const strip = r.locator("[data-today]");
    expect((await strip.getAttribute("data-moving")) === "false", "the today strip moves");
    expect((await strip.locator(".today-dup").count()) === 0, "the today strip has copies");
    const fits = await strip.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(fits, "the static today strip runs off the side of a phone");
    // Every later section is shown at once: nothing waits to rise in.
    expect((await r.locator("[data-reveal]").count()) === 0, "a block is waiting to rise in under reduced motion");
    await r.close();
  });

  await check("Deeper sections: wave edges instead of lines, no depth labels, and blocks rise in once seen", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    const story = d.locator("#story");
    expect((await story.locator("svg.wave-edge[aria-hidden=true]").count()) === 1, "the story section has no wave edge");
    const bg = await story.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg !== "rgba(0, 0, 0, 0)" && bg !== "rgb(10, 23, 51)", `the story section is not a deeper navy (${bg})`);
    expect(!/\b\d+\s?m\b/.test(await story.innerText()), "a depth label is shown in the story section");
    // Below the screen, the story's words wait to rise in (still in the page for screen readers)…
    const block = "#story .container-wide > div:first-child";
    await d.waitForFunction((sel) => document.querySelector(sel)?.dataset.reveal === "pending", block, { timeout: 4000 });
    expect(await story.getByRole("heading", { name: "A reef shop in Singapore" }).count(), "the story heading is not in the page");
    // …and rise in, once, when scrolled to.
    await story.scrollIntoViewIfNeeded();
    await d.waitForFunction((sel) => getComputedStyle(document.querySelector(sel)).opacity === "1", block, { timeout: 4000 });
  });

  await check("Without JavaScript the later sections are shown (nothing waits to rise in)", async () => {
    const n = await (await newVisitor({ javaScriptEnabled: false })).newPage();
    await n.goto(BASE + "/", { waitUntil: "load" });
    const op = await n.locator("#story h2").evaluate((el) => getComputedStyle(el.parentElement).opacity);
    expect(op === "1" && (await n.locator("[data-reveal]").count()) === 0, "the story block is hidden without JavaScript");
    expect((await n.locator("[data-today] li").count()) > 0, "the today strip is empty without JavaScript");
    await n.close();
  });

  await check("Equipment tiles: a link per type plus Additives, icons hidden from screen readers, the icon moves on hover", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    const tiles = d.locator("#equipment-tiles [data-equipment-tile]");
    const hrefs = await tiles.evaluateAll((els) => els.map((a) => a.getAttribute("href")));
    expect(hrefs.length >= 2 && hrefs.at(-1) === "/additives", `equipment tiles: ${hrefs.join(", ")}`);
    expect(
      hrefs.slice(0, -1).every((h) => /^\/equipment\?sub=/.test(h)),
      `a type tile does not filter the equipment listing: ${hrefs.join(", ")}`,
    );
    expect(
      (await tiles.evaluateAll((els) => els.every((a) => a.innerText.trim() && a.querySelector("svg")?.getAttribute("aria-hidden") === "true"))) === true,
      "a tile has no name or its icon is read out",
    );
    // The featured product keeps its own photo on its white panel.
    expect((await d.locator("section.deep-1 a.bg-white img").count()) === 1, "the featured product's photo panel is missing");
    const tile = tiles.first();
    await tile.scrollIntoViewIfNeeded();
    const moving = tile.locator(".eq-spin, .eq-beam, .eq-bubble, .eq-drop, .eq-lid").first();
    expect((await moving.evaluate((el) => getComputedStyle(el).animationName)) === "none", "the icon moves before hover on a desktop");
    await tile.hover();
    await d.waitForTimeout(200);
    expect((await moving.evaluate((el) => getComputedStyle(el).animationName)) !== "none", "the icon does not move on hover");
    // The Equipment page shows the same tiles until a type is chosen; a tile filters the listing.
    await d.goto(BASE + "/equipment", { waitUntil: "load" });
    const types = d.getByRole("navigation", { name: "Equipment types" });
    await types.getByRole("link", { name: "Filtration" }).click();
    await d.waitForURL(/\/equipment\?sub=Filtration/);
    await d.locator("a[aria-current=page]", { hasText: "Filtration" }).waitFor({ timeout: 5000 });
    expect((await types.count()) === 0, "the type tiles stay after a type is chosen");
  });

  await check("Equipment tiles on a phone: two columns, no sideways scroll, icons move in view; still under reduced motion", async () => {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const p = await (await newVisitor({ ...devices["iPhone 13"], reducedMotion })).newPage();
      watch(p);
      await p.goto(BASE + "/", { waitUntil: "load" });
      const grid = p.locator("#equipment-tiles");
      await grid.scrollIntoViewIfNeeded();
      const cols = await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
      expect(cols === 2, `${cols} tile columns on a phone`);
      expect(!(await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)), "the homepage scrolls sideways");
      const first = grid.locator("[data-equipment-tile]").first();
      const anim = () =>
        first
          .locator(".eq-spin, .eq-beam, .eq-bubble, .eq-drop, .eq-lid")
          .first()
          .evaluate((el) => getComputedStyle(el).animationName);
      if (reducedMotion === "reduce") {
        await p.waitForTimeout(500);
        expect((await anim()) === "none" && (await first.getAttribute("data-live")) === null, "an icon moves under reduced motion");
      } else {
        await p.waitForFunction(() => document.querySelector("#equipment-tiles [data-equipment-tile]")?.dataset.live === "true", null, { timeout: 4000 });
        expect((await anim()) !== "none", "the icon does not move in view on a phone");
        // Off screen it stops.
        await p.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await p.waitForFunction(() => !document.querySelector("#equipment-tiles [data-equipment-tile]")?.dataset.live, null, { timeout: 4000 });
      }
      await p.goto(BASE + "/equipment", { waitUntil: "load" });
      expect(!(await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)), "the equipment page scrolls sideways");
      await p.close();
    }
  });

  await check("Depth dive: no gauge, and the background darkens as you scroll", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    expect((await d.locator("[data-depth-dive] .depth-gauge, [data-depth-readout]").count()) === 0, "depth gauge is still shown");
    const text = await d.locator("[data-depth-dive]").innerText();
    expect(!/\d+\s?m\s·/.test(text), "depth labels (e.g. '20 m · Low light') are still shown");
    const deep = d.locator("[data-depth-dive] .depth-l2");
    await d.locator("[data-depth-dive]").scrollIntoViewIfNeeded();
    await d.waitForTimeout(300);
    const a = parseFloat(await deep.evaluate((el) => getComputedStyle(el).opacity));
    await d.mouse.wheel(0, 2400);
    await d.waitForTimeout(500);
    const b = parseFloat(await deep.evaluate((el) => getComputedStyle(el).opacity));
    expect(b > a, `background did not darken (${a} → ${b})`);
  });

  await check("Shelf arrows scroll on product pages", async () => {
    await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
    const fwd = d.getByRole("button", { name: "Scroll forward" }).first();
    await fwd.scrollIntoViewIfNeeded();
    expect(!(await fwd.isDisabled()), "forward arrow disabled at start");
    await fwd.click();
    await d.waitForTimeout(900);
    expect(!(await d.getByRole("button", { name: "Scroll back" }).first().isDisabled()), "did not scroll");
  });

  await check("The coral page has no Tank row", async () => {
    await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
    const rows = await d.locator("main dl dt").allInnerTexts();
    expect(rows.includes("Size") && rows.includes("Lighting"), `fact rows missing: ${rows.join(", ")}`);
    expect(!rows.some((r) => /tank/i.test(r)), `Tank row still shown: ${rows.join(", ")}`);
    // Q17 answered (outlets design): the shopper chooses the outlet at checkout; nothing is "to be confirmed".
    const content = await d.content();
    expect(content.includes("Collect from one of our outlets: choose which, and the day and time, at checkout."), "the coral page's collection text is old");
    expect(!content.includes("which store (to be confirmed)"), "the coral page still says the store is to be confirmed");
    expect((await d.locator("main dl dd").first().innerText()).trim() === "6 cm", "size is not shown as typed");
  });

  await check(
    "Phone gallery: several photos swipe sideways with dots that follow (Photo 2 of 3); one photo has no dots; desktop shows one at a time",
    async () => {
      // The TEST seed gives each item at most one real photo; a coral without one (CF-SPS-0142) shows the three labelled
      // placeholder slots, which is the several-photo case. CF-SPS-0146 has one photo.
      const g = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
      watch(g);
      await g.goto(BASE + "/corals/sps/fox-flame-acropora/cf-sps-0142", { waitUntil: "load" });
      const track = g.locator("main [data-gallery]");
      const r = await track.evaluate((el) => ({
        ox: getComputedStyle(el).overflowX,
        snap: getComputedStyle(el).scrollSnapType,
        wide: el.scrollWidth > el.clientWidth + 10,
      }));
      expect(r.ox === "auto" && r.snap.startsWith("x") && r.wide, `the row doesn't scroll sideways: ${JSON.stringify(r)}`);
      const dots = g.locator("main [data-gallery-dots] button");
      expect((await dots.count()) === 3, `${await dots.count()} dots`);
      expect((await dots.nth(1).getAttribute("aria-label")) === "Photo 2 of 3", `dot reads "${await dots.nth(1).getAttribute("aria-label")}"`);
      expect((await dots.nth(0).getAttribute("aria-current")) === "true", "the first dot isn't current");
      // A swipe is a scroll of the row: the dot follows it.
      await track.evaluate((el) => el.scrollTo({ left: el.clientWidth, behavior: "auto" }));
      await g.waitForFunction(() => document.querySelectorAll("main [data-gallery-dots] button")[1]?.getAttribute("aria-current") === "true", null, {
        timeout: 2000,
      });
      // A dot scrolls the row to its photo, and that photo is the one that would fly to the bag.
      await dots.nth(2).click();
      await g.waitForFunction(
        () => {
          const el = document.querySelector("main [data-gallery]");
          return el && Math.abs(el.scrollLeft - 2 * el.clientWidth) < 4;
        },
        null,
        { timeout: 3000 },
      );
      expect(
        await g.evaluate(() => [...document.querySelectorAll("main [data-gallery] > div")].indexOf(document.querySelector("[data-fly-source]")) === 2),
        "the fly source isn't the photo showing",
      );
      expect(await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page scrolls sideways");
      const { violations } = await new AxeBuilder({ page: g }).include("main [data-gallery]").include("main [data-gallery-dots]").analyze();
      const bad = violations.filter(
        (v) =>
          (v.impact === "serious" || v.impact === "critical") &&
          !(v.id === "color-contrast" && v.nodes.every((n) => />Photo placeholder<\/span>/.test(n.html))),
      );
      expect(bad.length === 0, `axe: ${bad.map((v) => v.id).join(", ")}`);
      await g.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
      expect((await g.locator("main [data-gallery-dots]").count()) === 0, "one photo shows dots");
      expect((await g.locator("main [data-gallery] img").count()) === 1, "one photo, but more images in the row");
      await g.close();
      await d.goto(BASE + "/corals/sps/fox-flame-acropora/cf-sps-0142", { waitUntil: "load" });
      expect((await d.locator("main [data-gallery]").evaluate((el) => getComputedStyle(el).overflowX)) === "hidden", "the desktop gallery scrolls freely");
      await d.getByRole("button", { name: "Photo 2 of 3" }).click();
      await d.waitForTimeout(100);
      expect(await d.locator("main [data-gallery]").evaluate((el) => Math.abs(el.scrollLeft - el.clientWidth) < 4), "the desktop dot didn't switch the photo");
    },
  );

  await check(
    "Care bars sit beside the words, hidden from screen readers, filled by level, and fill once in view; a size bar marks the size; under reduced motion they are full at once",
    async () => {
      const c = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
      watch(c);
      await c.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
      await c.waitForTimeout(300);
      const facts = c.locator("main [data-specimen-facts]");
      expect((await facts.getAttribute("data-fill")) === "pending", "the bars below the screen aren't waiting to fill");
      const rows = await facts.evaluate((dl) =>
        [...dl.querySelectorAll("dd")]
          .filter((dd) => dd.querySelector("[data-care-bar]"))
          .map((dd) => {
            const bar = dd.querySelector("[data-care-bar]");
            return {
              words: dd.innerText.trim(),
              hidden: bar.getAttribute("aria-hidden"),
              on: bar.querySelectorAll("i[data-on]").length,
              of: bar.children.length,
            };
          }),
      );
      // Lime Acropora (TEST seed): High lighting, Medium–High flow, Expert care, Moderate growth. Placement gets no bar.
      expect(
        JSON.stringify(rows) ===
          JSON.stringify([
            { words: "High", hidden: "true", on: 5, of: 5 },
            { words: "Medium–High", hidden: "true", on: 4, of: 5 },
            { words: "Expert", hidden: "true", on: 3, of: 3 },
            { words: "Moderate", hidden: "true", on: 2, of: 3 },
          ]),
        `care bars: ${JSON.stringify(rows)}`,
      );
      const size = c.locator("main [data-size-bar]");
      expect((await size.getAttribute("aria-hidden")) === "true", "the size bar isn't hidden from screen readers");
      expect((await size.innerText()).trim() === "", "the size bar has text of its own");
      await facts.scrollIntoViewIfNeeded();
      await c.waitForFunction(() => document.querySelector("main [data-specimen-facts]")?.getAttribute("data-fill") === "in", null, { timeout: 3000 });
      await c.waitForTimeout(1300);
      const full = await c.evaluate(() => ({
        bar: getComputedStyle(document.querySelector("main [data-care-bar] i[data-on]"), "::after").transform,
        piece: getComputedStyle(document.querySelector("main .size-bar-piece")).transform,
        width: document.querySelector("main .size-bar-piece").style.width,
      }));
      expect(
        /^(none|matrix\(1, 0, 0, 1, 0, 0\))$/.test(full.bar) && /^(none|matrix\(1, 0, 0, 1, 0, 0\))$/.test(full.piece),
        `bars didn't fill: ${JSON.stringify(full)}`,
      );
      expect(full.width === "60%", `6 cm is drawn at ${full.width} of a 10 cm scale`);
      await c.close();
      const rm = await (await newVisitor({ ...devices["iPhone 13"], reducedMotion: "reduce" })).newPage();
      await rm.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
      await rm.waitForTimeout(300);
      expect((await rm.locator("main [data-specimen-facts]").getAttribute("data-fill")) === null, "under reduced motion the bars wait to fill");
      await rm.close();
    },
  );

  await check("The Available dot pulses only on a piece that is available (not reserved or sold), and not under reduced motion", async () => {
    const seen = new Set();
    for (const path of [
      "/corals/sps/walt-disney-acropora/cf-sps-0141",
      "/corals/sps/fox-flame-acropora/cf-sps-0139",
      "/corals/sps/strawberry-shortcake-acropora/cf-sps-0131",
    ]) {
      await d.goto(BASE + path, { waitUntil: "load" });
      const flip = d.locator("main [data-status-flip]").first();
      const status = await flip.getAttribute("data-status");
      seen.add(status === "AVAILABLE" ? "available" : "not");
      await d.waitForTimeout(200);
      const pulse = await flip.evaluate((el) => {
        const dot = el.querySelector(".flip-dot-pulse");
        return { on: el.getAttribute("data-pulse"), anim: dot ? getComputedStyle(dot, "::after").animationName : "" };
      });
      if (status === "AVAILABLE") expect(pulse.on === "on" && pulse.anim === "available-pulse", `${path}: no pulse while available (${JSON.stringify(pulse)})`);
      else expect(pulse.on === null && pulse.anim === "", `${path}: a ${status} piece pulses`);
    }
    expect(seen.size === 2, "the pages didn't show both an available and an unavailable piece");
    const rm = await (await newVisitor({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } })).newPage();
    await rm.goto(BASE + "/corals/sps/walt-disney-acropora/cf-sps-0141", { waitUntil: "load" });
    const anim = await rm.locator("main .flip-dot-pulse").evaluate((dot) => getComputedStyle(dot, "::after").animationName);
    expect(anim === "none", `under reduced motion the dot still pulses (${anim})`);
    await rm.close();
  });

  await check("After a coral's quick add, Escape closes the bag and gives focus to the card's link (the button is now 'in your bag')", async () => {
    const k = await (await newVisitor({ viewport: { width: 1440, height: 900 } })).newPage();
    watch(k);
    await k.goto(BASE + "/corals/sps", { waitUntil: "load" });
    // The card is pinned by its link: once added, its button is disabled and a "first enabled" filter moves on.
    const href = await k
      .locator("main [data-card]")
      .filter({ has: k.locator("[data-quick-add]:not([disabled])") })
      .first()
      .locator("a.card")
      .getAttribute("href");
    const card = k.locator("main [data-card]").filter({ has: k.locator(`a.card[href="${href}"]`) });
    await card.locator("a.card").focus();
    await k.keyboard.press("Tab");
    await k.keyboard.press("Enter");
    await k.getByRole("dialog", { name: "Your bag" }).waitFor();
    await k.waitForTimeout(400);
    await k.keyboard.press("Escape");
    await k.waitForTimeout(400);
    expect(await card.locator("[data-quick-add]").isDisabled(), "the quick add button didn't become 'in your bag'");
    expect(
      await card.locator("a.card").evaluate((a) => a === document.activeElement),
      `focus went to ${await k.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}`,
    );
    await k.close();
  });

  await check("A coral page opens from a wrong-case address by redirecting to the canonical one", async () => {
    const res = await d.goto(BASE + "/corals/sps/lime-acropora/CF-SPS-0146", { waitUntil: "load" });
    expect(new URL(d.url()).pathname === "/corals/sps/lime-acropora/cf-sps-0146", `ended on ${d.url()}`);
    expect(res.status() === 200, `status ${res.status()}`);
    const gone = await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-9999", { waitUntil: "load" });
    expect(gone.status() === 404, `unknown coral gave ${gone.status()}`);
  });

  await check("Soft corals page lists the soft corals; /corals/mushrooms redirects to its Mushrooms filter", async () => {
    const res = await d.request.get(BASE + "/corals/mushrooms", { maxRedirects: 0 });
    expect(res.status() === 308 && res.headers()["location"] === "/corals/soft-corals?type=Mushrooms", `got ${res.status()} ${res.headers()["location"]}`);
    await d.goto(BASE + "/corals/mushrooms", { waitUntil: "load" });
    expect(d.url() === BASE + "/corals/soft-corals?type=Mushrooms", `ended on ${d.url()}`);
    await d.getByRole("heading", { level: 1, name: "Soft corals" }).waitFor();
    await d.getByRole("button", { name: /^Filter \(1\)/ }).waitFor({ timeout: 5000 });
    expect((await d.locator("main ul li a[href*='/corals/soft-corals/']").count()) > 0, "no soft corals listed");
    expect(
      (await d.getByRole("link", { name: "Soft corals" }).count()) > 0 && (await d.getByRole("link", { name: /^Mushrooms$/ }).count()) === 0,
      "menus still say Mushrooms",
    );
    // Following the menu to plain Soft corals clears the preselected filter.
    await d.getByRole("navigation", { name: "Categories" }).getByRole("link", { name: "Soft corals" }).click();
    await d.waitForURL(BASE + "/corals/soft-corals");
    await d.getByRole("button", { name: /^Filter$/ }).waitFor({ timeout: 5000 });
    // An unknown ?type= shows the whole list, never an error.
    const all = await d.goto(BASE + "/corals/soft-corals?type=Nonsense", { waitUntil: "load" });
    expect(all.status() === 200 && (await d.getByRole("button", { name: /^Filter$/ }).count()) === 1, "unknown ?type= did not show the plain list");
  });

  await check("Equipment category links filter the listing", async () => {
    await d.goto(BASE + "/equipment?sub=Filtration", { waitUntil: "load" });
    // The filter reads ?sub= in the browser after hydration; wait for the active chip.
    await d.locator("a[aria-current=page]", { hasText: "Filtration" }).waitFor({ timeout: 5000 });
    const names = await d.locator("main ul li h3").allInnerTexts();
    expect(names.length === 1 && /Skimmer/.test(names[0]), `unexpected results: ${names.join(", ")}`);
  });

  await check("Desktop: fish to bag to collection checkout", async () => {
    await d.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await d.getByRole("button", { name: "Add to bag" }).first().click();
    await d.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
    await d.waitForURL(/\/checkout\/?$/);
    await d.locator('form[data-ready="true"]').waitFor();
    await d.fill("#email", "desk@example.com");
    await d.fill("#name", "Sam Lim");
    await d.fill("#phone", "91234567");
    await d.locator("input[type=checkbox][required]").check();
    await d.getByRole("button", { name: /^Pay/ }).click();
    await payAtHitPay(d);
    await d.waitForURL(/\/checkout\/confirmation/, { timeout: 15000 });
    await d.getByText(/ready to collect/).waitFor({ timeout: 5000 });
  });

  await check("Escape closes the bag drawer", async () => {
    await d.goto(BASE + "/equipment/alkalinity-test-kit", { waitUntil: "load" });
    await d.getByRole("button", { name: "Add to bag" }).first().click();
    await d.getByRole("dialog", { name: "Your bag" }).waitFor();
    await d.keyboard.press("Escape");
    await d.waitForTimeout(400);
    expect((await d.locator("[aria-hidden=true] [role=dialog][aria-label='Your bag']").count()) === 1, "drawer did not close");
  });

  await check("Checkout hold: coral flips to Reserved, Cancel keeps the bag, Pay again restarts the hold", async () => {
    await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
    await d.getByRole("button", { name: "Add to bag" }).first().click();
    await d.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
    await d.waitForURL(/\/checkout\/?$/);
    await d.locator('form[data-ready="true"]').waitFor();
    await d.fill("#email", "hold@example.com");
    await d.fill("#name", "Kim Tan");
    await d.fill("#phone", "91234567");
    await d.locator("input[type=checkbox][required]").check();
    const pay = d.getByRole("button", { name: /^Pay/ });
    const panel = d.getByRole("dialog", { name: "Held for you while you pay" });
    await pay.click();
    await pay.click({ force: true, timeout: 500 }).catch(() => {});
    await panel.waitFor();
    await d.waitForTimeout(500);
    expect((await panel.count()) === 1, "panel missing or doubled");
    expect((await d.locator("[data-status-flip]").first().getAttribute("data-status")) === "RESERVED", "not reserved");
    const firstEnds = Date.parse(await panel.getAttribute("data-hold-ends-at"));
    // Cancel releases the real hold (an order, since Phase 5) and keeps the form.
    await d.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await panel.waitFor({ state: "detached" });
    expect((await d.inputValue("#email")) === "hold@example.com", "form not kept");
    await d.waitForTimeout(1100);
    await pay.click();
    await panel.waitFor();
    expect(Date.parse(await panel.getAttribute("data-hold-ends-at")) > firstEnds, "hold did not restart");
    await d.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await panel.waitFor({ state: "detached" });
  });

  await check("Unknown pages show a friendly 404", async () => {
    const r = await d.goto(BASE + "/no-such-page", { waitUntil: "load" });
    expect(r.status() === 404, "expected 404 status");
    expect(await d.getByRole("heading", { name: /drifted away/ }).isVisible(), "404 page missing");
  });

  await check("Footer logo releases bubbles on hover", async () => {
    await d.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    const logo = d.locator("footer [data-logo-bubbles]");
    await logo.scrollIntoViewIfNeeded();
    await logo.hover();
    expect((await logo.getAttribute("data-playing")) === "true", "bubbles did not play");
  });

  await check("Specimen card ID decodes on hover and settles on the real code", async () => {
    await d.goto(BASE + "/corals/sps", { waitUntil: "load" });
    const card = d
      .locator("main a.card")
      .filter({ has: d.locator("[data-specimen-id]") })
      .first();
    const id = card.locator("[data-specimen-id]");
    const code = await id.getAttribute("data-code");
    await card.hover();
    await d.waitForTimeout(120);
    expect((await id.getAttribute("data-decoding")) === "true", "decode did not start");
    await d.waitForTimeout(800);
    expect((await id.locator("[aria-hidden=true]").innerText()).trim() === code && !(await id.getAttribute("data-decoding")), "did not settle on the code");
  });

  await check("Card's accessible name keeps the real specimen ID while it decodes", async () => {
    await d.goto(BASE + "/corals/sps", { waitUntil: "load" });
    const card = d
      .locator("main a.card")
      .filter({ has: d.locator("[data-specimen-id]") })
      .first();
    const code = await card.locator("[data-specimen-id]").getAttribute("data-code");
    await card.focus();
    await d.waitForTimeout(80);
    // Read the ID element's own accessible text (the photo's alt text also contains the code).
    const snap = await card.locator("[data-specimen-id]").ariaSnapshot();
    expect(snap.includes(code), `accessible text of the ID changed during decode: ${snap}`);
  });

  await check("Quick add on a coral card (phone) adds it to the bag and opens the drawer; the button sits beside the card's link, not inside it", async () => {
    const q = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(q);
    await q.goto(BASE + "/corals/sps", { waitUntil: "load" });
    const btn = q.locator("main [data-card] [data-quick-add]").first();
    await btn.waitFor();
    expect(await btn.evaluate((b) => !b.closest("a") && !!b.closest("[data-card]")?.querySelector("a.card")), "the quick add button is inside the card's link");
    const name = await btn.getAttribute("aria-label");
    expect(/^Add .+ CF-SPS-\d{4} to bag$/.test(name || ""), `the button's name reads "${name}"`);
    await btn.click();
    await q.getByRole("dialog", { name: "Your bag" }).waitFor();
    await q.getByRole("button", { name: "Bag, 1 items" }).waitFor();
    await q.close();
  });

  await check(
    "Add-to-bag moment: a card's photo flies to the bag (and is removed), bubbles rise, the drawer opens with the count; under reduced motion nothing flies",
    async () => {
      for (const reducedMotion of ["no-preference", "reduce"]) {
        const q = await (await newVisitor({ ...devices["iPhone 13"], reducedMotion })).newPage();
        watch(q);
        await q.goto(BASE + "/corals/sps", { waitUntil: "load" });
        const card = q
          .locator("main [data-card]")
          .filter({ has: q.locator("[data-quick-add]:not([disabled])") })
          .first();
        await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await card.locator("a.card img[data-loaded=true]").first().waitFor();
        await q.waitForTimeout(700); // the card has risen in
        await q.evaluate(() => {
          window.__moment = { flights: 0, bubbles: 0 };
          new MutationObserver((ms) =>
            ms.forEach((m) =>
              m.addedNodes.forEach((n) => {
                if (n.dataset?.bagFlight !== undefined) window.__moment.flights++;
                if (n.dataset?.bagBubble !== undefined) window.__moment.bubbles++;
              }),
            ),
          ).observe(document.body, { childList: true });
        });
        await card.locator("[data-quick-add]").click();
        if (reducedMotion === "no-preference") {
          // The bag changes at once: the count already reads 1 while the photo is still in flight.
          await q.waitForFunction(
            () => !!document.querySelector("[data-bag-flight]") && document.querySelector("[data-bag-icon]")?.getAttribute("aria-label") === "Bag, 1 items",
            null,
            { timeout: 1000 },
          );
        }
        await q.getByRole("dialog", { name: "Your bag" }).waitFor();
        await q.getByRole("button", { name: "Bag, 1 items" }).waitFor();
        await q.waitForTimeout(1500);
        const m = await q.evaluate(() => ({ ...window.__moment, left: document.querySelectorAll("[data-bag-flight], [data-bag-bubble]").length }));
        expect(m.left === 0, `${m.left} flight or bubble elements were not removed (${reducedMotion})`);
        if (reducedMotion === "reduce") expect(m.flights === 0 && m.bubbles === 0, `under reduced motion ${m.flights} flights and ${m.bubbles} bubbles ran`);
        else expect(m.flights === 1 && m.bubbles > 0, `${m.flights} flights and ${m.bubbles} bubbles ran`);
        await q.close();
      }
    },
  );

  /** On a phone: the first product card on /equipment with a photo and a quick add (one size, in stock), scrolled to and with its photo loaded, so the photo flies. */
  async function oneSizeCard(page) {
    await page.goto(BASE + "/equipment", { waitUntil: "load" });
    const href = await page
      .locator("main [data-card]")
      .filter({ has: page.locator("[data-quick-add]") })
      .filter({ has: page.locator("a.card img") })
      .first()
      .locator("a.card")
      .getAttribute("href");
    const card = page.locator("main [data-card]").filter({ has: page.locator(`a.card[href="${href}"]`) });
    await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await card.locator("a.card img[data-loaded=true]").first().waitFor();
    await page.waitForTimeout(700); // the card has risen in
    return card;
  }
  const drawerClosed = async (page) => (await page.locator("[aria-hidden=true] [role=dialog][aria-label='Your bag']").count()) === 1;

  await check("A double tap on a one-size product's quick add, or on Add to bag, adds one, not two; a later tap still adds another (phone)", async () => {
    const q = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(q);
    const card = await oneSizeCard(q);
    const href = await card.locator("a.card").getAttribute("href");
    const btn = card.locator("[data-quick-add]");
    await btn.click();
    await q.waitForTimeout(120); // a second tap while the photo is still flying
    await btn.click({ force: true });
    await q.getByRole("dialog", { name: "Your bag" }).waitFor();
    await q.waitForTimeout(600);
    let label = await q.locator("[data-bag-icon]").getAttribute("aria-label");
    expect(label === "Bag, 1 items", `two fast taps on quick add gave "${label}"`);
    // Once the drawer has opened, adding again is a real second add.
    await q.keyboard.press("Escape");
    await q.waitForTimeout(400);
    await btn.click();
    await q.getByRole("dialog", { name: "Your bag" }).waitFor();
    label = await q.locator("[data-bag-icon]").getAttribute("aria-label");
    expect(label === "Bag, 2 items", `a tap after the drawer had opened gave "${label}"`);
    await q.close();

    // The same product's page, Add to bag (the phone's bottom bar): the page's photo flies, so the drawer also waits.
    const p = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(p);
    await p.goto(BASE + href, { waitUntil: "load" });
    await p.locator("[data-fly-source] img").first().waitFor();
    await p.waitForFunction(() => document.querySelector("[data-fly-source] img")?.complete);
    await p.waitForTimeout(500);
    // Held as an element: after the first tap the same button reads "Added".
    const add = await p.getByRole("button", { name: "Add to bag" }).last().elementHandle();
    await add.click();
    await p.waitForTimeout(120);
    await add.click({ force: true });
    await p.getByRole("dialog", { name: "Your bag" }).waitFor();
    await p.waitForTimeout(600);
    label = await p.locator("[data-bag-icon]").getAttribute("aria-label");
    expect(label === "Bag, 1 items", `two fast taps on Add to bag gave "${label}"`);
    await p.close();
  });

  await check("After a quick add, the bag doesn't open by itself once the shopper has opened and closed it, or gone to another page (phone)", async () => {
    const q = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(q);
    let card = await oneSizeCard(q);
    await card.locator("[data-quick-add]").click();
    // Before the flight lands: open the bag from the header and close it again.
    await q.locator("[data-bag-icon]").click({ force: true });
    await q.getByRole("dialog", { name: "Your bag" }).waitFor();
    await q.keyboard.press("Escape");
    await q.waitForTimeout(1200);
    expect(await drawerClosed(q), "the bag opened again by itself after the shopper closed it");
    await q.close();

    const r = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(r);
    card = await oneSizeCard(r);
    const href = await card.locator("a.card").getAttribute("href");
    await card.locator("[data-quick-add]").click();
    await card.locator("a.card").click({ force: true });
    await r.waitForURL((u) => u.pathname === href);
    await r.waitForTimeout(1200);
    expect(await drawerClosed(r), "the bag slid over the item page the shopper went to");
    expect((await r.locator("[data-bag-icon]").getAttribute("aria-label")) === "Bag, 1 items", "the quick add was lost on the way");
    await r.close();
  });

  await check(
    "Safari-style clicks (the button takes no focus): closing the filter sheet or the bag gives focus back to the button that opened it (phone)",
    async () => {
      const q = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
      watch(q);
      // A script click, like a mouse click in Safari, leaves focus on the page body.
      const pressWithoutFocus = (loc) => loc.evaluate((b) => (document.activeElement?.blur(), b.click()));
      const focused = (loc) => loc.evaluate((b) => b === document.activeElement);
      const where = () => q.evaluate(() => document.activeElement?.outerHTML.slice(0, 80));
      await q.goto(BASE + "/corals/sps", { waitUntil: "load" });
      const filter = q.getByRole("button", { name: /^Filter/ });
      await pressWithoutFocus(filter);
      await q.getByRole("dialog", { name: "Filter corals" }).waitFor();
      await q.waitForTimeout(300);
      await q.keyboard.press("Escape");
      await q.waitForTimeout(400);
      expect(await focused(filter), `closing the filter sheet sent focus to ${await where()}`);

      const card = await oneSizeCard(q);
      const btn = card.locator("[data-quick-add]");
      await pressWithoutFocus(btn);
      await q.getByRole("dialog", { name: "Your bag" }).waitFor();
      await q.waitForTimeout(300);
      await q.keyboard.press("Escape");
      await q.waitForTimeout(400);
      expect(await focused(btn), `closing the bag sent focus to ${await where()}`);
      await q.close();
    },
  );

  await check("Cards line up: shelf cards share one height, and in a phone grid the price sits beside the quick add button", async () => {
    // A coral page's shelves ("More …"): every card as tall as its row.
    await d.goto(BASE + "/corals/sps", { waitUntil: "load" });
    await d.locator("main [data-card] a.card").first().click();
    await d.waitForURL(/\/corals\/sps\/.+\/CF-/i);
    const shelf = d.locator("section ul:has(> li > [data-card])").first();
    await shelf.scrollIntoViewIfNeeded();
    const heights = await shelf.evaluate((ul) =>
      [...ul.querySelectorAll(":scope > li")].map((li) => [li.getBoundingClientRect().height, li.querySelector(".fluoro-body").getBoundingClientRect().height]),
    );
    expect(heights.length > 1, `the shelf has ${heights.length} cards`);
    expect(
      heights.every(([li, body]) => Math.abs(li - body) < 2),
      `shelf cards don't fill their row: ${JSON.stringify(heights)}`,
    );

    const q = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(q);
    for (const path of ["/corals/sps", "/equipment"]) {
      await q.goto(BASE + path, { waitUntil: "load" });
      const off = await q.evaluate(() =>
        [...document.querySelectorAll("main [data-card]")]
          .filter((c) => c.querySelector("[data-quick-add]"))
          .map((c) => {
            const b = c.querySelector("[data-quick-add]").getBoundingClientRect();
            const ps = c.querySelectorAll("a.card p");
            const price = ps[ps.length - 1];
            const p = price.getBoundingClientRect();
            // The price line itself, below the space kept above it (its top padding).
            const top = p.top + parseFloat(getComputedStyle(price).paddingTop);
            return Math.round(Math.abs(b.top + b.height / 2 - (top + (p.bottom - top) / 2)));
          }),
      );
      expect(off.length > 1 && off.every((o) => o <= 2), `${path}: the quick add sits off its price line by ${JSON.stringify(off)} px`);
    }
    await q.close();
  });

  await check("Keyboard: Tab goes from a card's link to its quick add button, which shows while focused (desktop)", async () => {
    // networkidle: the bag has been read and checked, so a coral this shopper already holds shows as disabled before a card is picked.
    await d.goto(BASE + "/corals/sps", { waitUntil: "networkidle" });
    // A coral already in this shopper's bag has its button disabled ("in your bag"), which Tab skips.
    const card = d
      .locator("main [data-card]")
      .filter({ has: d.locator("[data-quick-add]:not([disabled])") })
      .first();
    await card.locator("a.card").focus();
    await d.keyboard.press("Tab");
    const active = await d.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.outerHTML.slice(0, 120));
    expect(/^Add .+ to bag$/.test(active), `Tab after the card's link reached "${active}"`);
    await d.waitForTimeout(500);
    const shown = await card.locator("[data-quick-add]").evaluate((b) => getComputedStyle(b).opacity);
    expect(shown === "1", `the focused quick add button has opacity ${shown}`);
  });

  await check("On a phone, the card nearest the middle of the screen lights up, one card at a time", async () => {
    const c = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(c);
    await c.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    for (const y of [700, 1400]) {
      await c.evaluate((y) => window.scrollTo(0, y), y);
      await c.waitForTimeout(900);
      const r = await c.evaluate(() => {
        const on = [...document.querySelectorAll("[data-centred]")];
        const box = on[0]?.getBoundingClientRect();
        const glow = on[0]?.querySelector(".fluoro-glow");
        return {
          n: on.length,
          off: box ? Math.abs(box.top + box.height / 2 - innerHeight / 2) / box.height : 9,
          glow: glow ? getComputedStyle(glow).opacity : "",
        };
      });
      expect(r.n === 1, `${r.n} cards are lit at y=${y}`);
      expect(r.off <= 1, `the lit card is not near the middle (y=${y})`);
      expect(r.glow === "1", `the lit card's glow has opacity ${r.glow}`);
    }
    await c.close();
  });

  await check("Cards below the screen rise in as they come into view; under reduced motion none is ever hidden", async () => {
    await d.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    await d.waitForTimeout(300);
    const pending = () => d.locator("main [data-card-grid] > [data-reveal=pending]").count();
    expect((await pending()) > 0, "no card waits below the screen");
    const h = await d.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < h; y += 400) {
      await d.evaluate((y) => window.scrollTo(0, y), y);
      await d.waitForTimeout(80);
    }
    await d.waitForTimeout(300);
    expect((await pending()) === 0, `${await pending()} cards are still hidden after scrolling past them`);
    const r = await (await newVisitor({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } })).newPage();
    await r.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    await r.waitForTimeout(300);
    expect((await r.locator("[data-reveal=pending]").count()) === 0, "a card is hidden under reduced motion");
    await r.close();
  });

  await check("Our Story torch follows the pointer", async () => {
    await d.goto(BASE + "/our-story", { waitUntil: "load" });
    const t = d.locator("[data-torch]");
    await t.scrollIntoViewIfNeeded();
    const b = await t.boundingBox();
    await d.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.5);
    await d.waitForTimeout(700);
    const x = parseFloat(await t.evaluate((el) => el.style.getPropertyValue("--x")));
    expect(x < 35, `torch did not follow (x=${x}%)`);
  });

  await check("Keyboard focus in the rail stays on screen (desktop)", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    await d.locator("[data-rail]").scrollIntoViewIfNeeded();
    await d.waitForTimeout(3000); // let the rail drift so the first cards are off to the left
    await d.locator("[data-rail] a.link").focus(); // "All new arrivals", just before the cards
    for (let i = 0; i < 3; i++) {
      await d.keyboard.press("Tab");
      await d.waitForTimeout(150);
      const r = await d.evaluate(() => document.activeElement.getBoundingClientRect().toJSON());
      expect(r.left >= 0 && r.right <= 1280, `focused card ${i + 1} is off screen (x=${Math.round(r.left)})`);
    }
  });

  await check("Rail never shows an empty strip on a wide screen", async () => {
    const w = await (await newVisitor({ viewport: { width: 2560, height: 1000 } })).newPage();
    await w.goto(BASE + "/", { waitUntil: "load" });
    await w.locator("[data-rail]").scrollIntoViewIfNeeded();
    await w.waitForTimeout(500);
    // Jump to the end of the loop, where the track is furthest left.
    const right = await w.locator("[data-rail-track]").evaluate((el) => {
      el.style.animationDelay = "-49.5s";
      return el.getBoundingClientRect().right;
    });
    expect(right >= 2560, `rail track ends at x=${Math.round(right)} on a 2560 px screen`);
    await w.close();
  });

  await check("Hold dialog keeps keyboard focus and returns it to Pay on cancel", async () => {
    await d.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await d.getByRole("button", { name: "Add to bag" }).first().click();
    await d.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
    await d.waitForURL(/\/checkout\/?$/);
    await d.locator('form[data-ready="true"]').waitFor();
    await d.fill("#email", "focus@example.com");
    await d.fill("#name", "Kim Tan");
    await d.fill("#phone", "91234567");
    const agree = d.locator("input[type=checkbox][required]");
    if (await agree.count()) await agree.check();
    await d.getByRole("button", { name: /^Pay/ }).click();
    const dialog = d.getByRole("dialog", { name: "Held for you while you pay" });
    await dialog.waitFor();
    for (let i = 0; i < 8; i++) {
      await d.keyboard.press("Tab");
      expect(await dialog.evaluate((el) => el.contains(document.activeElement)), `focus left the dialog after ${i + 1} Tabs`);
    }
    await d.getByRole("button", { name: "Cancel and return to checkout" }).click();
    await dialog.waitFor({ state: "detached" });
    // Waits for the focus to land (not a fixed pause); a focus that is lost, not late, still fails after 3 s.
    await d.waitForFunction(() => /^Pay/.test(document.activeElement?.textContent?.trim() ?? ""), null, { timeout: 3000 }).catch(() => {});
    const focused = await d.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent?.trim().slice(0, 30) ?? ""}`);
    expect(/^BUTTON Pay/.test(focused), `focus did not return to Pay (it is on ${focused})`);
  });

  await check("Dive torch text sits on a solid panel", async () => {
    await d.goto(BASE + "/our-story", { waitUntil: "load" });
    const bg = await d.locator("[data-torch] [data-torch-text]").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(!/rgba\(.*, 0\)|transparent/.test(bg) && !/\/ 0\)/.test(bg), `torch text has no backing (${bg})`);
  });

  await check("Footer logo is a link home", async () => {
    await d.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    expect((await d.locator("footer a[href='/'][data-logo-bubbles]").count()) === 1, "footer logo is not a link to /");
  });

  await check("Depth dive background stops at the end of its section (tablet)", async () => {
    const t = await (await newVisitor({ viewport: { width: 1000, height: 700 } })).newPage();
    await t.goto(BASE + "/", { waitUntil: "load" });
    // Scroll so the dive's last edge sits mid-screen, with the equipment section below it.
    const r = await t.evaluate(async () => {
      const s = document.querySelector("[data-depth-dive]");
      const bg = s.querySelector(".depth-bg");
      window.scrollTo({ top: s.getBoundingClientRect().top + window.scrollY + s.offsetHeight - 350, behavior: "instant" });
      await new Promise((res) => setTimeout(res, 300));
      return { sectionBottom: s.getBoundingClientRect().bottom, bgBottom: bg.getBoundingClientRect().bottom };
    });
    expect(r.bgBottom <= r.sectionBottom + 1, `background runs ${Math.round(r.bgBottom - r.sectionBottom)}px past the section`);
    await t.close();
  });

  await check("Our Story in the menu opens the Our Story page", async () => {
    await d.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    await d.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Our Story" }).click();
    await d.waitForURL(/\/our-story\/?$/);
    expect((await d.locator("[data-torch]").count()) === 1, "torch section missing");
  });

  await check("Header switches colours instantly, with no unreadable cross-fade", async () => {
    await d.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    const t = await d.getByRole("banner").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { props: cs.transitionProperty, durations: cs.transitionDuration };
    });
    const fades = t.props.split(",").some((p) => /^(all|color|background-color|border-color)$/.test(p.trim()));
    const timed = t.durations.split(",").some((v) => parseFloat(v) > 0);
    expect(!(fades && timed), `header still fades its colours (${t.props} / ${t.durations})`);
  });

  await check("Type: Newsreader headings and Latin names, Hanken body, mono only on IDs", async () => {
    await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
    const font = (sel) =>
      d
        .locator(sel)
        .first()
        .evaluate((el) => getComputedStyle(el).fontFamily + " | " + getComputedStyle(el).fontStyle);
    const h1 = await font("main h1");
    expect(/Newsreader/.test(h1), `heading font: ${h1}`);
    const body = await font("main p.t-small");
    expect(/Hanken Grotesk/.test(body) && !/^"?Inter/.test(body), `body font: ${body}`);
    const latin = await font("main .latin");
    expect(/Newsreader/.test(latin) && /italic/.test(latin), `Latin name: ${latin}`);
    const label = await font("main .eyebrow");
    expect(!/Plex Mono/.test(label), `label still mono: ${label}`);
    await d.goto(BASE + "/corals/sps", { waitUntil: "load" });
    const id = await font("main [data-specimen-id]");
    expect(/Plex Mono/.test(id), `specimen ID font: ${id}`);
  });

  await check("The dot next to New is gold", async () => {
    await d.goto(BASE + "/corals/sps", { waitUntil: "load" });
    const dot = await d
      .locator("main [data-new-dot]")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(dot === "rgb(235, 196, 85)", `New dot colour is ${dot}`);
  });

  const paint = (loc, prop) =>
    loc.evaluate((el, p) => {
      // Computed colours can be oklab(); paint onto a canvas to read plain RGB.
      const c = document.createElement("canvas").getContext("2d");
      c.fillStyle = getComputedStyle(el)[p];
      c.fillRect(0, 0, 1, 1);
      return Array.from(c.getImageData(0, 0, 1, 1).data.slice(0, 3)).join(",");
    }, prop);

  await check("Deep sea colours on every page: navy background, gold button with navy text", async () => {
    for (const path of ["/corals/sps/lime-acropora/cf-sps-0146", "/policies/delivery"]) {
      await d.goto(BASE + path, { waitUntil: "load" });
      const bg = await paint(d.locator("main [data-surface], [data-surface='actinic']").last(), "backgroundColor");
      expect(bg === "10,23,51", `${path} background is ${bg}`);
    }
    await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
    const btn = d.locator("main button.btn-primary").first();
    expect((await paint(btn, "backgroundColor")) === "235,196,85", "button is not gold");
    expect((await paint(btn, "color")) === "10,23,51", "button text is not navy");
  });

  await check("Checkout is dark navy too, header included", async () => {
    await d.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await d.getByRole("button", { name: "Add to bag" }).first().click();
    await d.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
    await d.waitForURL(/\/checkout\/?$/);
    await d.waitForTimeout(400);
    const page = await paint(d.locator("main [data-surface]").first(), "backgroundColor");
    expect(page === "10,23,51", `checkout background is ${page}`);
    // The header is 80% opaque, so allow a little rounding in each channel.
    const header = (await paint(d.getByRole("banner"), "backgroundColor")).split(",").map(Number);
    expect(
      [10, 23, 51].every((v, i) => Math.abs(v - header[i]) <= 2),
      `checkout header is ${header.join(",")}`,
    );
  });

  await check("Top menu words are gold on every page; page titles and footer stay white", async () => {
    for (const path of ["/new-arrivals", "/policies/delivery"]) {
      await d.goto(BASE + path, { waitUntil: "load" });
      await d.waitForTimeout(300);
      for (const name of ["New Arrivals", "Corals", "Marine Life", "Equipment", "Our Story"]) {
        const c = await paint(d.getByRole("navigation", { name: "Main" }).getByRole("link", { name }), "color");
        expect(c === "235,196,85", `${name} on ${path} is ${c}`);
      }
    }
    await d.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    expect((await paint(d.locator("main h1"), "color")) === "238,242,255", "page title is not white");
    const foot = await paint(d.locator("footer").getByRole("link", { name: "New Arrivals" }), "color");
    expect(foot !== "235,196,85", "footer link is still gold");
  });

  await check("Security headers are sent on pages (CSP, no framing, no sniffing, HSTS, no index)", async () => {
    for (const path of ["/", "/checkout/", "/admin/"]) {
      const res = await d.goto(BASE + path, { waitUntil: "load" });
      const h = res.headers();
      expect(/frame-ancestors 'none'/.test(h["content-security-policy"] || ""), `${path}: CSP missing or allows framing`);
      expect(/object-src 'none'/.test(h["content-security-policy"] || ""), `${path}: CSP allows plugins`);
      expect(h["x-frame-options"] === "DENY", `${path}: X-Frame-Options is ${h["x-frame-options"]}`);
      expect(h["x-content-type-options"] === "nosniff", `${path}: X-Content-Type-Options missing`);
      expect(/max-age=\d{7,}/.test(h["strict-transport-security"] || ""), `${path}: HSTS missing`);
      expect(h["referrer-policy"] === "strict-origin-when-cross-origin", `${path}: Referrer-Policy missing`);
      expect(/camera=\(\)/.test(h["permissions-policy"] || ""), `${path}: Permissions-Policy missing`);
      expect(/noindex/.test(h["x-robots-tag"] || ""), `${path}: X-Robots-Tag missing`);
      expect(!h["x-powered-by"], `${path}: X-Powered-By reveals the server`);
    }
  });

  await check("An old prototype bag is cleared without errors", async () => {
    const o = await (await newVisitor()).newPage();
    watch(o);
    for (const old of [
      JSON.stringify([
        { kind: "specimen", code: "CF-MUS-0101" },
        { kind: "variant", slug: "reef-salt-mix", variantId: "rsm-22", qty: 2 },
      ]),
      "{not json",
      "",
    ]) {
      await o.goto(BASE + "/", { waitUntil: "load" });
      await o.evaluate((v) => localStorage.setItem("cf-prototype-bag", v), old);
      await o.reload({ waitUntil: "load" });
      await o.getByRole("button", { name: /Bag, 0 items/ }).waitFor();
      expect((await o.evaluate(() => localStorage.getItem("cf-prototype-bag"))) === null, `old bag kept (${old.slice(0, 20)})`);
    }
    // A damaged new bag is read as empty, line by line.
    await o.evaluate(() => localStorage.setItem("cf-bag-v1", JSON.stringify([{ kind: "variant", variantId: 7, qty: "x" }, null, "s"])));
    await o.reload({ waitUntil: "load" });
    await o.getByRole("button", { name: /Bag, 0 items/ }).waitFor();
    await o.context().close();
  });

  await check("The bag keeps its lines when prices can't be fetched, and retries", async () => {
    const c = await newVisitor({ ...devices["iPhone 13"] });
    const o = await c.newPage();
    o.on("pageerror", (e) => errors.push(e.message)); // the refused and dropped requests below log console errors on purpose
    await o.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await o.getByRole("button", { name: "Add to bag" }).first().click();
    const drawer = o.getByRole("dialog", { name: "Your bag" });
    await drawer.getByRole("link", { name: "Checkout" }).waitFor();
    await drawer.getByRole("button", { name: "Close bag" }).click();
    const stored = await o.evaluate(() => localStorage.getItem("cf-bag-v1"));
    expect(/variantId/.test(stored || "") && !/priceCents|unitCents|title/.test(stored || ""), `bag storage holds more than ids: ${stored}`);
    // Too many requests from a shared network, then no network at all.
    for (const status of [429, "abort"]) {
      await o.route("**/api/bag/resolve", (r) => (status === "abort" ? r.abort() : r.fulfill({ status: 429, headers: { "retry-after": "30" }, body: "{}" })));
      await o.reload({ waitUntil: "load" });
      await o.getByRole("button", { name: /^Bag/ }).click();
      await drawer.getByText("Couldn\u2019t update prices. Try again.").first().waitFor();
      expect((await o.evaluate(() => localStorage.getItem("cf-bag-v1"))) === stored, `${status}: stored bag changed`);
      await o.unroute("**/api/bag/resolve");
      await drawer.getByRole("button", { name: "Try again" }).click();
      await drawer.getByText("Yellow Watchman Goby").waitFor();
      await drawer.getByRole("button", { name: "Close bag" }).click();
    }
    // What can no longer be bought is removed, with a note.
    await o.evaluate(() => localStorage.setItem("cf-bag-v1", JSON.stringify([{ kind: "specimen", code: "CF-SPS-0131" }])));
    await o.reload({ waitUntil: "load" });
    await o.getByRole("button", { name: /^Bag/ }).click();
    await drawer.getByText("1 item is no longer available and was removed.").waitFor();
    expect((await o.evaluate(() => localStorage.getItem("cf-bag-v1"))) === "[]", "removed line stayed in storage");
    await c.close();
  });

  await check("A removal note survives the drawer's own lookup", async () => {
    const c = await newVisitor({ ...devices["iPhone 13"] });
    const o = await c.newPage();
    watch(o);
    await o.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await o.getByRole("button", { name: "Add to bag" }).first().click();
    const drawer = o.getByRole("dialog", { name: "Your bag" });
    await drawer.getByRole("link", { name: "Checkout" }).waitFor();
    // Two lines, one of them a coral that has been sold.
    await o.evaluate(() => {
      const lines = JSON.parse(localStorage.getItem("cf-bag-v1") || "[]");
      localStorage.setItem("cf-bag-v1", JSON.stringify([...lines, { kind: "specimen", code: "CF-SPS-0131" }]));
    });
    const first = o.waitForResponse((r) => r.url().includes("/api/bag/resolve"));
    await o.reload({ waitUntil: "load" });
    await first;
    const second = o.waitForResponse((r) => r.url().includes("/api/bag/resolve"));
    await o.getByRole("button", { name: /^Bag/ }).click();
    await second;
    await o.waitForTimeout(300);
    await drawer.getByText("1 item is no longer available and was removed.").waitFor({ timeout: 2000 });
    await drawer.getByText("Yellow Watchman Goby").waitFor();
    await c.close();
  });

  await check("Checkout opened directly never flashes an empty bag", async () => {
    const c = await newVisitor({ ...devices["iPhone 13"] });
    const o = await c.newPage();
    watch(o);
    await o.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await o.getByRole("button", { name: "Add to bag" }).first().click();
    await o.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).waitFor();
    await o.addInitScript(() => {
      window.__sawEmpty = false;
      const look = () => {
        if ([...document.querySelectorAll("h1")].some((h) => h.textContent === "Your bag is empty")) window.__sawEmpty = true;
      };
      new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await o.goto(BASE + "/checkout", { waitUntil: "load" });
    await o.getByRole("button", { name: /^Pay/ }).waitFor();
    expect((await o.evaluate(() => window.__sawEmpty)) === false, "the empty-bag page showed while the bag was loading");
    await c.close();
  });

  /* ───────── Search engines, accessibility and live status (Phase 4 Task 5) ───────── */
  await check("JSON-LD is present and valid JSON", async () => {
    const read = async (path) => {
      await d.goto(BASE + path, { waitUntil: "load" });
      const texts = await d.locator('script[type="application/ld+json"]').evaluateAll((els) => els.map((e) => e.textContent));
      return texts.map((t) => JSON.parse(t));
    };
    const coral = await read("/corals/sps/lime-acropora/cf-sps-0146");
    const product = coral.find((x) => x["@type"] === "Product");
    expect(
      product && product.offers.priceCurrency === "SGD" && product.offers.price === "150.00",
      `coral Product/Offer: ${JSON.stringify(product && product.offers)}`,
    );
    expect(/^https:\/\/schema\.org\/(InStock|OutOfStock|SoldOut)$/.test(product.offers.availability), `availability ${product.offers.availability}`);
    expect(
      coral.some((x) => x["@type"] === "BreadcrumbList" && x.itemListElement.length === 3),
      "coral breadcrumb list missing",
    );
    const fish = await read("/marine-life/fish/regal-blue-tang");
    const tang = fish.find((x) => x["@type"] === "Product");
    expect(
      tang && tang.offers.length > 0 && tang.offers.every((o) => o.priceCurrency === "SGD" && /^\d+\.\d{2}$/.test(o.price)),
      "product offers missing or not decimal SGD",
    );
    expect(
      fish.some((x) => x["@type"] === "BreadcrumbList"),
      "product breadcrumb list missing",
    );
    // The homepage names both stores, each with its address and opening hours (confirmed by the owner on 2 Dec).
    const shops = (await read("/")).filter((x) => x["@type"] === "Store");
    expect(
      shops.length === 2 &&
        shops.map((x) => x.address.postalCode).join() === "419728,760236" &&
        shops.every((x) => x.openingHoursSpecification.length > 0 && x.openingHoursSpecification.every((o) => o.opens === "12:00")),
      `Store JSON-LD: ${JSON.stringify(shops)}`,
    );
    for (const path of ["/corals/sps", "/equipment"]) {
      expect(
        (await read(path)).some((x) => x["@type"] === "BreadcrumbList"),
        `${path}: breadcrumb list missing`,
      );
    }
    // The page also carries a canonical address and an Open Graph image from the photo.
    await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
    expect(
      (await d.locator('link[rel="canonical"]').getAttribute("href")) === "https://coralfanatics.com.sg/corals/sps/lime-acropora/cf-sps-0146",
      "canonical missing or wrong",
    );
    expect(
      /^https:\/\/coralfanatics\.com\.sg\/media\/.+\.jpg$/.test(await d.locator('meta[property="og:image"]').getAttribute("content")),
      "og:image is not the photo",
    );
  });

  await check("robots.txt and the sitemap follow the indexing setting", async () => {
    const robots = await d.request.get(BASE + "/robots.txt");
    expect(/Disallow: \/\s*$/m.test(await robots.text()), "robots.txt does not disallow everything");
    const home = await d.goto(BASE + "/", { waitUntil: "load" });
    expect(/noindex/.test(home.headers()["x-robots-tag"] || ""), "X-Robots-Tag missing");
    expect(/noindex/.test(await d.locator('meta[name="robots"]').getAttribute("content")), "robots meta is not noindex");
    expect(!/Prototype · /.test(await d.locator("body").innerText()), "the prototype label is back (the shop is open to customers)");
    const map = await (await d.request.get(BASE + "/sitemap.xml")).text();
    expect(map.includes("/corals/sps/walt-disney-acropora/cf-sps-0141") && map.includes("/equipment/reef-salt-mix"), "sitemap misses what is on sale");
    expect(!map.includes("cf-sps-0131"), "sitemap lists a sold coral");
  });

  await check("Axe finds no serious or critical issues", async () => {
    // Reduced motion, so nothing is caught half-way through a fade.
    const a = await (await newVisitor({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } })).newPage();
    watch(a);
    const problems = [];
    for (const path of [
      "/",
      "/corals/sps",
      "/corals/sps/lime-acropora/cf-sps-0146",
      "/marine-life/fish/regal-blue-tang",
      "/equipment/reef-salt-mix",
      "/equipment",
      "/new-arrivals",
      "/new-arrivals?outlet=yishun",
      "/equipment?outlet=yishun",
      "/search?q=acro",
    ]) {
      await a.goto(BASE + path, { waitUntil: "networkidle" });
      await a.waitForTimeout(500);
      const { violations } = await new AxeBuilder({ page: a }).analyze();
      for (const v of violations.filter((x) => x.impact === "serious" || x.impact === "critical")) {
        // The one accepted exception: the quiet "Photo placeholder" label shown where a coral has no photo yet
        // (color-contrast, white at 35% on near-black). Raising it would change the approved look, so it is
        // listed in docs/design-issues-for-review.md (Storefront, item 15). Every other rule still applies to it.
        const nodes = v.nodes.filter((n) => !(v.id === "color-contrast" && />Photo placeholder<\/span>/.test(n.html)));
        if (nodes.length === 0) continue;
        problems.push(
          `${path}: ${v.id} (${v.impact}) on ${nodes
            .slice(0, 3)
            .map((n) => n.target.join(" "))
            .join(" | ")}`,
        );
      }
    }
    await a.close();
    expect(problems.length === 0, problems.join("\n"));
  });

  await check("Add to bag works with the keyboard alone", async () => {
    const k = await (await newVisitor({ viewport: { width: 1440, height: 900 } })).newPage();
    watch(k);
    await k.goto(BASE + "/corals/sps/walt-disney-acropora/cf-sps-0141", { waitUntil: "load" });
    await k.locator("[data-hydrates][data-ready], main").first().waitFor();
    let reached = false;
    for (let i = 0; i < 60 && !reached; i++) {
      await k.keyboard.press("Tab");
      reached = await k.evaluate(() => document.activeElement?.tagName === "BUTTON" && /^Add to bag/.test(document.activeElement.textContent.trim()));
    }
    expect(reached, "Tab never reached Add to bag");
    await k.keyboard.press("Enter");
    const drawer = k.getByRole("dialog", { name: "Your bag" });
    await drawer.waitFor();
    await drawer.getByText("Walt Disney Acropora").waitFor();
    // Focus is inside the drawer, and Escape closes it.
    expect(await drawer.evaluate((el) => el.contains(document.activeElement)), "focus stayed behind the drawer");
    // Tab, and Shift+Tab, wrap inside the drawer and never reach the page behind it.
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let i = 0; i < 12; i++) {
        await k.keyboard.press(key);
        expect(await drawer.evaluate((el) => el.contains(document.activeElement)), `${key} left the drawer (press ${i + 1})`);
      }
    }
    await k.keyboard.press("Escape");
    await k.waitForTimeout(400);
    expect((await k.locator("[aria-hidden=true] [role=dialog][aria-label='Your bag']").count()) === 1, "Escape did not close the drawer");
    await k.close();
  });

  await check("The bag gives focus back to Add to bag on Escape (a size, which stays enabled; a unique coral's button becomes 'In your bag')", async () => {
    const k = await (await newVisitor({ viewport: { width: 1440, height: 900 } })).newPage();
    watch(k);
    await k.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await k.waitForLoadState("networkidle");
    const add = k.getByRole("button", { name: "Add to bag" }).first();
    await add.focus();
    await k.keyboard.press("Enter");
    const drawer = k.getByRole("dialog", { name: "Your bag" });
    await drawer.waitFor();
    await k.keyboard.press("Escape");
    await k.waitForTimeout(400);
    expect(
      await k.evaluate(() => document.activeElement?.tagName === "BUTTON" && /^(Add to bag|Added)/.test(document.activeElement.textContent.trim())), // "Added" shows for 1.6 s after a click
      "focus did not return to Add to bag",
    );
    await k.close();
  });

  await check("The coral filter sheet keeps focus inside, closes on Escape and gives focus back to Filter", async () => {
    const k = await (await newVisitor({ viewport: { width: 1440, height: 900 } })).newPage();
    watch(k);
    await k.goto(BASE + "/corals/sps", { waitUntil: "load" });
    await k.waitForLoadState("networkidle");
    const filter = k.getByRole("button", { name: /^Filter/ });
    await filter.focus();
    await k.keyboard.press("Enter");
    const sheet = k.getByRole("dialog", { name: "Filter corals" });
    await sheet.getByRole("heading", { name: "Filter" }).waitFor();
    const inside = () => sheet.evaluate((el) => el.contains(document.activeElement));
    expect(await inside(), "focus did not move into the filter sheet");
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let i = 0; i < 40; i++) {
        await k.keyboard.press(key);
        expect(await inside(), `${key} left the filter sheet (press ${i + 1})`);
      }
    }
    await k.keyboard.press("Escape");
    await k.waitForTimeout(500);
    expect(
      await k.evaluate(() => /^Filter/.test(document.activeElement?.textContent?.trim() ?? "") && document.activeElement.tagName === "BUTTON"),
      "focus did not return to Filter",
    );
    await k.close();
  });

  await check("A coral marked sold in the admin shows Sold on the shop", async () => {
    const { password } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));
    const shop = await (await newVisitor({ ...devices["iPhone 13"] })).newPage();
    watch(shop);
    const coral = "/corals/sps/fox-flame-acropora/cf-sps-0143";
    await shop.goto(BASE + "/marine-life/fish/yellow-watchman-goby", { waitUntil: "load" });
    await shop.getByRole("button", { name: "Add to bag" }).first().click();
    await shop.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).waitFor();
    await shop.goto(BASE + coral, { waitUntil: "load" });
    await shop.getByRole("button", { name: "Add to bag" }).last().click();
    await shop.getByRole("dialog", { name: "Your bag" }).getByText("Fox Flame Acropora").waitFor();
    expect((await shop.locator('[data-status-flip][data-status="AVAILABLE"]').count()) > 0, "coral is not on sale to begin with");

    // Staff mark it sold in the admin, in their own browser.
    const staff = await (await newVisitor({ viewport: { width: 1280, height: 900 } })).newPage();
    watch(staff);
    await staff.goto(BASE + "/admin/sign-in");
    await staff.getByLabel("Email").fill("staff@e2e.test");
    await staff.getByLabel("Password").fill(password);
    await staff.getByRole("button", { name: "Sign in" }).click();
    await staff.waitForURL(BASE + "/admin");
    await staff.goto(BASE + "/admin/livestock/CF-SPS-0143");
    await staff.getByRole("button", { name: "Mark sold in store" }).click();
    const dialog = staff.getByRole("dialog");
    // Staff without "Change prices" sell at the listed price (security review L4): the price is shown, not editable.
    expect(await dialog.getByLabel("Price paid (S$)").isDisabled(), "staff can type another sale price");
    await dialog.getByRole("button", { name: "Mark sold" }).click();
    await staff.getByTestId("coral-status").filter({ hasText: "Sold" }).waitFor();
    await staff.close();

    // The shop shows it at once: Sold, no Add button, and the bag drops it with a note.
    await shop.goto(BASE + coral, { waitUntil: "load" });
    await shop.locator('[data-status-flip][data-status="SOLD"]').first().waitFor();
    expect((await shop.getByRole("button", { name: "Add to bag" }).count()) === 0, "a sold coral still offers Add to bag");
    expect(await shop.getByText("This piece has found a new home.").isVisible(), "sold explanation missing");
    const looked = shop.waitForResponse((r) => r.url().includes("/api/bag/resolve"));
    await shop.getByRole("button", { name: /^Bag/ }).click();
    await looked;
    const drawer = shop.getByRole("dialog", { name: "Your bag" });
    await drawer.getByText("1 item is no longer available and was removed.").waitFor({ timeout: 3000 });
    await drawer.getByText("Yellow Watchman Goby").waitFor();
    expect((await drawer.getByText("Fox Flame Acropora").count()) === 0, "the sold coral is still in the bag");
    await shop.close();
  });

  await check("A server error shows the shop's error page, with Try again and a way home, and leaks nothing", async () => {
    // /e2e-error throws while rendering on the server, only when HitPay is the local fake (the journeys' checkout settings).
    // Its own page, not watched: the 500 and the server error are the point here.
    const e = await (await newVisitor()).newPage();
    const res = await e.goto(BASE + "/e2e-error", { waitUntil: "load" });
    expect(res.status() !== 404, "/e2e-error is a 404: start the server with the checkout settings (HITPAY_API_BASE=http://localhost:4010)");
    expect(res.status() === 500, `the failing page answers ${res.status()}, not 500`);
    await e.getByRole("heading", { level: 1, name: "Something went wrong on our side" }).waitFor();
    expect(await e.getByRole("button", { name: "Try again" }).isVisible(), "no Try again button");
    expect(await e.locator("main").getByRole("link", { name: "Go to the homepage" }).isVisible(), "no way home");
    expect(await e.locator("header").first().isVisible(), "the shop's header is gone");
    // The code's "to be confirmed" phone and email aren't printed; the page points to the home page's details instead.
    const screen = (await e.locator("[data-error-screen]").textContent()) || "";
    expect(!screen.includes("to be confirmed"), `the error page reads: ${screen}`);
    expect(screen.includes("Our contact details are at the bottom of the home page."), `no pointer to the contact details: ${screen}`);
    // The thrown text is nowhere: not on the page, not in the HTML or the data the browser was sent.
    const html = await e.content();
    const body = await res.text();
    for (const text of [html, body]) {
      expect(!text.includes("e2e-error-detail"), "the error's message reached the browser");
      expect(!/at \w+ \(|\.tsx?:\d+/.test(text), "a stack trace reached the browser");
    }
    const ref = await e.getByText(/^Reference: /).textContent();
    expect(/^Reference: [A-Za-z0-9]{1,40}$/.test(ref || ""), `the reference reads "${ref}"`);
    // Its colours are the shop's: navy background, gold Try again.
    const bg = await e.evaluate(() => getComputedStyle(document.querySelector("[data-surface]")).backgroundColor);
    expect(bg === "rgb(10, 23, 51)", `background is ${bg}`);
    const gold = await e.getByRole("button", { name: "Try again" }).evaluate((b) => getComputedStyle(b).backgroundColor);
    expect(gold === "rgb(235, 196, 85)", `Try again is ${gold}`);
    // Try again asks the server again (and fails again here); the page stays the error page, not a blank one.
    await e.getByRole("button", { name: "Try again" }).click();
    await e.getByRole("heading", { level: 1, name: "Something went wrong on our side" }).waitFor();
    await e.close();
  });

  await check(
    "Photo grow: a card opens its own item page, its photo growing into the page's (no named photo left behind, back works); under reduced motion and with Ctrl+click nothing animates",
    async () => {
      for (const reducedMotion of ["no-preference", "reduce"]) {
        const ctx = await newVisitor({ viewport: { width: 1440, height: 900 }, reducedMotion });
        const q = await ctx.newPage();
        watch(q);
        await q.addInitScript(() => {
          window.__vt = { started: 0, failed: [] };
          const start = document.startViewTransition?.bind(document);
          if (start)
            document.startViewTransition = (arg) => {
              window.__vt.started++;
              const t = start(arg);
              t.ready.catch((e) => window.__vt.failed.push(String(e)));
              return t;
            };
        });
        const named = () =>
          q.evaluate(() => [...document.querySelectorAll("main *")].map((el) => getComputedStyle(el).viewTransitionName).filter((n) => n !== "none"));
        await q.goto(BASE + "/corals/sps", { waitUntil: "load" });
        const supported = await q.evaluate(() => typeof document.startViewTransition === "function");
        const link = q.locator("main [data-card] > a").first();
        const href = await link.getAttribute("href");
        const title = (await link.locator("h3").textContent()).trim();
        // Ctrl+click opens a new tab and leaves this page (and its card's photo) as it was.
        const [tab] = await Promise.all([ctx.waitForEvent("page"), link.click({ modifiers: ["Control"] })]);
        await tab.close();
        expect(q.url() === BASE + "/corals/sps", `Ctrl+click moved this tab to ${q.url()}`);
        expect((await named()).length === 0, `Ctrl+click left a named photo: ${await named()}`);
        await link.click();
        await q.waitForURL(BASE + href);
        await q.getByRole("heading", { level: 1, name: title }).waitFor();
        await q.waitForTimeout(800); // the transition has finished
        const vt = await q.evaluate(() => window.__vt);
        const want = reducedMotion === "reduce" || !supported ? 0 : 1;
        expect(vt.started === want, `${vt.started} view transitions started, expected ${want} (${reducedMotion})`);
        expect(vt.failed.length === 0, `the view transition failed: ${vt.failed.join("; ")}`);
        expect((await named()).length === 0, `named elements left on the item page: ${await named()}`);
        await q.goBack();
        await q.waitForURL(BASE + "/corals/sps");
        await q.locator("main [data-card]").first().waitFor();
        await q.waitForTimeout(600);
        expect((await named()).length === 0, `named elements left after going back: ${await named()}`);
        expect((await q.evaluate(() => window.__vt.failed)).length === 0, "a view transition failed on the way back");
        await ctx.close();
      }
    },
  );

  await check("No JavaScript errors during the journeys", async () => {
    const real = errors.filter((e) => !/404 \(Not Found\)/.test(e));
    expect(real.length === 0, real.slice(0, 3).join(" | "));
  });

  await browser.close();
  await fake.stop();
  for (const [s, n] of results) console.log(`${s === "PASS" ? "✓" : "✗"} ${n}`);
  const failed = results.filter(([s]) => s === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})();
