/**
 * The Phase 4 look check (spec decision 18). Screenshots of the approved shop pages, taken before the
 * storefront switched to the database (MODE=baseline), then again after it (MODE=compare), compared
 * pixel by pixel with sharp.
 *
 *   MODE=baseline BASE_URL=http://localhost:3000 node tests/e2e/visual-baseline.cjs
 *   MODE=compare  BASE_URL=http://localhost:3000 node tests/e2e/visual-baseline.cjs
 *
 * The first 18 shots were taken from the app as it was before the switch (the sample-data storefront). The
 * new-arrivals shots were added with Phase 4 Task 5 and come from the approved Phase 1 design itself
 * (tag Phase1-Approved, commit 6220c0c): a temporary worktree of that commit, built and served on another
 * port (BASE_URL=http://localhost:3001 PAGES=new-arrivals MODE=baseline). The two share the sample data, so
 * the page is the same one the other shots were taken from.
 *
 * Needs a production build (`npm run build && npm start`) on a freshly prepared TEST database
 * (`DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup`).
 *
 * - Baseline: writes docs/design/phase4-baseline/<page>-<desktop|phone>.png (OUT changes the folder).
 * - Compare: writes each new screenshot and a diff image to test-results/visual-compare/ (COMPARE_OUT
 *   changes it), and prints a few lines per page. Exits 1 if any page differs.
 *
 * Two rules, because the shop's photos come through a new encoder after the switch (the /media sizes
 * instead of next/image), so their pixels shift slightly even when nothing changed:
 * - Everything outside the photos is strict: a pixel has changed when any channel moved by more than
 *   STRICT_TOLERANCE (8 of 255), and a page differs when more than STRICT_MAX_PIXELS (20) changed. A
 *   price, a missing "New" dot, a dropped "Only 2 left" line or a slight colour drift all count.
 * - Inside each photo (the box of every shop photo, `img.img-fade`, measured on the new page), a photo
 *   has changed when its average colour moved by more than PHOTO_MAX_MEAN (2 levels) on any channel,
 *   or when more than PHOTO_MAX_SHARE (4%) of its pixels moved by more than PHOTO_TOLERANCE (48). A
 *   missing, swapped, recoloured, dimmed or re-cropped photo counts. Measured on the shop's own photos
 *   (next/image against the /media sizes, same browser): the new encoder moves the average by under
 *   0.5 levels and moves at most 1.3% of pixels by more than 48. Re-measured on the /media slots (Phase 4 Task 5),
 *   photos that did not change moved the average by at most 0.83 levels and 3.6% of pixels, so the share limit is 4%;
 *   a swapped or placeholder photo moves the average by 3 to 170 levels and 55 to 97% of pixels.
 *   Text drawn over a photo (e.g. "Actual specimen") stays under the strict rule.
 * A page whose size changed is compared over the shared area; the rest counts as changed.
 *
 * Each line gives the number of changed pixels outside photos and the box they fall in, how many of
 * them moved strongly (> 64: new or missing ink, such as a changed digit) and where, and each photo
 * with its numbers. Chromium can redraw every text edge of a page a little differently when the page's
 * content changes (faint changes all over, box = whole page); the strong box then still points at the
 * real change. In the diff image, strict changes are magenta, photo boxes are
 * outlined (cyan unchanged, magenta changed), and the rest of the page is dimmed.
 *
 * Desktop is 1440 × 900 and phone is the iPhone 13, both with motion reduced and at 1× pixel density,
 * which keeps the files small: layout, colour and type are what is compared. Pages are captured whole,
 * up to 9000 px tall; the bag is its first screen with the drawer open. The fixed "Prototype" marker is
 * removed (its wording changes in Phase 4 by design). PAGES=coral-page,search and DEVICES=phone limit a
 * run. Runs locally only: fonts render differently on other machines.
 *
 * Steady captures. Chromium sometimes draws a whole page's text edges slightly differently from one
 * load to the next (a few thousand pixels, each moved by roughly 9 to 32 levels), which would otherwise
 * show as a change. So:
 * - each device uses one browser that has already visited every page, so fonts and photos come from its
 *   cache, and every font face is loaded before the shot (late fonts made this far more frequent);
 * - a baseline is taken only when two loads in a row give the same picture;
 * - in a compare, a page that differs is loaded again, up to ATTEMPTS (4) times, and the closest load
 *   is kept. A one-off drawing difference doesn't come back; a real change shows on every load.
 */
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const { chromium, devices } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const MODE = process.env.MODE || "baseline";
const DIR = process.env.OUT || "docs/design/phase4-baseline";
const COMPARE_DIR = process.env.COMPARE_OUT || "test-results/visual-compare";
const num = (name, fallback) => Number(process.env[name] || fallback);
const STRICT_TOLERANCE = num("STRICT_TOLERANCE", 8);
const STRICT_MAX_PIXELS = num("STRICT_MAX_PIXELS", 20);
const PHOTO_TOLERANCE = num("PHOTO_TOLERANCE", 48);
const PHOTO_MAX_SHARE = num("PHOTO_MAX_SHARE", 0.04);
const PHOTO_MAX_MEAN = num("PHOTO_MAX_MEAN", 2);
const MAX_HEIGHT = 9000;
const ATTEMPTS = num("ATTEMPTS", 4);
// Reported only (not a rule): changed pixels that moved this much are new or missing ink, not redrawn edges.
const STRONG = 64;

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
  ["new-arrivals", "/new-arrivals"],
  ["bag", CORAL, { bag: true }],
];

