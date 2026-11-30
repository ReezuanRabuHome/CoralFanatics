/**
 * Phase 3 Part 2 screenshots for the owner (desktop, iPad, phone) and a recording on iPad of receiving a delivery and counting a size.
 * Uses only the shop's real photos (public/photos/). Needs a freshly prepared TEST database and a server on it.
 *
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   BASE_URL=http://localhost:3000 OUT=docs/design/phase3-part2 node tests/e2e/phase3-part2-screenshots.cjs
 */
const { readFileSync, mkdirSync, renameSync, readdirSync, rmSync } = require("node:fs");
const path = require("node:path");
const { chromium, devices } = require("playwright");
const { totp } = require("./lib/totp.cjs");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "screenshots";
const { password, secrets } = JSON.parse(readFileSync(".e2e/totp.json", "utf8"));

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }],
  ["ipad", { ...devices["iPad Pro 11"] }],
  ["phone", { ...devices["iPhone 13"] }],
];

// Counted products made through the editor, as the owner would. Photos are the shop's own.
const PRODUCTS = [
  {
    name: "Yellow Watchman Gobies",
    category: "Gobies",
    photo: "yellow-watchman-goby.jpg",
    sizes: [
      { name: "Small", price: "38", low: "2", stock: "2" },
      { name: "Large", price: "58", low: "2", stock: "7" },
    ],
  },
  {
    name: "Electric Blue Hermit Crabs",
    category: "Crabs",
    photo: "electric-blue-hermit-crabs.jpg",
    sizes: [{ name: "Pack of 3", price: "18", low: "3", stock: "10" }],
  },
  {
    name: "Nyos Quantum Skimmer",
    category: "Filtration",
    photo: "nyos-quantum-skimmer.jpg",
    sizes: [{ name: "Standard", price: "459", low: "1", stock: "4" }],
  },
];
const GOBY = PRODUCTS[0].name;
const CRABS = PRODUCTS[1].name;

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

/** Opens a page and waits until React has taken over and fonts have settled. */
async function go(page, url) {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => !document.querySelector("[data-hydrates]") || document.querySelector('[data-hydrates][data-ready="true"]'));
  await page.addStyleTag({ content: "html{scroll-behavior:auto !important}" });
}

async function shot(page, name, ctxName, { full = ctxName === "desktop" } = {}) {
  await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelector("[data-prototype-marker]")?.remove());
  const file = path.join(OUT, `${name}-${ctxName}.jpg`);
  await page.screenshot({ path: file, type: "jpeg", quality: 82, fullPage: full });
  console.log(file);
}

const size = (page, n) => page.getByRole("group", { name: `Size ${n}`, exact: true });

async function chooseCategory(page, name) {
  const value = await page
    .getByLabel("Category", { exact: true })
    .locator("option")
    .evaluateAll((opts, n) => opts.find((o) => o.textContent.replace(/^[\s –—-]+/, "").replace(/ \(hidden\)$/, "") === n)?.value, name);
  if (!value) throw new Error(`no category called ${name}`);
  await page.getByLabel("Category", { exact: true }).selectOption(value);
}

async function addSizeBlock(page, n) {
  for (let attempt = 0; attempt < 5 && (await size(page, n).count()) === 0; attempt++) {
    await page.getByRole("button", { name: "Add size" }).click();
    await size(page, n)
      .waitFor({ timeout: 4000 })
      .catch(() => {});
  }
}

