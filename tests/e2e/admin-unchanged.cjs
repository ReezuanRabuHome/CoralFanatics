/**
 * Compares admin screenshots between a reference build and the current build.
 *   REF_URL=http://localhost:3001 BASE_URL=http://localhost:3000 node tests/e2e/admin-unchanged.cjs
 * Exits 1 if any admin page differs by more than 0.1% of pixels.
 * The shared "Prototype · sample data" marker is hidden in both builds: it was
 * restyled on purpose in rev 4 and is not part of the admin itself.
 */
const { chromium } = require("playwright");
const REF = process.env.REF_URL || "http://localhost:3001";
const CUR = process.env.BASE_URL || "http://localhost:3000";
const pages = ["/admin", "/admin/livestock", "/admin/orders", "/admin/orders/CF-10042", "/admin/products"];
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" })).newPage();
  let failed = 0;
  for (const p of pages) {
    const shots = [];
    for (const base of [REF, CUR]) {
      await page.goto(base + p, { waitUntil: "load" });
      await page.addStyleTag({ content: "[data-prototype-marker], body > div.pointer-events-none.fixed { visibility: hidden !important; }" });
      await page.waitForTimeout(800);
      shots.push(await page.screenshot({ fullPage: true }));
    }
    const diff = await page.evaluate(
      async ([a, b]) => {
        const load = (b64) =>
          new Promise((r) => {
            const i = new Image();
            i.onload = () => r(i);
            i.src = "data:image/png;base64," + b64;
          });
        const [ia, ib] = await Promise.all([load(a), load(b)]);
        const c = document.createElement("canvas");
        c.width = ia.width;
        c.height = ia.height;
        const x = c.getContext("2d");
        x.drawImage(ia, 0, 0);
        const da = x.getImageData(0, 0, c.width, c.height).data;
        x.clearRect(0, 0, c.width, c.height);
        x.drawImage(ib, 0, 0);
        const db = x.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 30) n++;
        return n / (da.length / 4);
      },
      shots.map((s) => s.toString("base64")),
    );
    const ok = diff <= 0.001;
    if (!ok) failed++;
    console.log(`${ok ? "✓" : "✗"} ${p}: ${(diff * 100).toFixed(3)}% pixels differ`);
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
