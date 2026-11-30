# Phase 4: Storefront reads the database — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every shop page reads the database through one server-only data layer, without changing the approved look. Published photos are served publicly, the bag uses database IDs with server prices, search runs on the server, and the SEO basics and accessibility checks are in place.

**Architecture:**
- `src/modules/storefront/` (server-only) maps Prisma rows to view types. Those types keep the field names the existing components use, so the components keep their markup.
- Pages are rendered per request (`dynamic = "force-dynamic"`).
- Photos are served by a public route that checks visibility.
- The bag stays in `localStorage` but resolves through `POST /api/bag/resolve`.

**Tech Stack:** Next.js 16 App Router, React 19, Prisma 7, PostgreSQL (`ILIKE`, trigram indexes), sharp, Playwright, `@axe-core/playwright` (new, dev only, MIT).

**Spec:** `docs/superpowers/specs/2026-12-01-phase4-storefront-design.md`

## Global Constraints

- **No visible change to the approved storefront** (rev 4 Actinic, Deep sea colours, components under `src/components/store`, `home`, `motion` and `story`), except the spec's listed changes:
  - Soft corals replaces Mushrooms;
  - the Tank row goes;
  - sizes show as typed;
  - the marker text changes.
- Never alter photo colour; never use AI or stock images; never apply filters or overlays to product photos. The eight motions keep their reduced-motion fallbacks.
- **Visibility:**
  - corals AVAILABLE, RESERVED or SOLD of non-archived species;
  - products PUBLISHED with at least one ACTIVE variant;
  - drafts, UNAVAILABLE corals and archived items are never shown or served, and their pages are 404.
- Prices come from the server only. Money is integer cents, shown as `S$85.00`.
- Days are Singapore days (UTC+8). New = listed ≤ 1 day ago.
- Security headers stay in `security-headers.mjs`. The CSP `img-src` stays `'self' data: blob:`, which already allows the photos route.
- Indexing stays off until launch. One setting, `SITE_INDEXABLE` (default `false`, validated in `src/env.ts`), drives `robots.txt`, `X-Robots-Tag` and the layout's `robots` metadata.
- `src/config/placeholders.ts` stays the only home of unconfirmed business facts.
- The consumer journeys must keep passing (updated only where the spec changes behaviour), and `scripts/check-contrast.mjs` must pass.

## Review Focus

1. **A coral that sells while a shopper is on its page.** The next load shows Sold, the Add button is gone, and resolving the bag drops it with a note. Pinned in Task 3 (bag) and Task 5 (journey).
2. **A hand-typed or stale coral URL** (wrong species or type, upper-case code). It redirects to the one canonical URL; unknown codes are 404. Pinned in Task 2.
3. **Photo keys for drafts, unsafe keys, or a photo whose coral was unpublished.** These return 404 and are never cached publicly. Pinned in Task 1.
4. **Search input with `%`, `_`, quotes or very long text.** No error, and wildcards are treated literally. Pinned in Task 4.
5. **A bag from the prototype era** (old sample IDs in `localStorage`). It is cleared once and never throws. Pinned in Task 3.

---

### Task 1: Visual baseline, data layer, seed photos and public photos

**Files:**
- Create:
  - `tests/e2e/visual-baseline.cjs`. It captures with `MODE=baseline` and compares with `MODE=compare`, writing PNGs to `docs/design/phase4-baseline/`.
  - `src/modules/storefront/{types.ts,map.ts,visibility.ts,corals.ts,products.ts}`
  - `src/app/media/[...key]/route.ts`
  - `src/components/MediaPhoto.tsx`
  - `src/config/coral-copy.ts`
- Modify: `prisma/seed.ts` (process the `public/photos/*` real photos into the media folder and create `ProductImage` rows for the matching sample corals and products; stop collapsing `facts`/`specs`), `scripts/e2e-setup.ts` (same photos for the test DB).
- Test:
  - `tests/unit/storefront-map.test.ts`
  - `tests/integration/storefront-data.test.ts`
  - `tests/integration/public-media.test.ts`

