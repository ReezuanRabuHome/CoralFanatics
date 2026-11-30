# Phase 3: Catalogue and livestock admin

**Status:** ready for developer approval, 30 Nov 2026 (reviewed by a builder check)
**Roadmap:** Deliverable 10, Phase 3. Screens: Deliverable 6 §3–§5. Data: Deliverable 8 (schema v1 already built in Phase 2). Photos: `docs/planning/photography-spec.md`. Builds on Phase 2 (`docs/superpowers/specs/2026-11-30-phase2-foundations-design.md`) on branch `claude/magical-mayer-s0l9n4`.

## Why

The shop needs real admin screens for building its catalogue: unique corals with photos, and counted stock such as fish, equipment and additives. Today these screens are Phase 1 prototypes with sample data.

**Goal of this phase:** the owner signs off how these screens work, from screenshots and short recordings. Real stock is entered later, once the Phase 7 server exists. There are no new running costs before then.

## Decisions made with the developer

1. **Owner sign-off first.** The work is built and shown in this environment. The developer works on an iPad, so screenshots cover desktop, iPad and phone.
2. **No rack or tank location.** Staff find a coral in the tank from its photo. The field leaves:
   - the admin;
   - the database (a migration drops `Specimen.tankLocation`);
   - the seed and `src/data/sample.ts` use in the admin.

   *(My call)* The storefront coral page's "Tank" fact row is removed in Phase 4, when the shop moves to real data, so the approved storefront stays untouched now.
3. **No printed labels or QR codes** (dropped from Deliverable 6 §4).
4. **Coral categories are SPS, LPS and SFT (Soft corals).** Mushrooms become a sub-category of Soft corals. Other top-level groups stay: Marine life (Fish, Invertebrates), Equipment, Additives.
5. **Specimen IDs come from the category's three-letter code**, e.g. `CF-SFT-0007`:
   - the code is stored on the category, chosen when a coral category is created, and locked once any coral uses it;
   - the number is the next one for that code, taken in the same database step that saves the coral, so it is never duplicated or reused.
6. **Fish and invertebrates are counted stock by default:** one listing with sizes, a stock count and a "Representative photo" label. *(My call, not objected to)* A special fish can still be listed as a unique piece with its own photo and ID.
7. **Photos (approach A):**
   - The upload works the way it will in production. The browser asks the app for a one-time upload address, sends the photo there, and the app makes the display sizes immediately.
   - For now the files sit in a private folder on the machine running the app. Cloudflare R2 is added in Phase 7 behind the same interface.
   - There's no background worker yet; that comes in Phase 5, when checkout needs one.
8. **Built in two parts, with owner screenshots after each.**
   - **Part 1, corals:** categories, species, corals, photos, statuses, history.
   - **Part 2, counted products:** after the owner signs off Part 1. Part 2 picks up any changes the owner asks for.

## Part 1: corals

### Goals

1. **Categories screen** (Products → Categories). *(My call on the shape)* At most three levels: a group (Corals, Marine life, Equipment, Additives) → a category (SPS, LPS, SFT; Fish, Invertebrates…) → a sub-category (Acropora, Montipora; Mushrooms, Leathers…). Mushroom kinds (Ricordea, Rhodactis, Discosoma) aren't a fourth level: they're species under Mushrooms. The ID code lives only on the categories directly under Corals (and later, optionally, Fish and Invertebrates). A coral takes the code of its species' category.
   - A tree: top-level groups, then sub-categories (SPS → Acropora, Montipora…; SFT → Mushrooms, Leathers…).
   - Create, rename, reorder (up/down buttons, no dragging, so it works on iPad), hide.
   - Coral categories (under Corals) carry the three-letter ID code: three capital letters, unique, and locked after first use. Codes can't be reused across categories.
   - Seeded: SPS, LPS, SFT with sub-categories from the sample data. Mushrooms sits under SFT.
2. **Species** (the "species template" in Deliverable 6 §3).
   - Fields: name, scientific name (shown in italic), category and sub-category, care profile (lighting, flow, placement, difficulty, growth, reef safe, temperament), colour tags, description and highlights.
   - The description is plain text with a small set of formatting: paragraphs, bold, bullet lists and links. It is stored safely and never as raw HTML.
   - Every coral of that species inherits all of this.
   - Species can be created from the Species list or inline from the new-coral flow ("+ New species").
