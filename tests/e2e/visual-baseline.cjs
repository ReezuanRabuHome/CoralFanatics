/**
 * The Phase 4 look check (spec decision 18). Screenshots of the approved shop pages, taken before the
 * storefront switched to the database (MODE=baseline), then again after it (MODE=compare). The compare
 * is pixel by pixel with sharp.
 *
 *   MODE=baseline BASE_URL=http://localhost:3000 node tests/e2e/visual-baseline.cjs
 *   MODE=compare  BASE_URL=http://localhost:3000 node tests/e2e/visual-baseline.cjs
 *
 * Needs a production build (`npm run build && npm start`) on a freshly prepared TEST database
 * (`DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup`).
 *
 * - Baseline: writes docs/design/phase4-baseline/<page>-<desktop|phone>.png.
 * - Compare: writes the new screenshot and a diff image to docs/design/phase4-baseline/compare/, and
 *   prints one line per page. A page "differs" when more than 0.1% of its pixels changed by more than
 *   TOLERANCE (default 24 of 255 on any channel). Exits 1 if any page differs. A page whose height
 *   changed is compared over the shared area, and the rest counts as changed.
 *
 * Desktop is 1440 × 900 and phone is the iPhone 13, both with motion reduced and at 1× pixel density,
 * which keeps the files small: layout, colour and type are what is compared. Pages are captured whole,
 * up to 9000 px tall. The fixed "Prototype" marker is hidden (its wording changes in Phase 4 by design).
 * Runs locally only: fonts render differently on other machines.
 */
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const { chromium, devices } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const MODE = process.env.MODE || "baseline";
const DIR = process.env.OUT || "docs/design/phase4-baseline";
const COMPARE_DIR = path.join(DIR, "compare");
const TOLERANCE = Number(process.env.TOLERANCE || 24);
const MAX_SHARE = 0.001;
const MAX_HEIGHT = 9000;

if (!["baseline", "compare"].includes(MODE)) {
  console.error(`MODE must be "baseline" or "compare" (got "${MODE}").`);
  process.exit(2);
}

const CORAL = "/corals/sps/lime-acropora/cf-sps-0146";
const pages = [
  ["home", "/"],
  ["coral-listing", "/corals/sps"],
  ["coral-page", CORAL],
  ["fish-listing", "/marine-life/fish"],
  ["fish-page", "/marine-life/fish/regal-blue-tang"],
  ["equipment-listing", "/equipment"],
  ["skimmer-page", "/equipment/nyos-quantum-protein-skimmer"],
  ["search", "/search?q=acro"],
  ["bag", CORAL, { bag: true }],
];

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }],
  ["phone", { ...devices["iPhone 13"], deviceScaleFactor: 1 }],
];

/** Waits until the page is still: fonts loaded, every photo in, nothing left to fade. */
async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  // Load every photo, including those off to the side in a scrolling row, then scroll through once so
  // scroll-revealed content reaches its final state.
  await page.evaluate(async () => {
    for (const img of document.querySelectorAll("img[loading=lazy]")) img.loading = "eager";
    for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 50));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 15_000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".img-fade")].every((i) => i.getAttribute("data-loaded") === "true"), null, {
    timeout: 15_000,
  });
  await page.evaluate(() => document.querySelector("[data-prototype-marker]")?.remove());
  await page.waitForTimeout(400);
}

async function capture(page, url, extra) {
  await page.goto(BASE + url, { waitUntil: "networkidle" });
  if (extra?.bag) {
    await page.getByRole("button", { name: "Add to bag" }).filter({ visible: true }).first().click();
    await page.getByRole("dialog", { name: "Your bag" }).waitFor();
  }
  await settle(page);
  if (extra?.bag) return page.screenshot({ type: "png", animations: "disabled" });
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const width = page.viewportSize().width;
  return page.screenshot({
    type: "png",
    animations: "disabled",
    fullPage: height <= MAX_HEIGHT,
    clip: height > MAX_HEIGHT ? { x: 0, y: 0, width, height: MAX_HEIGHT } : undefined,
  });
}

const smallPng = (buf) => sharp(buf).png({ compressionLevel: 9, effort: 10 }).toBuffer();

/** Share of pixels that changed, and a diff image: changes in magenta over a dimmed copy of the new page. */
async function diff(beforePng, afterPng) {
  const [a, b] = await Promise.all([beforePng, afterPng].map((p) => sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  const W = Math.max(a.info.width, b.info.width);
  const H = Math.max(a.info.height, b.info.height);
  const out = Buffer.alloc(W * H * 4);
  let changed = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const inA = x < a.info.width && y < a.info.height;
      const inB = x < b.info.width && y < b.info.height;
      let differs = !(inA && inB);
      if (!differs) {
        const ia = (y * a.info.width + x) * 4;
        const ib = (y * b.info.width + x) * 4;
        for (let c = 0; c < 3; c++) if (Math.abs(a.data[ia + c] - b.data[ib + c]) > TOLERANCE) differs = true;
      }
      if (differs) {
        changed++;
        out[o] = 255;
        out[o + 1] = 0;
        out[o + 2] = 255;
      } else {
        const ib = (y * b.info.width + x) * 4;
        const grey = Math.round((b.data[ib] + b.data[ib + 1] + b.data[ib + 2]) / 3 / 3);
        out[o] = out[o + 1] = out[o + 2] = grey;
      }
      out[o + 3] = 255;
    }
  }
  const image = await sharp(out, { raw: { width: W, height: H, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return { share: changed / (W * H), image, sizes: [`${a.info.width}×${a.info.height}`, `${b.info.width}×${b.info.height}`] };
}

(async () => {
  fs.mkdirSync(MODE === "baseline" ? DIR : COMPARE_DIR, { recursive: true });
  const browser = await chromium.launch();
  const report = [];
  try {
    for (const [device, opts] of contexts) {
      for (const [name, url, extra] of pages) {
        // A fresh context per page: an empty bag and no scroll or focus state carried over.
        const context = await browser.newContext({ ...opts, reducedMotion: "reduce" });
        const page = await context.newPage();
        const shot = await smallPng(await capture(page, url, extra));
        await context.close();
        const file = `${name}-${device}.png`;
        if (MODE === "baseline") {
          fs.writeFileSync(path.join(DIR, file), shot);
          console.log(`${path.join(DIR, file)} (${Math.round(shot.length / 1024)} KB)`);
          continue;
        }
        const before = path.join(DIR, file);
        if (!fs.existsSync(before)) {
          report.push(["MISSING", file, "no baseline"]);
          continue;
        }
        fs.writeFileSync(path.join(COMPARE_DIR, file), shot);
        const d = await diff(fs.readFileSync(before), shot);
        fs.writeFileSync(path.join(COMPARE_DIR, file.replace(/\.png$/, ".diff.png")), d.image);
        const size = d.sizes[0] === d.sizes[1] ? d.sizes[0] : `${d.sizes[0]} → ${d.sizes[1]}`;
        report.push([d.share > MAX_SHARE ? "DIFFERS" : "SAME", file, `${(d.share * 100).toFixed(2)}% of pixels changed, ${size}`]);
      }
    }
  } finally {
    await browser.close();
  }
  if (MODE === "compare") {
    for (const [verdict, file, note] of report) console.log(`${verdict.padEnd(8)} ${file}  ${note}`);
    const bad = report.filter(([v]) => v !== "SAME").length;
    console.log(bad ? `\n${bad} of ${report.length} pages differ. Diff images: ${COMPARE_DIR}` : `\nAll ${report.length} pages match the baseline.`);
    process.exitCode = bad ? 1 : 0;
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