**Interfaces:**
- Produces:
  - **View types** that replace the sample types with the same field names:
    - `SpecimenView` has `code`, `speciesSlug`, `species`, `scientificName`, `type` (top category slug), `typeLabel`, `subType`, `priceCents`, `status`, `sizeNote`, `notes`, `lighting?`, `flow?`, `placement?`, `care?`, `growth?`, `colours`, `listedDaysAgo`, `photo?: PhotoRef`, `description?: DescriptionBlock[]`.
    - `ProductView` has `id`, `slug`, `name`, `brand?`, `scientificName?`, `section` ("fish" | "invertebrates" | "equipment" | "additives"), `subCategory`, `isLivestock`, `variants: { id, name, priceCents, stock, lowStockThreshold }[] (threshold is per size; "Only N left" uses each size's own threshold)`, `description`, `highlights`, `specs: [string, string][]`, `photo?: PhotoRef`, `representativePhoto`.
    - `PhotoRef` is `{ keyBase, width, height, alt, dominantColour?, blurDataUrl? }`.
  - **Visibility:** `visibleSpecimenWhere`, `visibleProductWhere`.
  - **Coral functions:** `listCoralTypes()`, `listCorals(typeSlug)`, `getCoral(code)`, `coralSiblings(code)`, `moreCorals(typeSlug, exceptCode)`, `newCorals()`.
  - **Product functions:** `listProducts(section)`, `getProduct(section, slug)`, `featuredProduct()`.
  - `daysListed(publishedAt, now)` counts Singapore calendar days.
  - **Public photo route:** `GET /media/<keyBase>/<width>.<webp|jpg>` returns `cache-control: public, max-age=31536000, immutable` when the key belongs to a visible coral or product, and 404 otherwise (no cache header on the 404).
  - `MediaPhoto({ photo, sizes, priority?, className? })` renders `<picture>` with a WebP srcset over the widths that exist (≤ the original width) and a JPEG `img` fallback, keeping `Photo.tsx`'s fade and `object-cover`.

- [ ] **Step 1:** Before changing anything, build the current shop and run `MODE=baseline` to capture the baseline. Pages:
  - home;
  - `/corals/sps`;
  - the CF-SPS-0146 page;
  - `/marine-life/fish`;
  - a fish page;
  - `/equipment`;
  - the skimmer page;
  - `/search?q=acro`;
  - the bag drawer open with one coral.

  Capture each at desktop 1440 and iPhone 13, motion reduced. Commit the baseline.
- [ ] **Step 2:** Write the tests and run them. Expected: FAIL.
  - **Unit:** `"days listed are Singapore calendar days"`, `"care profile maps to the same words"`, `"a coral without a care profile has no care facts"`, `"the coral copy falls back to the category name"`.
  - **Integration:**
    - `"draft, unavailable and archived-species corals are not visible"`;
    - `"only published products with an active size are visible"`;
    - `"the photo route serves visible photos with immutable caching and 404s drafts and unsafe keys"`;
    - `"seeded sample corals have their real shop photos"`.
- [ ] **Step 3:** Implement. Run unit, integration and build. Expected: PASS.
- [ ] **Step 4:** Commit `Storefront data layer, public photos, seed with real shop photos`.

### Task 2: Coral pages

**Files:**
- Modify:
  - `src/app/(store)/corals/[type]/page.tsx`
  - `src/app/(store)/corals/[type]/[species]/[code]/page.tsx`
  - `src/components/store/{CoralListing.tsx,cards.tsx}`
  - `src/components/home/LightsOnHero.tsx` (types only)
  - `src/components/motion/StatusFlip.tsx` and `src/components/StatusBadge.tsx` (types only)
  - the store header and footer menus where they list coral types
- Create: `src/app/(store)/corals/mushrooms/route.ts` (permanent redirect to `/corals/soft-corals?type=Mushrooms`) and a `next.config.ts` redirect if simpler.
- Test:
  - `tests/integration/storefront-corals.test.ts`
  - `tests/e2e/consumer-journeys.cjs` (update)

**Behaviour:**
- **Listing:** the client filters stay as they are, fed by `listCorals(type)`. `?type=` preselects the type filter.
- **Coral page:**
  - 404 for invisible or unknown codes;
  - a redirect to the canonical path when the type, species or case differs;
  - no Tank row; the Size row shows `sizeNote` and is left out when empty;
  - the description shows the species description if present, else today's placeholder sentence;
  - siblings and "more" come from the database.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Integration:** call the page modules or the data functions for:
    - `"the coral page redirects a wrong species or upper-case code to the canonical URL"`;
    - `"an unavailable coral's page is 404"`;
    - `"/corals/mushrooms redirects to soft corals with the Mushrooms filter"`.
  - **Journeys:** update the CF-MUS references to CF-SFT and the Mushrooms page to Soft corals, then add `"The coral page has no Tank row"`.
- [ ] **Step 2:** Implement. Run the suites, build and the consumer journeys. Expected: PASS.
- [ ] **Step 3:** Commit `Coral pages read the database`.

### Task 3: Product pages and the bag

**Files:**
- Modify:
  - `src/components/store/{ProductPages.tsx,ProductGrid.tsx,BuyBox.tsx,bag.tsx,cards.tsx}`
  - the marine-life, equipment and additives pages
- Create:
  - `src/app/api/bag/resolve/route.ts`
  - `src/modules/storefront/bag.ts`
- Test:
  - `tests/unit/bag-lines.test.ts`
  - `tests/integration/bag-resolve.test.ts`
  - the consumer journeys

