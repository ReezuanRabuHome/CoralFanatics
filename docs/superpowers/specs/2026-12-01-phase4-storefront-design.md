# Phase 4: the storefront reads the database

**Status:** written 1 Dec 2026 while the developer was asleep. The developer asked: "Continue the next steps and phases without having to ask me … Any design issue, we can look at it once I am awake, list them down." Every decision below is my call unless it quotes an earlier approval, and every visible change is listed in `docs/design-issues-for-review.md`.

**Roadmap:** Deliverable 10, Phase 4. The approved look is rev 4 "Actinic", colours rev 4.3 "Deep sea" (owner sign-off 30 Nov, tag `Phase1-Approved`).

## Why

Until now the shop's pages read sample data from `src/data/sample.ts`. The admin built in Phase 3 now holds real categories, species, corals, products, stock and photos. Phase 4 connects the two, so what staff publish in the admin is what shoppers see, with live status: a coral that sells or goes into a checkout changes state on the shop at once.

## Goals

1. Every shop page reads the database: home, coral listings and coral pages, marine life, equipment, additives, new arrivals and search. The approved design must not change visibly, except for the changes the owner already asked for (below).
2. Published photos are served publicly from the photo store. Drafts never are.
3. The bag keeps working against real database IDs. Prices always come from the server.
4. SEO basics:
   - titles and descriptions;
   - canonical URLs, Open Graph and JSON-LD (Product, Offer, BreadcrumbList);
   - `sitemap.xml` and `robots.txt`.

   Indexing stays off until launch.
5. An accessibility pass: automated axe checks on key pages in the journeys, plus keyboard checks.

## Non-goals

- Cart on the server, checkout, HitPay and reservations (Phase 5). The bag stays in the browser in Phase 4, and checkout stays a prototype until Phase 5.
- Orders, customer emails and the admin Overview (Phase 6).
- Lighthouse CI on a live server, Cloudflare and R2 (Phase 7).
- Homepage sections editable in the admin (v1.1). The home page picks its content by rule.

## Owner decisions this phase applies

- **"Mushrooms go under soft corals as a sub-category"** (30 Nov). The shop's third coral page becomes **Soft corals** at `/corals/soft-corals`, with Mushrooms as a type filter on it. `/corals/mushrooms` redirects permanently to `/corals/soft-corals?type=Mushrooms`. Coral IDs read `CF-SFT-…` (already true in the database).
- **No tank or rack location** (30 Nov). The coral page's "Tank" fact row is removed.

## Decisions (my calls)

1. **Rendering.**
   - Shop pages are rendered on each request (`dynamic = "force-dynamic"`), so status, stock and price are never stale.
   - The queries are small and indexed. At this shop's traffic, a request costs a few milliseconds of database time on the planned 2 GB server.
   - Caching can be added in Phase 7 if measurements call for it.
2. **A storefront data layer** in `src/modules/storefront/` (server-only).
   - It maps database rows to view types. Those view types keep the field names the components already use (`code`, `species`, `scientificName`, `type`, `subType`, `priceCents`, `status`, `colours`, `listedDaysAgo`, `photo`…), so the components keep their markup.
   - `src/data/sample.ts` stays only for the admin pages that Phase 6 replaces (Overview, Orders).
3. **What shoppers can see.**
   - Corals: status AVAILABLE, RESERVED or SOLD, of species that aren't archived. Sold corals show only with "Show sold", as today. DRAFT and UNAVAILABLE corals are hidden, and their pages return 404.
   - Products: status PUBLISHED only, with at least one active size.
   - Hidden categories don't appear in menus or listings. Their products still open by direct link.
4. **Coral URLs.**
   - The pages are `/corals/<top category slug>`, with `sps`, `lps` and `soft-corals` from the categories under Corals.
   - The coral page is `/corals/<type>/<species slug>/<code in lower case>`. If the type or species in the address doesn't match the coral (a species moved, or a hand-typed link), the page redirects to the right address, so there is one URL per coral.
5. **Words on the coral pages.**
   - The title, eyebrow and blurb for SPS, LPS and Soft corals stay as the approved copy. They live in `src/config/coral-copy.ts`, keyed by category code.
   - A coral category added later shows its name, and its description as the blurb.
6. **Size.** The coral page shows the size exactly as staff typed it (`sizeNote`, e.g. "6 cm"). The hero's "about 6 cm" uses the same text. Corals without a size leave the row out.
7. **"New" and "Listed".** Days are counted from `publishedAt` in Singapore calendar days:
   - New = listed today or yesterday (≤ 1 day, as today);
   - the New arrivals groups are Today / This week (1–6 days) / Earlier.