3. **Livestock board** (replaces today's prototype).
   - Status tabs with counts: Available, Reserved, Sold, Unavailable, Draft, All.
   - Search by ID or species.
   - Board view (photo cards) and table view: ID · photo · species · price · status · listed date · days listed.
   - Works on phone, iPad and desktop.
4. **New coral flow, built phone- and iPad-first** (Deliverable 6 §4, minus location and labels).
   1. Take or upload photos. The camera opens directly on phone and iPad.
   2. Pick a species from a searchable list, or add a new one.
   3. Enter price, approximate size and optional notes.
   4. Save as draft, or publish.
   - The ID is assigned on first save, drafts included.
   - Publishing needs at least one photo.
   - *(My call)* Photos upload as they're taken, into a holding area tied to the signed-in user (not yet to a coral), so a weak connection at the tank doesn't lose them and no ID is used up by an abandoned attempt. Saving attaches them to the new coral. Unattached uploads are deleted after 24 hours.
   - *(My call)* A draft that was never published can be discarded. Its ID is then simply skipped, never reused; gaps in the numbering are fine (Deliverable 8: "gap-tolerant"). Anything ever published can't be deleted, only marked unavailable.
5. **Coral detail and edit.**
   - Photos: add, reorder, set the main photo, alt text, delete.
   - Price, size, notes and status actions.
   - The history of the coral (who changed what, when).
6. **Statuses and quick actions** (Deliverable 6 §4 table):
   - **Publish:** Draft → Available. Needs a photo and `catalog.publish`.
   - **Unpublish:** Available → Draft. Needs `catalog.publish`.
   - **Mark sold in store:** Available → Sold, with an optional sale price (defaults to the listed price) and a note. Refused while Reserved, showing which checkout holds it. *(My call)* The sale price is stored on the coral (`soldPriceCents`) and on its `SALE_IN_STORE` movement (`amountCents`), so Phase 6 reports can count in-store sales alongside online orders without a data migration.
   - **Mark unavailable** with a reason: Hold, Quarantine, Lost, Not for sale. Available or Draft → Unavailable.
   - **Make available:** Unavailable → Available.
   - **Confirm, and undo (chosen by the developer, option A):** "Mark sold in store" and "Mark unavailable: Lost" ask for confirmation first ("Mark CF-SPS-0142 as sold in store for S$85?"). An **Owner-only Undo** puts an in-store sale or a Lost coral back to Available with the **same ID**. The coral's `soldPriceCents`, `soldAt` and `soldChannel` are cleared, and a reversing movement and an audit row record who undid it and why. A coral sold through online checkout can never be undone this way.
   - **Duplicate as new coral:** same species, new photos, price and ID. Starts as a draft.
   - Reserved and Sold are set only by checkout (Phase 5) or "Mark sold in store". Staff can see why a coral is locked but can't override it. Only an Owner can release a stuck reservation; that action lands with checkout in Phase 5.
   - Every transition is a single conditional database update (`… WHERE status = <expected>`), so two people acting at once can't both succeed. It writes an `InventoryMovement` (`STATUS_CHANGE`, `SALE_IN_STORE` or `LIVESTOCK_LOSS`) and an `AuditLog` row.
7. **Permissions** (Deliverable 6 §10, already in `permissions.ts`):
   - Creating and editing needs `catalog.edit`.
   - Publishing and unpublishing need `catalog.publish` (Staff: on by default).
   - Status actions need `livestock.status`.
   - *(My call)* Staff may set and change the price while a coral is a draft that has never been published. Once it has been published, changing the price needs `catalog.price` (off for Staff by default). The server checks this, not just the form.
   - Archiving a species needs `catalog.archive`.
8. **Photos.**
   - Accepted: JPEG, PNG and WebP, up to 25 MB each, up to 8 per coral. iPhone and iPad camera uploads arrive as JPEG.
   - *(My call, departs from the photography spec's "reject under minimum")* The shop's own photos are 1254–2560 px, so photos under 2400 px get a warning ("smaller than recommended for zoom"), not a refusal. Under 1000 px on the long edge is refused.
   - *(My call)* Photos are **not cropped** when processed: they keep their shape, and the storefront crops at display time, as it does today (square cards, 4:5 in the homepage scroll). Sizes are made by width, only up to the photo's own width (never enlarged).
   - For each photo the app:
     - keeps the original;
     - makes the specimen widths from the photography spec (2400, 1600, 1000, 600, 400 px, those not larger than the original) as WebP and JPEG;
     - strips EXIF, including any GPS;
     - converts to sRGB from the embedded profile;
     - records width, height, the main colour and a tiny blurred preview.
   - **Colours are never adjusted** (resize and encode only).
   - Upload addresses are one-time, signed, and expire after 10 minutes. They are tied to the signed-in user, the content type and the size limit (not to a coral: photos wait in the user's holding area until a coral is saved, see the new-coral flow). The address is checked before any bytes are read, and the body is cut off as soon as it passes the size the address was issued for. At most two photos are processed at once on the server; the browser sends them one at a time.
   - Files are served only to signed-in admin users in Phase 3. Public serving comes with the storefront in Phase 4.
   - The store is behind a small interface (`put`, `get`, `delete`) with a local-folder implementation (`MEDIA_DIR`, gitignored). The R2 implementation is added in Phase 7, together with `uploadUrl` (a presigned R2 address); until then the app's own upload route receives the bytes.
9. **Admin layout and look:** the owner-approved Deep sea admin. Every screen checks its permission on the server (the Phase 2 guard test applies). The prototype markers on Livestock (and on Products and Inventory, which wait for Part 2) are removed as each screen becomes real.
10. **Testing on Safari's engine (chosen by the developer, option A):** CI also runs the admin journeys in Playwright's WebKit engine (free on GitHub Actions; not installed in this session). A real-iPad check of the camera opening from "New coral" waits for the Phase 7 server.
11. **Owner checkpoint** at the end of Part 1: screenshots on desktop, iPad and phone of:
    - the category tree;
    - species editing;
    - the livestock board;
    - the new-coral flow;
    - coral detail;
    - mark sold in store.

    A short screen recording of the new-coral flow on iPad goes with them. Part 2 starts after the owner's answer.

### Tests that prove Part 1

- **Unit:**
  - every allowed and refused status transition, and who may do each (including the Owner-only undo of an in-store sale or Lost, and that an online sale can't be undone);
  - ID formatting (`CF-SFT-0007`, 4 digits, then 5 after 9999);
  - category code validation;
  - description formatting is safe (no HTML or script survives).
- **Integration (real PostgreSQL):**
  - **ID concurrency:** 20 corals created at once in one category get 20 different, consecutive IDs.
  - **ID independence:** different categories don't share numbers.
  - **Locked codes:** a category's code can't change after first use.
  - **Status conflicts:** two simultaneous "mark sold" actions on one coral give exactly one success. Mark sold is refused while reserved.
  - **Undo:** an Owner's undo of an in-store sale keeps the ID, clears the sale fields and writes a reversing movement; Staff and Developer undo is refused.
  - **Permissions:** a Staff user changing a price is refused on the server.
  - **Photo upload refusals:**
    - wrong type;
    - too big;
    - an expired upload address;
    - an address issued to someone else;
    - an address for a different coral;
    - a file whose content isn't an image.
  - **Photo processing output:** every size exists, EXIF/GPS is gone, and the average colour of the output matches the original within a small tolerance (shows that colours aren't altered).
  - **History:** every status change writes one movement and one audit row.
- **Admin journeys (Playwright):**
  - on an iPad and a phone viewport, a new coral uploaded with a real shop photo from `public/photos/`, picking a species, saving as draft, publishing;
  - board tabs and search;
  - mark sold in store;
  - Staff can't change a price;
  - a reserved coral can't be marked sold.
- **Existing checks keep passing:** shopper journeys 41/41, contrast, security (now also: no photo is reachable signed-out).

## Part 2: counted products (built after the owner signs off Part 1)

- **Products list** (Deliverable 6 §3):
  - columns: photo, name, category, type, price or range, stock, status, updated;
  - filters: category, status, type, missing photos, low stock;
  - bulk publish, unpublish, archive and change category.
- **Product editor:**
  - basics: name, slug, category and sub-category, and brand for dry goods;
  - photos, including the "Representative photo" flag for fish and inverts;
  - sizes and options with price, auto-suggested SKU, stock and low-stock threshold;
  - care profile for livestock, description, highlights and specifications;
  - fulfilment: livestock flag, per-order limit, collection only;
  - visibility.
  - The inventory model (counted or unique) is locked after the first sale.
- **Brands** list.
- **A unique fish or invert listing:** Fish and Invertebrates categories get optional codes (FSH, INV), enabled when the owner first lists one.
- **Inventory:**
  - stock table: on hand, reserved, available, threshold, OK / low / out;
  - stock adjustments with a required reason (received delivery, in-store sale, damaged, livestock loss, count correction, return), quantity, note and reference;
  - "Receive stock" for several items at once;
  - a permanent movement history, per product and overall;
  - low-stock list and Overview item.
  - Adjustments can't take stock below zero or below what's reserved; the database already enforces this.
- **Tests:** concurrent adjustments never go negative; history is append-only; bulk actions respect permissions; journeys for adding a product with sizes and receiving stock.
- **Owner checkpoint** with screenshots, as for Part 1.

### Part 2 addendum (30 Nov 2026, developer: "Start part 2 and make sure all the issues you mentioned above are fixed")

- **Started before the owner's answer on Part 1,** at the developer's request. Anything the owner asks for on Part 1 is picked up afterwards.
- **First: the 17 issues left for later** (8 from the Part 1 review, 9 from the filters review), each fixed with a test. They're listed in the Part 2 plan. Some touch the shared filter table that Part 2 reuses.
- *(My call)* **The Excel-style table carries over.** The products list, the stock table and the movement history all get:
  - sortable columns, column filters and filter chips;
  - the phone Filters panel and **Export to Excel**.

  The developer asked for this on the coral list so the shop can do its own checks. A stock sheet is the same need for counted products, and the movement history export covers counted in-store sales for the till.
- The products list keeps the filters listed above (category, status, type, missing photos, low stock) as column or quick filters.
- *(My call)* **Stock count mode.** Besides the reasons listed above, "Count correction" lets staff type the number they counted. The app works out the change and records it as one adjustment, matching how the shop counts its tanks.
- *(My call)* **In-store sales of counted stock record the price paid** (default: the listed price × quantity), as coral sales do, so the history export can be matched against the till.
- *(My call)* **Opening stock.** A new size can be given an opening stock when it is created. This is recorded as a "Received" movement with the note "Opening stock"; after that, stock changes only through adjustments.
- *(My call)* **Staff and prices.** Staff may change a counted product's prices until it is first published, as for corals. After that, price changes need the Owner, or Staff with "change prices" turned on (`Product.firstPublishedAt`).
- *(My call)* **Changing the inventory model.** A product can change between counted and unique only while it has nothing that would be stranded: no sales, no stock on hand, and no unique pieces. After the first sale it is locked, as the design says.
- *(My call)* **History is append-only in the database.** A trigger refuses edits to movement rows, and refuses deleting counted-stock movements. Coral movements can still be deleted only when a never-published draft is discarded (Part 1's ruling).
- *(My call)* **Unique fish and inverts** reuse the coral flow and the Livestock board:
  - the Fish and Invertebrates categories accept a code (FSH, INV) on the Categories page;
  - unique species can sit under them;
  - the Livestock page's line reads "Unique corals and livestock. Each one is a single physical piece with its own ID."

## Non-goals (later phases)

- Storefront reading the database, category banners, storefront filters, SEO fields, and removing the "Tank" row (Phase 4).
- Cart, checkout and reservations, the background worker, and releasing stuck reservations (Phase 5).
- Orders, customers, reports, the low-stock email digest, and the Settings screen for Staff permissions (Phase 6).
- Cloudflare R2, the live server and real stock entry (Phase 7).
- Printed labels and QR codes, and rack or tank location (dropped).

## Anti-goals (a failure even if it works)

- Any change to a photo's colours, or any filter, overlay or "enhancement".
- A coral ID that is duplicated, reused, or changes after it is assigned.
- A Staff user doing something their role doesn't allow by calling the server directly (price changes, publishing when turned off, archiving).
- A photo or its location data reachable by someone who isn't signed in, or GPS left in any stored file.
- Any visible change to the approved storefront.
- Any new paid service.
- A screen that only works with a mouse or by dragging.

## Constraints

- Everything from Phase 2 carries over:
  - the stack;
  - exact version pins;
  - integer cents;
  - server-side permission checks with the guard test;
  - audit log on every change;
  - the Deep sea admin look;
  - tests on `*_test` databases only;
  - no AI-run `migrate reset`.
- `sharp` (already installed) does the image work.
- Phone and iPad Safari are first-class.

## Approaches considered

| Question | Options | Decision |
|---|---|---|
| Photos before a live server | (A) local folder now, R2 in Phase 7, same upload flow; (B) R2 plus background worker now (owner sets up Cloudflare storage first); (C) a local R2 stand-in (needs Docker, not available here) | **(A)**, my pick, accepted by the developer |
| Size | one build; two parts with owner screenshots after each | **Two parts**, chosen by the developer |
| Fish and inverts | counted stock; each animal unique | **Counted by default, unique optional**, my proposal, not objected to |
| Undoing a mistaken in-store sale or Lost | (A) confirmation plus Owner-only undo, same ID; (B) confirmation only | **(A)**, chosen by the developer |
| How the work is reviewed | (A) screenshots and recordings here, plus the admin journeys on Safari's engine in CI, real iPad in Phase 7; (B) a private test server now (running costs) | **(A)**, chosen by the developer |

## What's left to the builder

- Exact screen layouts within Deliverable 6 and the Deep sea look.
- The formatting syntax for descriptions, as long as only paragraphs, bold, lists and links come out, safely.
- How the local media folder is laid out, and the signing scheme for upload addresses (within the rules above).
- How the history is shown on the coral page.
- Seed changes: SFT replaces MUS, and sample mushroom corals become `CF-SFT-00xx` with the same numbers in the database. The prototype storefront still shows its own sample data until Phase 4.