**Interfaces:**
- `BagLine = { kind: "specimen"; code: string } | { kind: "variant"; variantId: string; qty: number }`
- `parseBagLines(raw: unknown): BagLine[]`: drops malformed lines; at most 50 lines; qty 1–99.
- `resolveBag(lines): { lines: ResolvedLine[]; removed: number; capped: number }`. `ResolvedLine` has the same fields the drawer uses today: `key`, `title`, `subtitle`, `href`, `unitCents`, `qty`, `maxQty`, `isLivestock`, `photoLabel`, `photo`.
- `POST /api/bag/resolve`: public, JSON in and JSON out, `no-store`, at most 50 lines. Rate limited per IP with the existing `src/modules/auth/rate-limit.ts` limiter (60 per minute).
- The `localStorage` key becomes `cf-bag-v1`. The old key `cf-prototype-bag` is deleted once.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** `parseBagLines` cases.
  - **Integration:**
    - `"resolve uses server prices and ignores anything else sent"`;
    - `"a sold coral is removed with a count"`;
    - `"a quantity above stock is capped"`;
    - `"a draft product's variant is removed"`;
    - `"more than 50 lines are refused"`.
  - **Journeys:** existing bag checks pass with database IDs; add `"An old prototype bag is cleared without errors"`.
- [ ] **Step 2:** Implement. Run the suites, build and journeys. Expected: PASS.
- [ ] **Step 3:** Commit `Product pages and bag read the database`.

### Task 4: Home, new arrivals and search

**Files:**
- Modify: `src/app/(store)/page.tsx`, `src/app/(store)/new-arrivals/page.tsx`, `src/app/(store)/search/page.tsx`
- Create: `src/app/(store)/search/SearchBox.tsx` (client) and `src/modules/storefront/search.ts`
- Test:
  - `tests/unit/search-terms.test.ts`
  - `tests/integration/storefront-search.test.ts`
  - the consumer journeys

**Interfaces:**
- `searchTerms(q: string): string[]`: lower-cased words; at most 8 words of at most 40 characters each.
- `escapeLike(term: string): string`: escapes `\`, `%` and `_`.
- `search(q): { corals: SpecimenView[]; products: ProductView[] }`: every word must match; at most 48 of each.
- Home rules come from spec decision 14. New arrivals groups come from spec decision 7.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** `searchTerms` and `escapeLike`.
  - **Integration:** `"0146 finds CF-SPS-0146"`, `"every word must match"`, `"% and _ are literal"`, `"drafts never appear"`, `"home picks the newest available coral with a photo for the hero"`.
  - **Journeys:** the existing search, home and new-arrivals checks must pass.
- [ ] **Step 2:** Implement. Run the suites and journeys. Expected: PASS.
- [ ] **Step 3:** Commit `Home, new arrivals and search read the database`.

### Task 5: SEO, accessibility, live status and the look check

**Files:**
- Create: `src/app/sitemap.ts`, `src/app/robots.ts`, `src/modules/storefront/seo.ts` (JSON-LD builders)
- Modify:
  - `src/env.ts` (`SITE_INDEXABLE`)
  - `security-headers.mjs` (`X-Robots-Tag` only when not indexable)
  - `src/app/layout.tsx` (robots from the setting; marker text)
  - shop pages (`generateMetadata`: canonical, Open Graph)
  - `package.json` (`@axe-core/playwright`, exact version)
  - `tests/e2e/consumer-journeys.cjs`
  - `.github/workflows/ci.yml` (the visual compare runs locally only; it's not in CI because fonts differ)
  - `CLAUDE.md`, `docs/HANDOVER.md`
- Test:
  - `tests/unit/seo.test.ts`
  - `tests/integration/sitemap.test.ts`
  - the consumer journeys

**Behaviour:**
- JSON-LD Product with an Offer on coral and product pages:
  - `priceCurrency: "SGD"`;
  - availability is `InStock`, `OutOfStock`, or `SoldOut` for sold corals.
- A BreadcrumbList on listing and detail pages.
- `robots.txt` disallows everything when `SITE_INDEXABLE` is false. The sitemap still builds (it lists only visible items).

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** `"a sold coral's offer is SoldOut"`, `"prices are decimal SGD"`.
  - **Integration:** `"the sitemap lists visible corals and products only"`, `"robots disallows all unless indexable"`.
  - **Journeys:**
    - `"Axe finds no serious or critical issues"` on home, `/corals/sps`, a coral page, a fish page and search;
    - `"Add to bag works with the keyboard alone"`;
    - `"A coral marked sold in the admin shows Sold on the shop"` (sign in as Staff in a second context and mark sold);
    - `"JSON-LD is present and valid JSON"`.
- [ ] **Step 2:** Implement. Then run every check:
  - unit, integration, build, `check:security`, contrast;
  - the consumer, admin and livestock journeys;
  - `MODE=compare node tests/e2e/visual-baseline.cjs`.

  Expected: all PASS. The compare reports differences only on the pages with listed changes. Every other difference is fixed or added to `docs/design-issues-for-review.md`, with before and after images.
- [ ] **Step 3:** Commit `SEO basics, accessibility checks, live status`.
