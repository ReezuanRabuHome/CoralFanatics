/**
 * Full-page reference screenshots of the key storefront pages, desktop and phone.
 *
 *   BASE_URL=http://localhost:3000 OUT=docs/design/rev4 node tests/e2e/screenshots.cjs
 *
 * Writes <page>-<desktop|phone>.jpg (JPEG quality 80). Pages longer than
 * 12,000 px are captured at their top 12,000 px to keep files small.
 */
const { chromium, devices } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.OUT || "screenshots";
const MAX_HEIGHT = 12000;

const pages = [
  ["home", "/"],
  ["coral-listing", "/corals/sps"],
  ["specimen", "/corals/sps/lime-acropora/cf-sps-0146"],
  ["checkout", "/checkout", { addToBag: "/marine-life/fish/yellow-watchman-goby" }],
];

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }],
  ["phone", { ...devices["iPhone 13"] }],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  for (const [ctxName, opts] of contexts) {
    const page = await (await browser.newContext(opts)).newPage();
    for (const [name, url, extra] of pages) {
      if (extra?.addToBag) {
        await page.goto(BASE + extra.addToBag, { waitUntil: "load" });
        await page.getByRole("button", { name: "Add to bag" }).first().click();
        await page.waitForTimeout(400);
      }
      await page.goto(BASE + url, { waitUntil: "load" });
      // Scroll through once so scroll-revealed content is in its final state.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 60));
        }
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(2600);
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      const file = path.join(OUT, `${name}-${ctxName}.jpg`);
      const vw = page.viewportSize().width;
      await page.screenshot({
        path: file,
        type: "jpeg",
        quality: 80,
        fullPage: height <= MAX_HEIGHT,
        clip: height > MAX_HEIGHT ? { x: 0, y: 0, width: vw, height: MAX_HEIGHT } : undefined,
      });
      console.log(`${file} (${height}px)`);
    }
    await page.context().close();
  }
  await browser.close();
})();
