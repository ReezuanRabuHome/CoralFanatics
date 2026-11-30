# Actinic Restyle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the Phase 1 storefront to the approved Actinic direction (design rev 4) with all eight motion studies, without touching the admin.

**Architecture:** Semantic colour tokens in `globals.css` are swapped by two scope classes (`.surface-actinic` dark, `.surface-reading` light). Storefront components move from literal colour names to the semantic ones. Each motion is a small client component or a CSS class that writes only transform, opacity or clip-path. Pure timing and maths live in `src/lib/` and are unit-tested with `node --test`. Behaviour is checked by the shopper journeys script.

**Tech Stack:** Next.js 16 App Router, React 19, Tailwind 4, TypeScript, `@fontsource-variable/archivo` (`wdth.css`), `@fontsource/ibm-plex-mono`, Playwright (pre-installed) for journeys, Node 22 `node --test --experimental-strip-types` for unit tests.

**Spec:** `docs/superpowers/specs/2026-11-30-actinic-restyle-design.md`. Read it before any task: the token table, the page-by-page section and the motion table are the source of truth. Reference behaviour for every motion is in the approved studies page; its source is at `/tmp/claude-0/-home-user-CoralFanatics/36906aa6-e9dc-5438-b942-d353bedb333b/scratchpad/motion/index.html` (if gone, read it with the Artifact tool from https://claude.ai/artifact/Ru9HZGpfwxcpj2JYh25D9n). Port behaviour from it; don't copy its demo copy.

## Global Constraints

- Admin (`src/app/admin/**`) must look exactly as before. Literal tokens (`white`, `mist`, `ink`, `ocean-*`, `reef*`, `pearl-*`, `ink-*`, `gold-*`) and legacy aliases stay in `@theme`.
- Motion animates only `transform`, `opacity` and `clip-path` (plus text content for ID decode and countdown). No filters, blend modes or overlays on product photos.
- Every motion has the reduced-motion behaviour in the spec's motion table, driven by `prefers-reduced-motion: reduce` (CSS media query or `useReducedMotion()`).
- Loops (rail, marine snow, torch sweep) pause while off screen.
- Gold appears only in the logo. Lime only as a small accent.
- Text contrast is WCAG AA: at least 4.5:1 for `fg`, `fg-2`, `link` and `accent-fg` on `accent`; at least 3:1 for `fg-3`.
- No new paid services. Fonts are self-hosted from npm packages.
- Real photos stay untouched: `Photo.tsx` keeps object-cover/contain only.
- Placeholders stay identifiable: the "Prototype · sample data" marker and "to be confirmed" copy remain.
- Copy: plain and concrete, no two-word headline plus full stop, no AI-sounding triplets.
- All work on branch `claude/magical-mayer-s0l9n4`. Commit after each task, then push.

## Review Focus

1. **Keyboard and screen-reader users on the rail:** duplicated rail items must be `aria-hidden` and `tabindex=-1`, and focus inside the rail pauses it. Test in Task 6.
2. **JavaScript disabled or slow:** the hero, rail and depth stops must be readable with no JS (rest state is the finished frame). Test in Task 6, by checking hero text visibility with JavaScript off.
3. **Double submit on checkout:** pressing Pay twice must not open two panels or two holds. Test in Task 8.
4. **Leaving the checkout while held:** navigating away unmounts the panel and stops its timer, with no console errors. This is covered by the global "No JavaScript errors" check after Task 8's flows.
5. **Light pages reached from dark pages:** header and mobile menu must switch to light on reading pages without a flash of dark text on dark. Test in Task 3, with a header colour check on `/checkout`.

---

### Task 1: Baseline, verification scripts and rev 3 reference screenshots

**Files:**
- Create: `scripts/serve-static.mjs`, `tests/e2e/screenshots.cjs`, `docs/design/rev3-reference/*.jpg`
- Modify: `CLAUDE.md` (Commands block only)

**Interfaces:**
- Produces: `node scripts/serve-static.mjs [dir=out] [port=4000]`: serves a static export with trailing-slash `index.html` resolution and `404.html` with status 404 (mirrors Cloudflare `not_found_handling: "404-page"`). No dependencies.
- Produces: `BASE_URL=… OUT=dir node tests/e2e/screenshots.cjs`: full-page JPEG (quality 80) of `/`, `/corals/sps`, `/corals/sps/lime-acropora/cf-sps-0146`, `/checkout` (with one item added to the bag first), at desktop 1440×900 and `devices["iPhone 13"]`, named `<page>-<desktop|phone>.jpg`.

- [ ] **Step 1:** Run `npm run typecheck && npm run build`. Expected: both succeed.
- [ ] **Step 2:** Start `npm start` in the background, then run `BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs`. Expected: `18/18 checks passed`. Record any failure before changing anything.
- [ ] **Step 3:** Write `scripts/serve-static.mjs`, run `npm run build:preview`, serve `out/` on port 4000 and run the journeys against `http://localhost:4000`. Expected: `18/18`.
- [ ] **Step 4:** Write `tests/e2e/screenshots.cjs`. Run it against port 3000 with `OUT=docs/design/rev3-reference`. Expected: 8 JPEGs, total under 6 MB. (Downscale any page longer than 12,000 px.)
- [ ] **Step 5:** Add the static-serve and screenshot commands to the `CLAUDE.md` Commands block.
- [ ] **Step 6:** Commit with the message `Baseline: static server, screenshot script, rev 3 reference screenshots`.

### Task 2: Tokens, fonts, surfaces and contrast check

**Files:**
- Modify: `package.json` (add `@fontsource-variable/archivo@5.3.0`, `@fontsource/ibm-plex-mono@5.3.0`; remove the unused `@fontsource-variable/manrope` only if `grep -r manrope src` finds nothing), `src/app/globals.css`, `src/app/(store)/layout.tsx`, `src/app/layout.tsx`, `tsconfig.json` (add `"allowImportingTsExtensions": true`)
- Create: `scripts/check-contrast.mjs`

**Interfaces:**
- Produces Tailwind colour utilities, all from `@theme` variables: `surface`, `surface-2`, `surface-3`, `line`, `fg`, `fg-2`, `fg-3`, `accent`, `accent-fg`, `link`, `glow`, `glow-2`, `warn`. Values are as in the spec table. `accent-fg` is `#0B0820` on dark and `#FFFFFF` on light. `glow` is `#8F86FF` and `glow-2` is `#4B46D8`.
- Produces scope classes: `.surface-actinic` (dark values; the `@theme` defaults are the dark values) and `.surface-reading` (light values). Every scope wrapper also carries `data-surface="actinic|reading"`.
- Produces fonts: `font-display` → `"Archivo Variable"`, with `.font-wide { font-stretch: 122%; }` and `.font-wider { font-stretch: 125%; }`. `font-mono` → `"IBM Plex Mono"`.
- Produces restyled classes, same names: `.t-hero` and `.t-section` (Archivo, wider, weight 800, uppercase, tracking −0.005em), `.t-tile` and `.t-title` (Archivo wide 750, not uppercase), `.t-h3`, `.t-sub`, `.t-small` (Inter, body tracking −0.006em), `.t-id` (Plex Mono), `.btn*` (radius 6px), `.btn-primary` (`bg-accent text-accent-fg`), `.btn-quiet` (`bg-surface-3 text-fg`), `.card` (`bg-surface-2 border border-line rounded-[10px]`, no shadow), `.field` and `.label` (semantic tokens), `.link` (`text-link`), focus ring (`lime` `#B1E90C` on actinic, `#3A35C4` on reading). `.eyebrow` is new: Plex Mono 12px, uppercase, tracking 0.08em, `text-fg-2`.
- Store layout: the outer wrapper becomes `<div data-surface="actinic" className="surface-actinic min-h-dvh bg-surface text-fg">`. Root `viewport.themeColor` becomes `#0B0820`.

- [ ] **Step 1: Write the failing contrast check.** `scripts/check-contrast.mjs` reads `src/app/globals.css`, extracts `--color-<name>: #hex` from the `.surface-actinic` and `.surface-reading` blocks, and asserts these pairs in both scopes. It prints a ratio per pair and exits 1 on any failure.
  ```js
  const pairs = [["fg","surface",4.5],["fg","surface-2",4.5],["fg-2","surface",4.5],["fg-2","surface-2",4.5],
    ["link","surface",4.5],["link","surface-2",4.5],["accent-fg","accent",4.5],["fg-3","surface",3],["warn","surface",3]];
  ```
- [ ] **Step 2:** Run `node scripts/check-contrast.mjs`. Expected: FAIL (`no .surface-actinic block`).
- [ ] **Step 3:** Install the fonts, add tokens, scopes, font imports and restyled classes to `globals.css`, and wrap the store layout as above. Keep all motion CSS untouched for now.
- [ ] **Step 4:** Run `node scripts/check-contrast.mjs`. Expected: every pair passes. Adjust only the failing token, within the spirit of the spec table.
- [ ] **Step 5:** Run `npm run typecheck && npm run build`. Expected: success. Open `/admin` with `npm start` and compare it to the rev 3 look. Expected: unchanged.
- [ ] **Step 6:** Commit with the message `Rev 4 tokens: actinic and reading surfaces, Archivo and Plex Mono, contrast check`.

### Task 3: Shared chrome: header, mobile menu, footer, 404, prototype marker, logo bubbles

**Files:**
- Create: `src/components/motion/LogoBubbles.tsx`
- Modify: `src/components/store/Header.tsx`, `src/components/store/Footer.tsx`, `src/app/not-found.tsx`, `src/app/layout.tsx` (marker), `src/app/globals.css` (bubble keyframes), `tests/e2e/consumer-journeys.cjs`

**Interfaces:**
- Produces: `LogoBubbles({ size }: { size: number })`, a client component. It renders `<button type="button" data-logo-bubbles data-playing={"true"|"false"} aria-label="Coral Fanatics logo">` containing `Badge` (`href={null}`) and four bubble spans. Hover, focus and click set `data-playing="true"` for 2.4 s, restarting the CSS animation. Under reduced motion it never sets `"true"` and the bubbles stay hidden.
- Header: the bar is dark (`bg-surface/80 text-fg` inside actinic) or light, depending on the `data-surface` of the element under the bar (probe y=24, as now, but on `[data-surface]` instead of `[data-dark]`/`[data-dark-hero]`). The mobile menu uses `bg-surface text-fg` and inherits the same scope class as the current bar (`surface-actinic` or `surface-reading`). Nav and labels stay as they are.
- Footer: actinic, flat, small type, `LogoBubbles size={72}` at the start of the bottom row.
- 404: wrapped in `surface-actinic`, `LogoBubbles size={96}` replaces the static Badge, existing copy kept.
- Prototype marker: `bg-surface-3/90 text-fg border border-line` inside the root, readable on both surfaces. Give it `className="surface-actinic"` so it is always dark.

- [ ] **Step 1: Write the failing checks** in `consumer-journeys.cjs`. Insert them before "No JavaScript errors".
  ```js
  await check("Footer logo releases bubbles on hover", async () => {
    await d.goto(BASE + "/new-arrivals", { waitUntil: "load" });
    const logo = d.locator("footer [data-logo-bubbles]");
    await logo.scrollIntoViewIfNeeded(); await logo.hover();
    expect(await logo.getAttribute("data-playing") === "true", "bubbles did not play");
  });
  await check("Header turns light on reading pages", async () => {
    await d.goto(BASE + "/policies/delivery", { waitUntil: "load" });
    const bg = await d.locator("header").evaluate((el) => getComputedStyle(el).backgroundColor);
    const [r, g, b] = bg.match(/\d+/g).map(Number);
    expect(r + g + b > 600, `header not light on reading page: ${bg}`);
  });
  ```
- [ ] **Step 2:** Run the journeys. Expected: these two FAIL. Policies only becomes a reading page in Task 8, so for now temporarily wrap `/policies/[slug]` in `<div data-surface="reading" className="surface-reading bg-surface text-fg">`; Task 8 keeps this wrapper.
- [ ] **Step 3:** Implement `LogoBubbles`, the header, mobile menu, footer, 404 and marker as above.
- [ ] **Step 4:** Run typecheck, build and journeys. Expected: the new checks pass, and so do "Mobile menu opens…" and "Unknown pages show a friendly 404". Other homepage checks may fail until Task 6; note which.
- [ ] **Step 5:** Commit with the message `Rev 4 chrome: surface-aware header, actinic footer and 404, logo bubbles`.

### Task 4: Cards, listings, status pills and fluorescent hover with ID decode

**Files:**
- Create: `src/lib/decode.ts`, `src/components/motion/IdDecode.tsx`, `tests/unit/decode.test.ts`
- Modify: `src/components/store/cards.tsx`, `src/components/store/CoralListing.tsx`, `src/components/store/ProductGrid.tsx`, `src/components/store/Shelf.tsx`, `src/components/store/SubNav.tsx`, `src/components/StatusBadge.tsx`, `src/components/PhotoPlaceholder.tsx`, `src/app/globals.css`, `tests/e2e/consumer-journeys.cjs`

**Interfaces:**
- Produces: `scrambleFrame(code: string, progress: number, rand: () => number): string` in `src/lib/decode.ts`, with no imports. The first 3 characters and every `-` are always fixed. The remaining characters are revealed left to right as `progress` goes from 0 to 1. Unrevealed characters come from `"0123456789ABCDEFGHJKLMNPQRSTUVWXYZ"`, picked by `rand`. At `progress >= 1` it returns `code`.
- Produces: `IdDecode({ code }: { code: string })`, a client component. It renders `<span className="t-id" data-specimen-id data-code={code}>`, listens for `mouseenter` and `focus` on `ref.current.closest("a")`, and runs `scrambleFrame` over 520 ms with requestAnimationFrame, setting `data-decoding="true"` while running. It does nothing under reduced motion.
- Card CSS, a new `.fluoro` class added to `.card`: a `::before` glow (radial `glow` → transparent, blur 16px, `opacity 0` and `scale(.85)` → `1`/`1` on hover and focus-visible), the card `translateY(-4px)`, an outline layer (`::after`, 1px lime, opacity 0 → .55) and photo `scale(1.045)`. Under reduced motion there are no transforms and no transitions.
- `SpecimenCard` uses `IdDecode` for the code line. `ProductCard` for non-livestock (`tone="white"`) puts the photo on a white inner panel (`bg-white p-4`, object-contain), as the spec requires. The "New" label becomes a lime dot plus the text "New".
- `StatusBadge` `Pill` tones get actinic variants via semantic tokens (keep the shape coding). The admin keeps its current look because admin pages are not inside `.surface-actinic`; choose classes so the default (unscoped) rendering is unchanged.

- [ ] **Step 1: Write the failing unit test** `tests/unit/decode.test.ts` (import `../../src/lib/decode.ts`):
  ```ts
  test("progress 1 returns the code", () => assert.equal(scrambleFrame("CF-SPS-0146", 1, () => 0), "CF-SPS-0146"));
  test("prefix and dashes stay fixed", () => { const f = scrambleFrame("CF-SPS-0146", 0, () => 0.99);
    assert.equal(f.slice(0, 3), "CF-"); assert.equal(f[6], "-"); assert.equal(f.length, 11); });
  test("reveals left to right", () => { const f = scrambleFrame("CF-SPS-0146", 0.5, () => 0);
    assert.equal(f.slice(0, 7), "CF-SPS-"); assert.notEqual(f.slice(-2), "46"); });
  ```
- [ ] **Step 2:** Run `node --test --experimental-strip-types tests/unit/`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `scrambleFrame`. Run the unit tests. Expected: PASS.
- [ ] **Step 4: Write the failing journey check:**
  ```js
  await check("Specimen card ID decodes on hover and settles on the real code", async () => {
    await d.goto(BASE + "/corals/sps", { waitUntil: "load" });
    const card = d.locator("main a.card").filter({ has: d.locator("[data-specimen-id]") }).first();
    const id = card.locator("[data-specimen-id]");
    const code = await id.getAttribute("data-code");
    await card.hover(); await d.waitForTimeout(120);
    expect(await id.getAttribute("data-decoding") === "true", "decode did not start");
    await d.waitForTimeout(800);
    expect((await id.innerText()).trim() === code && !(await id.getAttribute("data-decoding")), "did not settle on the code");
  });
  ```
- [ ] **Step 5:** Implement `IdDecode`, the card CSS, and restyle the listings, shelf, sub-nav, filter sheet, pills and placeholders onto semantic tokens.
- [ ] **Step 6:** Run typecheck, build and journeys. Expected: the new check passes, and so do "Coral listing filter…", "Equipment category links…" and "Shelf arrows…".
- [ ] **Step 7:** Commit with the message `Rev 4 cards and listings: fluorescent hover, specimen ID decode, white panels for dry goods`.

### Task 5: Product pages, status flip, search, new arrivals, bag drawer

**Files:**
- Create: `src/components/motion/StatusFlip.tsx`
- Modify: `src/app/(store)/corals/[type]/[species]/[code]/page.tsx`, `src/components/store/pdp.tsx`, `src/components/store/BuyBox.tsx`, `src/components/store/FactsGrid.tsx`, `src/components/store/ProductPages.tsx`, `src/components/store/bag.tsx`, `src/app/(store)/search/page.tsx`, `src/app/(store)/new-arrivals/page.tsx`, `src/app/(store)/corals/[type]/page.tsx`, `src/components/motion/Text.tsx`, `src/app/globals.css`

**Interfaces:**
- Produces: `StatusFlip({ status, from }: { status: SpecimenStatus; from?: SpecimenStatus })`, a client component. It renders `<span className="flip" data-status-flip data-status={status}>` with the label from `specimenStatusMeta[status].store` (shape-coded like `Pill`). When `status` changes after mount, or on mount when `from` is given and differs, it plays: rotateX to 90° (180 ms) → swap text → back to 0 (180 ms). Under reduced motion it swaps instantly. `data-status` always reflects the final status.
- Produces: `WordsIn` and `RevealText` in `Text.tsx` change to one clipped line rise per line, with no per-word stagger. They keep the same exports and props so callers don't change. Under reduced motion they are static.
- Specimen page: wide Archivo name (`.t-title`), Latin name in italics, ID in mono, a specimen panel (definition list, mono uppercase labels): Size `${sizeCm} cm`, Placement, Flow, Lighting, Care, Tank. Availability uses `StatusFlip` plus the existing status copy. "Add to bag" keeps its label (the journeys rely on it).
- Bag drawer: actinic surface tokens; behaviour unchanged.

- [ ] **Step 1:** Implement `StatusFlip` and the `Text.tsx` changes, then restyle the files listed.
- [ ] **Step 2:** Run typecheck, build and journeys. Expected: "Coral page: add to bag…", "Reserved coral cannot be bought" (the copy "Someone is checking out with this piece" is still present), "Dry goods…", "Search finds…", "Escape closes the bag drawer" and "Desktop: fish to bag…" up to the Pay click all pass. `StatusFlip` behaviour is tested in Task 8.
- [ ] **Step 3:** Take one desktop screenshot of `/corals/sps/lime-acropora/cf-sps-0146` and `/equipment/nyos-quantum-protein-skimmer` and look at them. Expected: no white text on white, the skimmer on its white panel, IDs in mono.
- [ ] **Step 4:** Commit with the message `Rev 4 product pages: specimen panel, status flip, actinic bag and search`.

### Task 6: Homepage part 1: Lights on hero and Current rail

**Files:**
- Create: `src/components/home/LightsOnHero.tsx`, `src/components/home/CurrentRail.tsx`
- Modify: `src/app/(store)/page.tsx`, `src/lib/motion.ts`, `src/app/globals.css`, `tests/e2e/consumer-journeys.cjs`
- Delete: `src/components/home/HeroExpand.tsx`, `src/components/home/Statement.tsx`, `src/components/home/HorizontalGallery.tsx`, and their CSS (`.hero-expand`, `.hero-clip`, `.hero-zoom`, `.hero-copy`, `.hero-caption`, `.hero-scrim`, `.hero-cue`, `.fill-word`, `.gallery-*`)

**Interfaces:**
- Produces: `useInView(ref: RefObject<HTMLElement | null>, threshold?: number): boolean` in `src/lib/motion.ts` (IntersectionObserver, default threshold 0.1).
- Produces: `LightsOnHero({ piece }: { piece: Specimen })`. Server markup: `<section data-surface="actinic" className="lights-on">` containing the LED bar, eyebrow `${code} · LISTED TODAY` (or `· JUST IN` when `listedDaysAgo > 1`), `<h1 className="t-hero">` with the species name split into lines (`<span class="line"><span>…</span></span>`), one line of copy, an "Add to bag" button (reuse `BuyBox` logic or its add function), a secondary link to the category, and the photo with the edge mask and glow. The CSS animation runs once on load: the `.lights-on` keyframes use `animation-fill-mode: backwards`, so the rest state is the finished frame and it works with no JS. Timings follow the study (about 2.3 s). It is wrapped in `@media (prefers-reduced-motion: no-preference)`.
- Produces: `CurrentRail({ items }: { items: Specimen[] })`, a client component. It renders `<section data-rail aria-labelledby>` with heading "Just landed", the `<div data-rail-track>` holding items followed by a duplicate set (`aria-hidden="true"`, links with `tabIndex={-1}`), and a `translateX` loop of 50 s that pauses on `[data-rail]:hover`, `:focus-within` and while `!useInView`. Under reduced motion there is no duplicate set, `overflow-x: auto` and no animation. Cards inside use `SpecimenCard`.
- Homepage order after this task: hero, rail, then the existing category, marine life, equipment and story sections restyled flat (left-aligned, no centred tile headline, no `Parallax` except the hero photo). Task 7 replaces the category and marine sections with the depth dive.

- [ ] **Step 1: Write the failing checks.** Replace the "Homepage loads with hero headline" assertion with a check for `getByRole("heading", { level: 1, name: "Lime Acropora" })`. Replace the "Homepage gallery slides sideways…" check with:
  ```js
  await check("Just landed rail drifts, and pauses on hover (desktop)", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    const track = d.locator("[data-rail-track]"); await track.scrollIntoViewIfNeeded();
    const x = () => track.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
    const a = await x(); await d.waitForTimeout(1200); const b = await x();
    expect(b < a, `rail did not drift (${a} → ${b})`);
    await d.locator("[data-rail]").hover(); const c = await x(); await d.waitForTimeout(800);
    expect(Math.abs((await x()) - c) < 1, "rail did not pause on hover");
    expect(await d.locator("[data-rail-track] [aria-hidden=true] a, [data-rail-track] a[tabindex='-1']").count() > 0, "duplicates not hidden");
  });
  await check("Reduced motion: hero is shown at once and the rail is a plain row", async () => {
    const r = await (await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } })).newPage(); watch(r);
    await r.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    const h1 = r.getByRole("heading", { level: 1 });
    expect(await h1.evaluate((el) => getComputedStyle(el.querySelector(".line > span")).transform) === "none", "hero still animating");
    expect(await r.locator("[data-rail-track]").evaluate((el) => getComputedStyle(el).animationName) === "none", "rail animates");
    await r.close();
  });
  await check("Without JavaScript the hero text is visible", async () => {
    const n = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
    await n.goto(BASE + "/", { waitUntil: "load" }); await n.waitForTimeout(2600);
    expect(await n.getByRole("heading", { level: 1, name: "Lime Acropora" }).isVisible(), "hero hidden without JS");
    await n.close();
  });
  ```
- [ ] **Step 2:** Run the journeys. Expected: these FAIL.
- [ ] **Step 3:** Implement `useInView`, `LightsOnHero` and `CurrentRail`, update the homepage, and delete the retired components and CSS.
- [ ] **Step 4:** Run typecheck, build and journeys. Expected: the new checks pass, and `grep -rn "HeroExpand\|Statement\|HorizontalGallery" src` finds nothing.
- [ ] **Step 5:** Commit with the message `Rev 4 homepage: Lights on hero and Just landed rail; retire Apple-style set pieces`.

### Task 7: Homepage part 2: Depth dive and the remaining sections

**Files:**
- Create: `src/lib/depth.ts`, `src/components/home/DepthDive.tsx`, `tests/unit/depth.test.ts`
- Modify: `src/app/(store)/page.tsx`, `src/app/globals.css`, `tests/e2e/consumer-journeys.cjs`

**Interfaces:**
- Produces: `depthAt(p: number): { metres: number; mid: number; deep: number; snow: number }` in `src/lib/depth.ts`, with no imports. `p` is clamped to 0–1. `metres = Math.round(p * 30)`, `mid = smoothstep(0.15, 0.5, p)`, `deep = smoothstep(0.5, 0.85, p)`, `snow = 0.2 + 0.8 * smoothstep(0.2, 0.9, p)`. `smoothstep(a, b, x)` is `t*t*(3-2t)` with `t` clamped.
- Produces: `type DepthStop = { depth: string; light: string; title: string; line: string; href: string; photo: string; count: number }` and `DepthDive({ stops }: { stops: DepthStop[] })`, a client component. It uses `useScrollProgress(ref, "pinned")` on a tall section with a sticky background (three gradient layers whose opacity is driven by `depthAt`), a gauge marker (`translateY`) and readout `<span data-depth-readout>{metres} m</span>`. There are about 30 marine-snow specks (CSS `translateY` loop, paused when not `useInView`, hidden under reduced motion). The stops scroll past as normal content. The background crossfade and readout still follow the scroll under reduced motion.
- Stops, in this order (counts from sample data):
  - SPS: `0–5 m` · strong light · `/corals/sps` · photo `acropora-green-yellow-polyps`
  - LPS: `10 m` · moderate light · `/corals/lps` · photo `hammer-green`
  - Mushrooms: `20 m` · low light · `/corals/mushrooms` · photo `ricordea-yuma-orange`
  - Marine life: `25 m` · fish and invertebrates · `/marine-life/fish` · photo `blue-tangs` (with a second link to `/marine-life/invertebrates`)
- Homepage order after this task: hero, rail, depth dive, equipment (featured product on a white panel plus category list, restyled), visit and story (left-aligned, placeholders from `store`), footer.

- [ ] **Step 1: Write the failing unit test** `tests/unit/depth.test.ts`:
  ```ts
  test("surface", () => assert.deepEqual(depthAt(0), { metres: 0, mid: 0, deep: 0, snow: 0.2 }));
  test("bottom", () => assert.deepEqual(depthAt(1), { metres: 30, mid: 1, deep: 1, snow: 1 }));
  test("clamps", () => assert.equal(depthAt(1.4).metres, 30));
  test("mid-dive", () => { const d = depthAt(0.5); assert.equal(d.metres, 15); assert.equal(d.mid, 1); assert.equal(d.deep, 0); });
  ```
- [ ] **Step 2:** Run the unit tests. Expected: FAIL. Implement `depthAt`. Expected: PASS.
- [ ] **Step 3: Write the failing journey check:**
  ```js
  await check("Depth gauge reads deeper as you scroll the homepage", async () => {
    await d.goto(BASE + "/", { waitUntil: "load" });
    const read = d.locator("[data-depth-readout]");
    await d.locator("[data-depth-dive]").scrollIntoViewIfNeeded();
    const a = parseInt(await read.innerText()); await d.mouse.wheel(0, 1600); await d.waitForTimeout(500);
    const b = parseInt(await read.innerText());
    expect(b > a, `depth did not increase (${a} → ${b})`);
  });
  ```
- [ ] **Step 4:** Implement `DepthDive` and the remaining homepage sections. Run typecheck, build and journeys. Expected: all homepage checks pass.
- [ ] **Step 5:** Take desktop and phone screenshots of `/` and look at them. Expected: no overlapping text, the gauge clear of the content on phone width, and no horizontal scroll (`scrollWidth === innerWidth`).
- [ ] **Step 6:** Commit with the message `Rev 4 homepage: depth dive through SPS, LPS, mushrooms and marine life`.

### Task 8: Reading pages, HitPay hand-off with hold, status flip in checkout, GST

**Files:**
- Create: `src/lib/hold.ts`, `tests/unit/hold.test.ts`, `src/components/store/HoldPanel.tsx`
- Modify: `src/app/(store)/checkout/page.tsx`, `src/app/(store)/checkout/confirmation/page.tsx`, `src/app/(store)/order-lookup/page.tsx`, `src/app/(store)/policies/[slug]/page.tsx`, `src/config/placeholders.ts`, `src/lib/order.ts` (if the stored order needs `code` per item), `tests/e2e/consumer-journeys.cjs`

**Interfaces:**
- Produces: `holdView(elapsedMs: number, opts?: { totalSeconds?: number; speed?: number; reduced?: boolean }): { remainingSeconds: number; fraction: number; label: string; warning: boolean; expired: boolean }` in `src/lib/hold.ts`, with no imports. Defaults are `totalSeconds = 900` and `speed = 1`. `remaining = total - elapsedMs / 1000 * speed`. `label` is `mm:ss` of `ceil(max(0, remaining))`. `fraction = max(0, remaining) / total`, or with `reduced`, `ceil(max(0, remaining) / 60) * 60 / total`. `warning = 0 < remaining <= 120`. `expired = remaining <= 0`.
- Produces: `HoldPanel({ items, totalCents, speed, onPaid, onCancel }: { items: { title: string; subtitle?: string; code?: string; photo?: string; qty: number; unitCents: number }[]; totalCents: number; speed: number; onPaid: () => void; onCancel: () => void })`, a client component. It is a `role="dialog" aria-modal="true" aria-labelledby` panel on the reading surface with:
  - heading **"Held for you while you pay"** and a prototype note "Prototype: stands in for the HitPay payment page";
  - `<span data-hold-remaining>{label}</span>`;
  - a bar (`scaleX(fraction)`) with an orange layer (`opacity` 1 when `warning`);
  - the items, with `StatusFlip status="RESERVED" from="AVAILABLE"` for each item with a `code`;
  - buttons **"Simulate successful payment"** (`onPaid`) and **"Cancel and return to checkout"** (`onCancel`).

  When `expired`: the text **"The hold ended and the items are back on sale."**, flips back to `AVAILABLE`, and the pay button is replaced by **"Start again"** (`onCancel`). It uses requestAnimationFrame only while mounted (cancelled on unmount), with `aria-live="polite"` on the message line, not on the ticking label.
- Checkout: after a valid submit, set `paying` and show `HoldPanel` instead of the `setTimeout` redirect. `speed = new URLSearchParams(location.search).get("fasthold") === "1" ? 30 : 1`. `onPaid` stores the order (as now, plus `code` on specimen items) and pushes `/checkout/confirmation`. `onCancel` closes the panel and keeps the bag and form. A second submit while `paying` is ignored.
- Confirmation: each specimen item shows `StatusFlip status="SOLD" from="RESERVED"`.
- Reading surface wrapper (`data-surface="reading" className="surface-reading bg-surface text-fg"`) on checkout, confirmation, order lookup and policies.
- GST (spec, Supporting changes): in `placeholders.ts`, replace `policies.gstNote` with `policies.gstRegistered = false` and `policies.priceNote = "Coral Fanatics is not GST-registered, so no GST is charged."`. Remove the GST row from the checkout summary and show `priceNote` under the total. Show the same note in small text under the price in `BuyBox`.

- [ ] **Step 1: Write the failing unit test** `tests/unit/hold.test.ts`:
  ```ts
  test("start", () => { const v = holdView(0); assert.equal(v.label, "15:00"); assert.equal(v.fraction, 1); assert.equal(v.warning, false); });
  test("speed", () => assert.equal(holdView(1000, { speed: 30 }).remainingSeconds, 870));
  test("warning at two minutes", () => assert.equal(holdView(780_000).warning, true));
  test("last second rounds up", () => assert.equal(holdView(899_200).label, "00:01"));
  test("expired", () => { const v = holdView(900_000); assert.equal(v.expired, true); assert.equal(v.fraction, 0); assert.equal(v.label, "00:00"); });
  test("reduced steps per minute", () => assert.equal(holdView(30_500, { reduced: true }).fraction, 1));
  ```
- [ ] **Step 2:** Run the unit tests. Expected: FAIL. Implement `holdView`. Expected: PASS.
- [ ] **Step 3: Update and add journey checks.**
  - In "Checkout: delivery, pay, confirmation, bag emptied", replace `getByText("Securing your order")` with `getByRole("heading", { name: "Held for you while you pay" })`, then click "Simulate successful payment". Then assert the confirmation shows `[data-status-flip][data-status="SOLD"]` (the mobile bag holds a coral from the earlier check).
  - In "Desktop: fish to bag to collection checkout", click "Simulate successful payment" after Pay.
  - In the checkout, assert `getByText("no GST is charged")` is visible and `getByText(/^GST$/)` has count 0.
  - Add these checks:
  ```js
  await check("Checkout hold: coral flips to Reserved, Cancel keeps the bag, Pay again restarts the hold", async () => {
    await d.goto(BASE + "/corals/sps/lime-acropora/cf-sps-0146", { waitUntil: "load" });
    await d.getByRole("button", { name: "Add to bag" }).first().click();
    await d.getByRole("dialog", { name: "Your bag" }).getByRole("link", { name: "Checkout" }).click();
    await d.waitForURL(/\/checkout\/?$/);
    await d.fill("#email", "hold@example.com"); await d.fill("#name", "Kim Tan"); await d.fill("#phone", "91234567");
    await d.locator("input[type=checkbox][required]").check();
    const pay = d.getByRole("button", { name: /^Pay/ });
    await pay.click(); await pay.click({ force: true, timeout: 500 }).catch(() => {});
    expect(await d.getByRole("dialog", { name: "Held for you while you pay" }).count() === 1, "panel missing or doubled");
    await d.waitForTimeout(500);
    expect(await d.locator("[data-status-flip]").first().getAttribute("data-status") === "RESERVED", "not reserved");
    await d.getByRole("button", { name: "Cancel and return to checkout" }).click();
    expect(await d.getByRole("dialog", { name: "Held for you while you pay" }).count() === 0, "panel did not close");
    expect(await d.inputValue("#email") === "hold@example.com", "form not kept");
    await pay.click();
    expect(/^1[45]:/.test(await d.locator("[data-hold-remaining]").innerText()), "hold did not restart");
    await d.getByRole("button", { name: "Cancel and return to checkout" }).click();
  });
  await check("Hold expiry releases the items (fast demo)", async () => {
    await d.goto(BASE + "/checkout?fasthold=1", { waitUntil: "load" });
    await d.fill("#email", "hold@example.com"); await d.fill("#name", "Kim Tan"); await d.fill("#phone", "91234567");
    await d.locator("input[type=checkbox][required]").check();
    await d.getByRole("button", { name: /^Pay/ }).click();
    await d.getByText("The hold ended and the items are back on sale.").waitFor({ timeout: 40000 });
    expect(await d.getByRole("button", { name: "Start again" }).isVisible(), "no Start again");
    expect(await d.locator("[data-status-flip]").first().getAttribute("data-status") === "AVAILABLE", "not released");
    await d.getByRole("button", { name: "Start again" }).click();
  });
  ```
  (The bag still holds the coral from the previous check, so the expiry check has a specimen line.)
- [ ] **Step 4:** Run the journeys. Expected: the new and updated checkout checks FAIL.
- [ ] **Step 5:** Implement `HoldPanel`, the checkout and confirmation changes, the reading wrappers and the GST changes.
- [ ] **Step 6:** Run typecheck, unit tests, build and journeys. Expected: all checks pass.
- [ ] **Step 7:** Commit with the message `Rev 4 checkout: reading surface, HitPay hand-off with 15-minute hold and status flip; no GST`.

### Task 9: Our Story with Dive torch

**Files:**
- Create: `src/components/story/DiveTorch.tsx`
- Modify: `src/app/(store)/our-story/page.tsx`, `src/app/globals.css`, `tests/e2e/consumer-journeys.cjs`

**Interfaces:**
- Produces: `DiveTorch({ src, alt, title, caption }: { src: string; alt: string; title: string; caption: string })`, a client component. It renders `<section data-torch className="torch">` with `Photo` (real photo, object-cover) clipped by `clip-path: circle(var(--r) at var(--x) var(--y))` and a ring moved by `transform`. Pointer move and pointer down set the target position, eased at 0.12 per frame. It sweeps on its own after 1.5 s idle (`x = .5 + .32·sin(t/1900)`, `y = .5 + .22·sin(t/1300)`). The requestAnimationFrame loop runs only while `useInView` is true. It sets `touch-action: none` only on the section. Under reduced motion there is no clip, no ring and no loop.
- Our Story: actinic hero (left-aligned, Archivo), then `DiveTorch` with `chalice-orange-teal.jpg`, title "On a night dive, the torch finds the colour." and caption "[DRAFT COPY: to be written with the owner]", then the photo row and story text restyled, then visit details.

- [ ] **Step 1: Write the failing check:**
  ```js
  await check("Our Story torch follows the pointer", async () => {
    await d.goto(BASE + "/our-story", { waitUntil: "load" });
    const t = d.locator("[data-torch]"); await t.scrollIntoViewIfNeeded(); const b = await t.boundingBox();
    await d.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.5); await d.waitForTimeout(700);
    const x = parseFloat(await t.evaluate((el) => el.style.getPropertyValue("--x")));
    expect(x < 35, `torch did not follow (x=${x}%)`);
  });
  ```
- [ ] **Step 2:** Run the journeys. Expected: FAIL. Implement it, then run typecheck, build and journeys. Expected: PASS.
- [ ] **Step 3:** Commit with the message `Rev 4 Our Story: dive torch section`.

### Task 10: Docs, open items, full verification and rev 4 screenshots

**Files:**
- Modify: `CLAUDE.md`, `docs/planning/02-design-system.md`, `docs/planning/placeholders.md`, `docs/HANDOVER.md`, `README.md` (only lines that describe the look or test count)
- Create: `docs/design/rev4/*.jpg` (same set as rev 3)

- [ ] **Step 1:** Update `CLAUDE.md` "Rules that matter":
  - **Design:** Actinic dark surfaces for browsing, light reading surfaces for checkout, confirmation, order lookup and policies; Archivo wide for display, Inter for body, IBM Plex Mono for IDs; gold only in the logo; lime as a small accent.
  - **Motion:** the eight named motions and where each lives; transform, opacity and clip-path only; reduced-motion fallbacks.
  - **Commands:** the journey count, the unit test command, the contrast check and the static server.
- [ ] **Step 2:** Add "Revision 4: Actinic" to `02-design-system.md`: the token table (both scopes, final values), type roles and the motion table, linking the spec.
- [ ] **Step 3:** Mark Q2 resolved in `placeholders.md` ("Not GST-registered, confirmed 30 Nov 2026; no GST line, price note shown"). In `HANDOVER.md`:
  - zone Active and email tested (item 2 done);
  - the owner is setting up Access;
  - sign-off still pending;
  - this restyle and its branch (`claude/magical-mayer-s0l9n4`, not yet merged into the preview branch);
  - rev 3 reference screenshots location.
- [ ] **Step 4:** Run the full verification:
  1. `npm run typecheck`
  2. `node --test --experimental-strip-types tests/unit/`
  3. `node scripts/check-contrast.mjs`
  4. `npm run build`, then `npm start`, then the journeys on port 3000
  5. `npm run build:preview`, then `node scripts/serve-static.mjs`, then the journeys on port 4000

  Expected: every command succeeds, and both journey runs print `N/N checks passed` with the same N.
- [ ] **Step 5:** Capture rev 4 screenshots with `OUT=docs/design/rev4` and look at every one. Check for: text on matching backgrounds, the dry-goods white panels, no horizontal scroll on phone, and the admin unchanged (`/admin` desktop screenshot compared by eye to rev 3).
- [ ] **Step 6:** Commit with the message `Rev 4 docs: design rules, design system, GST resolved, handover; rev 4 screenshots`, then push.