/** Opens a size's adjust dialog from the product's own page or the stock table. */
async function openAdjust(page, product, sizeName, reason) {
  await page
    .getByRole("button", { name: `Adjust ${product}, ${sizeName}`, exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByLabel("Reason").selectOption({ label: reason });
  return dialog;
}

async function createData(browser) {
  const page = await (await browser.newContext(contexts[0][1])).newPage();
  await signIn(page);
  // A fish ID code so the Categories page shows FSH (skipped when it is already there).
  await go(page, BASE + "/admin/categories");
  if ((await page.getByRole("button", { name: "Add ID code for Fish" }).count()) > 0) {
    await page.getByRole("button", { name: "Add ID code for Fish" }).click();
    await page.getByRole("dialog").getByLabel("ID code").fill("FSH");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await page.getByText("Code saved.").waitFor();
    await page.getByRole("dialog").waitFor({ state: "detached" });
  }
  for (const p of PRODUCTS) {
    await go(page, BASE + "/admin/products/new");
    await page.getByLabel("Product name").fill(p.name);
    await chooseCategory(page, p.category);
    await page.getByLabel("Choose from library").setInputFiles(`public/photos/${p.photo}`);
    await page.getByText("Uploaded", { exact: true }).waitFor();
    for (const [i, s] of p.sizes.entries()) {
      if (i > 0) await addSizeBlock(page, i + 1);
      const g = size(page, i + 1);
      await g.getByLabel("Size name").fill(s.name);
      await g.getByLabel("Price (S$)", { exact: true }).fill(s.price);
      await g.getByLabel("Low-stock number").fill(s.low);
      await g.getByLabel("Opening stock").fill(s.stock);
    }
    await page.getByRole("button", { name: "Create product" }).click();
    await page.waitForURL(/\/admin\/products\/(?!new$)[^/]+$/);
    await page.getByRole("heading", { level: 1, name: p.name }).waitFor();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByTestId("product-status").filter({ hasText: "Published" }).waitFor();
  }
  // A few in-store sales for the history, and a delivery already received.
  await go(page, BASE + "/admin/products");
  const sales = [
    [GOBY, "Large", "1", "58", "Walk-in"],
    [GOBY, "Large", "1", "55", "Regular customer, small discount"],
    [CRABS, "Pack of 3", "2", "34", "Walk-in"],
  ];
  for (const [product, sizeName, qty, paid, note] of sales) {
    await go(page, BASE + "/admin/inventory");
    const dialog = await openAdjust(page, product, sizeName, "In-store sale");
    await dialog.getByLabel("Quantity").fill(qty);
    await dialog.getByLabel("Price paid (S$)").fill(paid);
    await dialog.getByLabel("Note").fill(note);
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByText(/On hand is now \d+\./).waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
  }
  await page.context().close();
}

async function fillDelivery(page, ref) {
  await go(page, BASE + "/admin/inventory/receive");
  const search = page.getByLabel("Search sizes");
  for (const [term, button, qty] of [
    ["Watchman", `Add ${GOBY}, Small`, "6"],
    ["Hermit", `Add ${CRABS}, Pack of 3`, "12"],
  ]) {
    await search.fill(term);
    await page.getByRole("button", { name: button, exact: true }).click();
    const lines = page.getByRole("list", { name: "Sizes in this delivery" }).getByRole("listitem");
    await lines
      .last()
      .getByLabel(/^Quantity/)
      .fill(qty);
  }
  await page.getByLabel("Reference").fill(ref);
}

(async () => {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  await createData(browser);

  for (const [ctxName, opts] of contexts) {
    const page = await (await browser.newContext(opts)).newPage();
    await signIn(page);

    // Products list: low stock, two rows ticked so the bulk bar shows.
    await go(page, BASE + "/admin/products?status=ALL&view=table&stock=low");
    const ticks = page.locator("tr[data-product-id] input[type=checkbox]");
    for (let i = 0; i < Math.min(2, await ticks.count()); i++) await ticks.nth(i).check();
    await page.getByRole("region", { name: "Bulk actions" }).waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, "products-list", ctxName, { full: false });
    await go(page, BASE + "/admin/products?status=ALL&view=table");
    await shot(page, "products-all", ctxName);

    // Product editor: sizes and photos.
    await go(page, BASE + "/admin/products?status=ALL&view=table");
    await page.getByRole("link", { name: GOBY, exact: true }).first().click();
    await page.getByRole("heading", { level: 1, name: GOBY }).waitFor();
    await page.waitForLoadState("networkidle");
    await shot(page, "product-editor", ctxName);
    if (ctxName !== "desktop") {
      // The viewport shot only shows the top of the page: also show the sizes and the stock panel.
      for (const [heading, file] of [
        ["Sizes and options", "product-editor-sizes"],
        ["Stock", "product-editor-stock"],
      ]) {
        await page.getByText(heading, { exact: true }).first().scrollIntoViewIfNeeded();
        await page.evaluate((h) => {
          const el = [...document.querySelectorAll("h2,h3")].find((e) => e.textContent.trim() === h);
          if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 120);
        }, heading);
        await shot(page, file, ctxName, { full: false });
      }
    }

    // Stock table, Low.
    await go(page, BASE + "/admin/inventory?state=low");
    await shot(page, "stock-low", ctxName);
    await go(page, BASE + "/admin/inventory");
    await shot(page, "stock-all", ctxName);

    // Adjust dialog, count.
    const dialog = await openAdjust(page, GOBY, "Small", "Count correction");
    await dialog.getByLabel("Counted number").fill("5");
    await shot(page, "adjust-count", ctxName, { full: false });
    await page.keyboard.press("Escape");

    // Receive stock (filled in, not yet received on the first pass).
    await fillDelivery(page, `DELIVERY-${ctxName}`);
    await shot(page, "receive", ctxName);

    // History: in-store sales.
    await go(page, BASE + "/admin/inventory/history?type=SALE_IN_STORE");
    await shot(page, "history-sales", ctxName);

    // Overview low-stock line, and Categories with FSH.
    await go(page, BASE + "/admin");
    await shot(page, "overview-low-stock", ctxName);
    await go(page, BASE + "/admin/categories");
    if (ctxName !== "desktop")
      await page
        .getByText("Fish", { exact: true })
        .first()
        .evaluate((e) => e.scrollIntoView({ block: "start" }))
        .then(() => page.evaluate(() => window.scrollBy(0, -140)));
    await shot(page, "categories-fsh", ctxName);
    await page.context().close();
  }

  // Recording on iPad: receive a delivery, then count a size.
  {
    const dir = path.join(OUT, ".video");
    const ctx = await browser.newContext({ ...devices["iPad Pro 11"], recordVideo: { dir, size: { width: 834, height: 1194 } } });
    const page = await ctx.newPage();
    await signIn(page);
    await go(page, BASE + "/admin/inventory/receive");
    await page.waitForTimeout(1000);
    const search = page.getByLabel("Search sizes");
    await search.pressSequentially("Watchman", { delay: 120 });
    await page.getByRole("button", { name: `Add ${GOBY}, Small`, exact: true }).click();
    await page.waitForTimeout(500);
    const line = page.getByRole("list", { name: "Sizes in this delivery" }).getByRole("listitem").first();
    await line.getByLabel(/^Quantity/).pressSequentially("6", { delay: 150 });
    await page.getByLabel("Reference").pressSequentially("INV-2041", { delay: 100 });
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Receive", exact: true }).click();
    await page.getByText(/^Received 1 size/).waitFor();
    await page.waitForTimeout(1500);
    await go(page, BASE + "/admin/inventory");
    await page.waitForTimeout(1000);
    const dialog = await openAdjust(page, GOBY, "Small", "Count correction");
    await page.waitForTimeout(600);
    await dialog.getByLabel("Counted number").pressSequentially("7", { delay: 200 });
    await page.waitForTimeout(600);
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByText(/On hand is now \d+\./).waitFor();
    await page.waitForTimeout(2000);
    await ctx.close();
    const video = readdirSync(dir).find((f) => f.endsWith(".webm"));
    renameSync(path.join(dir, video), path.join(OUT, "receive-and-count-ipad.webm"));
    rmSync(dir, { recursive: true, force: true });
    console.log(path.join(OUT, "receive-and-count-ipad.webm"));
  }
  await browser.close();
})();