8. **Care facts.** Lighting, flow, placement, care and growth come from the species' care profile (`Product.careProfile`), with the same words as today. A species without a care profile leaves those rows out rather than showing blanks.
9. **Descriptions.**
   - The coral page shows the species' description (written in the admin with the safe description format) where one exists. Otherwise it shows today's placeholder sentence.
   - Product pages show the product's description, highlights and specifications.
   - For livestock products, "At a glance" shows the specifications rows, and dry goods show them under "Tech specs".
   - The seed is corrected so it stops writing `facts` and `specs` into one column for the same product.
10. **Photos.**
    - A public route `/media/<key base>/<width>.<webp|jpg>` serves a photo only when it belongs to a coral shoppers can see, or to a published product.
    - Responses are cached publicly for a year as `immutable`; the keys never change.
    - The shop renders photos with `<picture>`: WebP `srcset` over the sizes made at upload, with a JPEG fallback, a `sizes` attribute, lazy loading below the fold and the existing fade-in.
    - `next/image` isn't used for these photos, because they are already resized.
    - The decorative photos on the home page and Our Story stay as static files.
11. **Test data with real photos.** The seed attaches the shop's real photos from `public/photos/` to the matching sample corals and products. It processes them through the normal photo pipeline into the media folder, so the test shop looks like the approved design. Never AI or stock images; the rule stands.
12. **The bag.**
    - Lines are `{ kind: "specimen", code }` or `{ kind: "variant", variantId, qty }`, using database IDs.
    - The bag drawer resolves its lines through `POST /api/bag/resolve`. The server returns titles, current prices, stock caps and photos, and drops lines that can no longer be bought, with a note saying "1 item is no longer available and was removed."
    - Old prototype bags in browsers are discarded once, on first load.
    - Prices are never taken from the browser.
13. **Search** is server-side.
    - `/search?q=` is rendered on the server and uses the same rule as today: every word must match a coral's species, scientific name, ID, type or colour, or a product's name, scientific name, brand or category.
    - It uses `ILIKE` on indexed columns, limited to 48 results of each kind.
    - The search box keeps updating the address as you type (debounced 250 ms), and the results refresh from the server.
14. **The home page.** The content follows rules instead of hard-coded IDs:
    - **Hero:** the newest available coral with a photo.
    - **"Just landed" rail:** available corals with photos, newest first (up to 12).
    - **Depth-dive counts:** live counts.
    - **Featured product:** the first published product marked featured that has a photo, otherwise the newest published dry-goods product with a photo.
    - The equipment links use the current sub-category names.
15. **SEO.**
    - `generateMetadata` on every shop page: title, description, canonical URL and Open Graph with the main photo.
    - JSON-LD Product with an Offer on coral and product pages. Availability follows status: InStock, OutOfStock, or SoldOut for sold corals. Price is in SGD. BreadcrumbList as well.
    - `src/app/sitemap.ts` lists categories, available corals and published products.
    - `src/app/robots.ts` and the `X-Robots-Tag` header both follow one setting, `SITE_INDEXABLE` (default `false`). `robots.txt` disallows everything until launch, and the noindex header stays.
    - No LocalBusiness data yet: the address and opening hours are still placeholders.
16. **Accessibility.** Add `@axe-core/playwright` as a dev dependency (free, MIT). The consumer journeys run axe on home, a listing, a coral page, a product page and search, and fail on serious or critical issues. A keyboard check covers adding to the bag.
17. **The prototype marker** on the shop changes from "Prototype · sample data" to "Prototype · test data". It stays until launch.
18. **Check of the look.** Before any change, screenshots of the approved pages (home, an SPS listing, a coral page, a fish page, a dry-goods page, search, the bag) are captured as a baseline. They are retaken after the switch and compared pixel by pixel with sharp. Any difference beyond the two owner-requested changes is either fixed or listed for review.

## Tests

- **Unit:** the view mappers (care, days, sizes, status words); the search query builder; the bag line parser.
- **Integration:**
  - visibility rules (draft, unavailable and archived are hidden);
  - coral URL canonical redirects;
  - search matching, including "0146" finding CF-SPS-0146;
  - `/api/bag/resolve` (server prices, removed lines, caps);
  - the public photo route (published 200, draft 404, unsafe keys 404, cache headers);
  - sitemap content;
  - robots follows the setting.
- **Journeys:**
  - the 41 existing shop checks, updated for database IDs and Soft corals;
  - live status: Staff mark a coral sold in the admin, and the shop page shows Sold on the next load;
  - axe checks;
  - the visual baseline comparison.