// PAGES=coral-page,search (and DEVICES=phone) limit a run to some pages, e.g. while fixing one.
const only = (list, env) => (process.env[env] ? list.filter(([name]) => process.env[env].split(",").includes(name)) : list);

const contexts = [
  ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }],
  ["phone", { ...devices["iPhone 13"], deviceScaleFactor: 1 }],
];

/** Waits until the page is still: fonts loaded, every photo in, nothing left to fade. */
async function settle(page) {
  // Every font face the page declares, even ones it hasn't used yet (e.g. the mono face of coral IDs).
  await page.evaluate(() => Promise.all([...document.fonts].map((f) => f.load().catch(() => null))).then(() => document.fonts.ready));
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

/**
 * Where the shop photos are (the visible part of each `img.img-fade`, cut by any ancestor that clips),
 * and where visible text sits over a photo. Page coordinates at scroll 0, as in the screenshot.
 */
function measurePhotos(page) {
  return page.evaluate(() => {
    const box = (r) => ({ x0: r.left, y0: r.top, x1: r.right, y1: r.bottom });
    const cut = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
    const area = (b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
    const photos = [];
    for (const img of document.querySelectorAll("img.img-fade")) {
      if (!img.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      let b = box(img.getBoundingClientRect());
      for (let el = img.parentElement; el && el !== document.documentElement; el = el.parentElement) {
        const s = getComputedStyle(el);
        if (s.overflowX !== "visible" || s.overflowY !== "visible" || s.clipPath !== "none") b = cut(b, box(el.getBoundingClientRect()));
      }
      if (area(b) > 0) photos.push(b);
    }
    const text = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !n.parentElement?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        const t = box(r);
        if (photos.some((p) => area(cut(p, t)) > 0)) text.push(t);
      }
    }
    return { photos, text };
  });
}

/** One page's screenshot (the whole page; for the bag, the first screen) and its photo boxes. */
async function capture(page, url, extra) {
  await page.goto(BASE + url, { waitUntil: "networkidle" });
  if (extra?.bag) {
    await page.getByRole("button", { name: "Add to bag" }).filter({ visible: true }).first().click();
    await page.getByRole("dialog", { name: "Your bag" }).waitFor();
    // Let the slide-in finish and the drawer settle.
    await page.waitForTimeout(1500);
  }
  await settle(page);
  const regions = await measurePhotos(page);
  if (extra?.bag) return { png: await page.screenshot({ type: "png", animations: "disabled" }), regions };
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const width = page.viewportSize().width;
  const png = await page.screenshot({
    type: "png",
    animations: "disabled",
    fullPage: height <= MAX_HEIGHT,
    clip: height > MAX_HEIGHT ? { x: 0, y: 0, width, height: MAX_HEIGHT } : undefined,
  });
  return { png, regions };
}

/** A new tab with an empty bag, then the page's screenshot and photo boxes. */
async function load(context, url, extra) {
  const page = await context.newPage();
  try {
    await page.goto(BASE + "/404-visual-check", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => localStorage.clear());
    return await capture(page, url, extra);
  } finally {
    await page.close();
  }
}

const smallPng = (buf) => sharp(buf).png({ compressionLevel: 9, effort: 10 }).toBuffer();

/** Whole pixels covered by a box, inside a W × H image, grown by `pad` on each side. */
function pixelBox(b, W, H, pad = 0) {
  return {
    x0: Math.max(0, Math.floor(b.x0) - pad),
    y0: Math.max(0, Math.floor(b.y0) - pad),
    x1: Math.min(W, Math.ceil(b.x1) + pad),
    y1: Math.min(H, Math.ceil(b.y1) + pad),
  };
}
const fmtBox = (b) => `x ${b.x0}–${b.x1}, y ${b.y0}–${b.y1}`;

/** Compares two screenshots under the two rules (see the top of this file). */
async function compare(beforePng, afterPng, regions) {
  const [a, b] = await Promise.all([beforePng, afterPng].map((p) => sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  const W = Math.max(a.info.width, b.info.width);
  const H = Math.max(a.info.height, b.info.height);
  const at = (img, x, y) => (x < img.info.width && y < img.info.height ? (y * img.info.width + x) * 4 : -1);
  const delta = (x, y) => {
    const ia = at(a, x, y);
    const ib = at(b, x, y);
    if (ia < 0 || ib < 0) return 255;
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a.data[ia + c] - b.data[ib + c]));
    return d;
  };

  // 1 = photo (loose rule); text over a photo goes back to the strict rule.
  const photoMask = new Uint8Array(W * H);
  // Photos below the end of the shot (or off its side) are left out.
  const photos = regions.photos.map((r) => pixelBox(r, W, H, 1)).filter((p) => p.x1 > p.x0 && p.y1 > p.y0);
  for (const p of photos) for (let y = p.y0; y < p.y1; y++) photoMask.fill(1, y * W + p.x0, y * W + p.x1);
  for (const t of regions.text) {
    const p = pixelBox(t, W, H, 2);
    for (let y = p.y0; y < p.y1; y++) photoMask.fill(0, y * W + p.x0, y * W + p.x1);
  }

  const out = Buffer.alloc(W * H * 4);
  let changed = 0;
  const where = { x0: W, y0: H, x1: 0, y1: 0 };
  // Strong changes (new or missing ink: text, a dot, a line) kept apart from faint ones (edges redrawn).
  let strong = 0;
  const strongWhere = { x0: W, y0: H, x1: 0, y1: 0 };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const d = delta(x, y);
      const strict = !photoMask[y * W + x];
      if (strict && d > STRICT_TOLERANCE) {
        changed++;
        where.x0 = Math.min(where.x0, x);
        where.y0 = Math.min(where.y0, y);
        where.x1 = Math.max(where.x1, x + 1);
        where.y1 = Math.max(where.y1, y + 1);
        if (d > STRONG) {
          strong++;
          strongWhere.x0 = Math.min(strongWhere.x0, x);
          strongWhere.y0 = Math.min(strongWhere.y0, y);
          strongWhere.x1 = Math.max(strongWhere.x1, x + 1);
          strongWhere.y1 = Math.max(strongWhere.y1, y + 1);
        }
        out[o] = 255;
        out[o + 2] = 255;
      } else {
        const ib = at(b, x, y);
        const grey = ib < 0 ? 0 : Math.round((b.data[ib] + b.data[ib + 1] + b.data[ib + 2]) / 9);
        out[o] = out[o + 1] = out[o + 2] = grey;
      }
      out[o + 3] = 255;
    }
  }

  // The loose rule, photo by photo (the text over it left out).
  const photoResults = photos.map((p) => {
    const sumA = [0, 0, 0];
    const sumB = [0, 0, 0];
    let n = 0;
    let moved = 0;
    for (let y = p.y0; y < p.y1; y++) {
      for (let x = p.x0; x < p.x1; x++) {
        if (!photoMask[y * W + x]) continue;
        const ia = at(a, x, y);
        const ib = at(b, x, y);
        n++;
        if (ia < 0 || ib < 0) {
          moved++;
          continue;
        }
        for (let c = 0; c < 3; c++) {
          sumA[c] += a.data[ia + c];
          sumB[c] += b.data[ib + c];
        }
        if (delta(x, y) > PHOTO_TOLERANCE) moved++;
      }
    }
    const mean = n ? Math.max(...sumA.map((s, c) => Math.abs(s - sumB[c]) / n)) : 0;
    const share = n ? moved / n : 0;
    return { box: p, mean, share, changed: mean > PHOTO_MAX_MEAN || share > PHOTO_MAX_SHARE };
  });

  // Outline each photo: cyan if unchanged, magenta if changed.
  for (const r of photoResults) {
    const [R, G, B] = r.changed ? [255, 0, 255] : [0, 200, 255];
    const paint = (x, y) => {
      const o = (y * W + x) * 4;
      out[o] = R;
      out[o + 1] = G;
      out[o + 2] = B;
    };
    for (let x = r.box.x0; x < r.box.x1; x++) {
      paint(x, r.box.y0);
      paint(x, r.box.y1 - 1);
    }
    for (let y = r.box.y0; y < r.box.y1; y++) {
      paint(r.box.x0, y);
      paint(r.box.x1 - 1, y);
    }
  }

  const image = await sharp(out, { raw: { width: W, height: H, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return {
    image,
    strict: { changed, where: changed ? where : null, strong, strongWhere: strong ? strongWhere : null },
    photos: photoResults,
    sizes: [`${a.info.width}×${a.info.height}`, `${b.info.width}×${b.info.height}`],
  };
}

(async () => {
  fs.mkdirSync(MODE === "baseline" ? DIR : COMPARE_DIR, { recursive: true });
  const browser = await chromium.launch();
  const report = [];
  try {
    for (const [device, opts] of only(contexts, "DEVICES")) {
      // One browser per device, warmed up once, so fonts and photos come from its cache: a font that
      // arrives late, after the page has measured itself, leaves text drawn slightly differently.
      const context = await browser.newContext({ ...opts, reducedMotion: "reduce" });
      const warm = await context.newPage();
      for (const [, url] of pages) await warm.goto(BASE + url, { waitUntil: "networkidle" });
      await warm.close();
      for (const [name, url, extra] of only(pages, "PAGES")) {
        const file = `${name}-${device}.png`;
        if (MODE === "baseline") {
          // Until two loads in a row give the same picture, so a rare drawing never becomes the baseline.
          let shot = await smallPng((await load(context, url, extra)).png);
          for (let n = 2; n <= ATTEMPTS; n++) {
            const next = await smallPng((await load(context, url, extra)).png);
            if ((await compare(shot, next, { photos: [], text: [] })).strict.changed === 0) break;
            if (n === ATTEMPTS) throw new Error(`${file}: no two loads in a row gave the same picture`);
            shot = next;
          }
          fs.writeFileSync(path.join(DIR, file), shot);
          console.log(`${path.join(DIR, file)} (${Math.round(shot.length / 1024)} KB)`);
          continue;
        }
        const before = path.join(DIR, file);
        if (!fs.existsSync(before)) {
          report.push({ verdict: "MISSING", file, lines: ["no baseline"] });
          continue;
        }
        // A page that differs is loaded again, up to ATTEMPTS times in all, and the closest load is kept:
        // Chromium now and then draws a whole page's text edges slightly differently (a few thousand pixels,
        // small changes), which a new load doesn't repeat; a real change shows on every load.
        let best = null;
        for (let n = 1; n <= ATTEMPTS; n++) {
          const { png, regions } = await load(context, url, extra);
          const shot = await smallPng(png);
          const d = await compare(fs.readFileSync(before), shot, regions);
          const changedPhotos = d.photos.filter((p) => p.changed);
          const differs = d.strict.changed > STRICT_MAX_PIXELS || changedPhotos.length > 0;
          const score = d.strict.changed + changedPhotos.length * 1e6;
          if (!best || score < best.score) best = { shot, d, changedPhotos, differs, loads: n, score };
          if (!differs) break;
        }
        const { shot, d, changedPhotos, differs, loads } = best;
        fs.writeFileSync(path.join(COMPARE_DIR, file), shot);
        fs.writeFileSync(path.join(COMPARE_DIR, file.replace(/\.png$/, ".diff.png")), d.image);
        const lines = [
          (d.sizes[0] === d.sizes[1] ? `size ${d.sizes[0]}` : `size changed ${d.sizes[0]} → ${d.sizes[1]}`) + (loads > 1 ? `, closest of ${loads} loads` : ""),
          `outside photos: ${d.strict.changed} px changed${d.strict.where ? ` in ${fmtBox(d.strict.where)}` : ""}` +
            (d.strict.changed ? `; ${d.strict.strong} of them moved > ${STRONG}${d.strict.strongWhere ? `, in ${fmtBox(d.strict.strongWhere)}` : ""}` : ""),
          `photos: ${d.photos.length}, ${changedPhotos.length} changed`,
          ...d.photos.map(
            (p) =>
              `${p.changed ? "  changed" : "  same   "} photo ${fmtBox(p.box)}: average moved ${p.mean.toFixed(2)}, ${(p.share * 100).toFixed(2)}% of pixels moved > ${PHOTO_TOLERANCE}`,
          ),
        ];
        report.push({ verdict: differs ? "DIFFERS" : "SAME", file, lines });
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  if (MODE === "compare") {
    const details = process.env.VERBOSE ? Infinity : 3;
    for (const r of report) {
      console.log(`${r.verdict.padEnd(8)} ${r.file}`);
      // Every photo is listed for a page that differs (or with VERBOSE=1); otherwise the summary lines only.
      for (const l of r.verdict === "DIFFERS" ? r.lines : r.lines.slice(0, details)) console.log(`         ${l}`);
    }
    const bad = report.filter((r) => r.verdict !== "SAME").length;
    console.log(
      `\nRules: outside photos > ${STRICT_TOLERANCE} on a channel, page differs above ${STRICT_MAX_PIXELS} px; photos: average > ${PHOTO_MAX_MEAN} or > ${PHOTO_MAX_SHARE * 100}% of pixels > ${PHOTO_TOLERANCE}.`,
    );
    console.log(bad ? `${bad} of ${report.length} pages differ. Diff images: ${COMPARE_DIR}` : `All ${report.length} pages match the baseline.`);
    process.exitCode = bad ? 1 : 0;
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
