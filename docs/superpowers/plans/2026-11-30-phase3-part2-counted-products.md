# Phase 3 Part 2: counted products, stock, and the outstanding fixes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** First fix the 17 issues left for later in Part 1 and in the filter work. Then build the counted-products side of the catalogue: brands, products with sizes and photos, the products list with bulk actions, stock adjustments and counts, receiving stock, the movement history, low stock, and unique fish and inverts.

**Architecture:**
- **Same layers as Part 1:**
  - pure rules in `src/modules/*/` with unit tests;
  - services that take an explicit `Actor`, re-check `can`, use conditional updates and write `AuditLog` (and `InventoryMovement` for stock);
  - thin `"use server"` actions;
  - server-rendered pages that call `requirePermission`.
- **Lists:** every new list uses the shared Excel-style table. That means `src/modules/shared/table-query.ts`, `src/components/admin/table/` and `src/lib/xlsx.ts`, with filters in the page address, so the screen and the export share one query.
- **Stock:** changes are single `UPDATE … WHERE … RETURNING` statements, backed by the existing `InventoryItem_stock` CHECK, plus a new append-only trigger on movements.

**Tech Stack:** Next.js 16 App Router, React 19, Prisma 7 (+ hand-written SQL migration), PostgreSQL, zod 4, Radix (`radix-ui`), sharp, exceljs 4.4.0, Vitest, Playwright journeys (Chromium locally; WebKit in CI).

**Spec:** `docs/superpowers/specs/2026-11-30-phase3-catalogue-design.md`. Read §"Part 2: counted products" and §"Part 2 addendum". The filter table is from `docs/superpowers/specs/2026-11-30-livestock-filters-export-design.md`.

## Global Constraints

- Money is integer cents (SGD). Prices are never negative. Shown as `S$85.00`.
- Every admin page calls `requirePermission`. Every server action calls `requireActor()`, then a service that re-checks `can` and writes `AuditLog`. The guard test enforces this; API routes use `apiActor`.
- **Permissions:**
  - catalogue edits need `catalog.edit`;
  - publish and unpublish need `catalog.publish`;
  - archive needs `catalog.archive`;
  - price changes on a product that has been published (`firstPublishedAt` set) need `catalog.price`;
  - stock changes need `inventory.adjust`.
- **Stock:**
  - `onHand ≥ 0`, `reserved ≥ 0`, `reserved ≤ onHand` (the database already enforces this);
  - available = onHand − reserved;
  - **low** when `lowStockThreshold > 0` and available ≤ threshold; **out** when available = 0; otherwise OK.
- **Adjustment reasons → MovementType:**
  - Received delivery → `RECEIVED` (+);
  - In-store sale → `SALE_IN_STORE` (−; `amountCents` = price paid, default unit price × quantity);
  - Damaged → `DAMAGE` (−);
  - Livestock loss → `LIVESTOCK_LOSS` (−, livestock products only);
  - Count correction → `ADJUSTMENT` (± worked out from the counted number);
  - Return → `RETURN` (+).
  - A note is optional; a reference is optional; the quantity is a whole number ≥ 1 (a count is ≥ 0).
- **Movement history is append-only:** a database trigger refuses `UPDATE` on `InventoryMovement`, and `DELETE` of rows with `inventoryItemId` set.
- **Lists:** filters, sort and view live in the page address (formats: ranges `from~to`, lists `a,b`, Singapore days). Unknown values are ignored. Export = exactly the rows shown, `.xlsx`, with the About sheet, audited.
- **Look:** rev 4 Deep sea admin tokens, Hanken body, Newsreader page titles, gold primary buttons, `field` borders, square-cornered buttons, sentence case, plain copy, no badges for decoration, tap targets ≥ 44 px, iPad and phone first-class, nothing that needs a mouse or dragging. Prototype markers come off Products and Inventory once they're real.
- **Photos:** never recoloured or cropped; no EXIF or GPS; admin-only serving. Counted livestock products can flag a photo "Representative photo".
- No new paid services and no new dependencies. Prisma `migrate reset` is never run by the agent; migrations are generated with `prisma migrate diff … --script` and applied with `migrate deploy`.

## Review Focus

1. **Two staff adjust the same stock at once** (for example, two in-store sales of the last 1). Exactly one succeeds; the other gets "Only 0 available." and the history has one row. Pinned in Task 7.
2. **A count entered while a customer has items reserved.** Counting 2 when 3 are reserved is refused with a plain message, not a database error. Pinned in Task 7.
3. **Bulk actions on a mixed selection.** For example, Staff with publishing off select 5 products, 2 of them archived. Nothing changes without permission. Otherwise each product either changes or is reported as skipped, with the reason, and nothing half-applies. Pinned in Task 6.
4. **A size that is deleted or renamed after it has sales or stock.** Sizes with history are archived, never deleted. SKUs stay unique and never change once used. Pinned in Task 4.
5. **The address of a products or stock list typed by hand, or a product deleted under a filter.** The page renders; the export matches the screen. Pinned in Tasks 6 and 8 (shared parser tests).

---

## Part A: the outstanding fixes

### Task 1: The shared table and the coral list (the 9 issues from the filters review)

**Files:**
- Modify:
  - `src/components/admin/table/{types.ts,ColumnMenu.tsx,FilterPanel.tsx,FilterChips.tsx,SortMenu.tsx}`
  - `src/modules/shared/table-query.ts`
  - `src/modules/livestock/{list-query.ts,service.ts,export.ts}`
  - `src/app/api/livestock/export/route.ts`
  - `src/app/admin/(app)/livestock/page.tsx`
- Test:
  - `tests/unit/list-query.test.ts`
  - `tests/integration/{livestock-list,livestock-export}.test.ts`
  - `tests/e2e/livestock-journeys.cjs`

**Interfaces:**
- Produces:
  - `type TableState = { values: Record<string, string>; sort?: { key: string; dir: "asc" | "desc" } }`. These are the server's canonical, checked values, built from `coralQueryToParams(query)`.
  - `ColumnMenu`, `FilterPanel` and `SortMenu` take `state: TableState` and stop reading `useSearchParams` for what is applied. Navigation still keeps other params.
  - `TableColumn.sortWords?: { asc: string; desc: string }`.
  - `listCorals(actor, query, opts?: { details?: boolean })`. With `details`, each item also has `sizeNote`, `notes`, `unavailableReason`, `soldBy` and `orderNumber`, all from one `findMany` (includes). The export uses only this.
  - `firstParams(sp: URLSearchParams): SearchParams` in `table-query.ts` takes the first value of each param.

The nine fixes, one test each:
1. **"Filtered" only when the server applied a filter.** A header doesn't show the dot, and the Filters count doesn't count, for a value the server ignored.
   - Journey `"A filter the server ignores doesn't mark the column"`: `price=abc` gives no dot (`getByRole("button",{name:"Price",exact:true})` exists) and "Filters" without a count.
2. **The Status sort is labelled "workflow order".** The words are "Draft first" / "Unavailable first".
   - Unit `"a column can name its own sort words"` on `sortOptions`.
3. **Days listed stops at the sale for sold corals.** This applies to the shown value, the sheet, the `days` filter and the `days` sort.
   - The filter uses a raw `SELECT id …` with `floor(extract(epoch from (CASE WHEN status='SOLD' THEN "soldAt" ELSE now() END - "publishedAt"))/86400)`, fed in as `id IN (…)`. The sort re-sorts in memory, like category.
   - Integration `"days listed stops counting when a coral is sold"`: published 10 days ago and sold 4 days ago gives `daysListed` 6, is in `days 6~6`, and sorts by 6.
4. **The export reads everything in one query** (`details`).
   - Integration `"the export reads one list"`: spy that `exportCorals` calls `prisma.specimen.findMany` once. Use `vi.spyOn` on the shared client.
5. **Category descendants come from the tree** already loaded by `coralTree()`, with no extra queries.
   - Integration `"a category filter costs no extra category queries"`: spy that `category.findMany` is called once per `listCorals`.
6. **The route reads repeated params like the page** (the first value).
   - Integration `"repeated params: the export and the page agree"`: `?status=SOLD&status=AVAILABLE` exports only Sold.
7. **Tap targets ≥ 44 px:** chip remove buttons (`size-11` hit area) and header menu triggers (`h-11`).
   - Journey `"Filter controls are at least 44 px to tap"`: bounding boxes on iPad for a chip's remove button and a header trigger.
8. **Clear all means the same everywhere:** both clear every filter and the search, and keep the view and the status tab.
   - Journey `"Clear all in the phone panel also clears the search"`.
9. **A range entered high to low is swapped** (`parseMoneyRange("200~50")` → `{from:5000,to:20000}`; the same for int and day ranges).
   - Unit `"a range entered back to front is swapped"`.

- [ ] **Step 1:** Write the tests above. Run unit and integration, and the livestock journeys against a fresh build. Expected: the new tests FAIL, the old ones pass.
- [ ] **Step 2:** Implement the nine fixes.
- [ ] **Step 3:** Run unit, integration, build, and the livestock and admin journeys. Expected: all PASS.
- [ ] **Step 4:** Commit `Filters: canonical state, workflow sort, days to sale, one-query export, 44 px targets, swapped ranges`.

### Task 2: Part 1 robustness (the 8 issues from the Part 1 review)

**Files:**
- Modify:
  - `src/modules/catalog/categories.ts`
  - `src/modules/livestock/service.ts`
  - `src/modules/media/{uploads.ts,process.ts}`
  - `src/app/api/uploads/route.ts`, `src/app/api/uploads/[token]/route.ts`
  - `src/modules/auth/session.ts` (`sameOrigin`)
- Test: `tests/integration/{catalog,livestock,media}.test.ts`

**Interfaces:**
- Produces:
  - `sameOrigin(req: Request): boolean`: true only when the `Origin` header equals the configured site origin (`env.BETTER_AUTH_URL`'s origin).
  - `MAX_WAITING_UPLOADS = 40`
  - `FLATTEN_BACKGROUND = "#0A1733"` (the shop background), exported from `process.ts`.

The eight fixes, one test each:
1. **`setCategoryCode` and coral creation can't interleave.** Both lock the coded category row (`SELECT … FOR UPDATE` in `setCategoryCode`; `FOR SHARE` in `codeForSpecies`).
   - Integration `"changing a code while a coral is created: the coral's ID uses the code the category ends with, or the change is refused"`: 20 rounds of `Promise.all([setCategoryCode, createCoral])` on a fresh coded category. The invariant: no coral has a prefix that differs from its category's final code unless the change was refused.
   - If this can't be made to fail before the fix, ledger it as a ruling: concurrency coverage only.
2. **Photo changes on one coral are serialised** (`FOR UPDATE` on the specimen row in `addCoralPhotos`, `deleteCoralPhoto`, `reorderCoralPhotos` and the publish path).
   - Integration `"two deletes of the last two photos of a live coral leave one photo"` and `"adding photos twice at once never passes 8, and exactly one photo is main"`.
3. **The upload purge can't delete an attached photo's files.**
   - Purge with `DELETE … WHERE createdAt < cutoff AND status IN ('WAITING','READY') RETURNING "keyBase"`, then delete only those files.
   - Integration `"a purge racing an attach never leaves an attached photo without files"`.
4. **A save with no changes writes nothing** for `updateCoral` and `updateSpecies`: no audit row, still `{ ok: true }`.
   - Integration `"saving without changes writes no history"`.
5. **A Display P3 photo is converted with its profile.** Build a P3-tagged patch with sharp (`withIccProfile("p3")`), process it, and compare the 400 px JPEG's mean colour with the sRGB values computed from the P3 → sRGB matrix in the test (tolerance 3).
   - Integration `"a Display P3 photo keeps its colour in sRGB"`.
   - It may pass at once, since this adds coverage. If so, ledger it.
6. **At most 40 uploads waiting per user.** `createUploadSlot` refuses the 41st waiting or ready upload: "You have 40 photos waiting. Add them to a coral or wait a day before uploading more."
   - Integration `"a user can have at most 40 photos waiting"`.
7. **Origin check on the upload routes.** POST `/api/uploads` and PUT `/api/uploads/<token>` answer 403 `{ ok:false, error:"Refresh the page and try again." }` unless `sameOrigin(req)`. Existing route tests send the site's `Origin`.
   - Integration `"uploads from another site are refused"`.
8. **Transparent PNGs:** the JPEG copies and `full.jpg` are flattened onto `#0A1733`; WebP keeps transparency.
   - Integration `"a transparent PNG gets the shop background in JPEG and keeps transparency in WebP"`: a pixel in the transparent area of `400.jpg` is within 3 of (10, 23, 51), and `400.webp` has an alpha channel.

- [ ] **Step 1:** Write the tests above and run them. Expected: 2, 3 (if the race can be shown), 4, 6, 7 and 8 FAIL; 1 and 5 may pass (ledger it).
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run unit, integration, build, the livestock and admin journeys, and `check:security`. Expected: PASS.
- [ ] **Step 4:** Commit `Part 1 robustness: row locks, safe purge, no-op saves, P3 and PNG photos, upload cap and origin check`.

## Part B: counted products

### Task 3: Schema for Part 2

**Files:**
- Modify: `prisma/schema.prisma` (`Product.firstPublishedAt DateTime?`)
- Create: migration `*_catalogue_part2` (generated diff, plus hand-written SQL below)
- Modify: `prisma/seed.ts` (`firstPublishedAt = publishedAt` for published products)
- Test: `tests/integration/constraints.test.ts`

**Hand-written SQL:**
- the function `inventory_movement_append_only()` and the trigger `InventoryMovement_append_only` (`BEFORE UPDATE OR DELETE … FOR EACH ROW`):
  - it raises `'inventory history is append-only'` on any UPDATE;
  - it raises the same on DELETE when `OLD."inventoryItemId" IS NOT NULL`;
- the CHECK `ProductVariant_compare_at`: `"compareAtPriceCents" IS NULL OR "compareAtPriceCents" >= 0`;
- the CHECK `InventoryItem_threshold`: `"lowStockThreshold" >= 0`.

- [ ] **Step 1:** Write the tests in `constraints.test.ts`:
  - `"stock history can't be edited"` (update → throws `/append-only/`);
  - `"counted-stock history can't be deleted"` (throws);
  - `"a never-published coral draft's own movements can still be removed"` (the Part 1 discard still works);
  - `"thresholds and compare-at prices aren't negative"`.
  - Run them. Expected: FAIL.
- [ ] **Step 2:** Generate the migration with `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`, append the SQL, apply with `migrate deploy` on dev and test, and update the seed.
- [ ] **Step 3:** Run the integration suite. Expected: PASS (the seed test as well).
- [ ] **Step 4:** Commit `Schema: product first-published date, append-only stock history`.

### Task 4: Brands and the products service

**Files:**
- Create:
  - `src/modules/catalog/products.ts` (service)
  - `src/modules/catalog/sku.ts` (pure)
  - `src/modules/catalog/brands.ts`
  - `src/modules/media/attach.ts` (shared photo attach, moved from the livestock service)
- Modify: `src/modules/catalog/actions.ts`, `src/modules/livestock/service.ts` (use `attach.ts`)
- Test:
  - `tests/unit/sku.test.ts`
  - `tests/integration/products.test.ts`
  - `tests/integration/brands.test.ts`

**Interfaces:**
- Produces:
  - `suggestSku(productName: string, variantName: string, taken: Set<string>): string`
    - Built from the first three letters of up to three words of the product name, plus the variant's first word, upper case, joined by `-`. Example: "Ocellaris Clownfish" + "Small" → `OCE-CLO-SMA`.
    - On a clash, add `-2`, `-3`… At most 40 characters.
  - `listBrands`, `createBrand({name})`, `renameBrand({id,name})`. Names are unique (case-insensitive) and slugs come from names. A brand can be deleted only if no product uses it ("This brand is used by N products.").
  - `type VariantInput = { id?: string; name: string; sku?: string; priceCents: number; compareAtPriceCents?: number | null; lowStockThreshold: number; openingStock?: number; archived?: boolean }`
  - `createProduct(actor, { categoryId, name, brandId?, isLivestock, inventoryModel: "QUANTITY", maxPerOrder?, collectionOnly, careProfile?, description?, highlights: string[], specs: {label,value}[], variants: VariantInput[] (1–20), uploadIds: string[], representative?: string[] }): Result<{ id }>`
    - New products are drafts.
    - The opening stock writes a `RECEIVED` movement with reason "Opening stock".
  - `updateProduct(actor, { id, ...same fields, variants })`:
    - a variant with sales, stock on hand or movements can't be deleted, only archived ("This size has history, so it is archived instead.");
    - an SKU can't change once the variant has movements or order lines ("This SKU is in use and can't change.");
    - a price change on a product with `firstPublishedAt` set needs `catalog.price` ("Ask the Owner to change prices.");
    - a save with no changes writes nothing.
  - `setInventoryModel(actor, { id, model })`: allowed only with no order lines, no stock on hand, no specimens and no sales movements ("This product has sales or stock, so its type is locked.").
  - `publishProduct` / `unpublishProduct` / `archiveProduct` / `restoreProduct (to DRAFT)`:
    - publishing needs `catalog.publish`, at least one photo, and at least one active size;
    - the first publish sets `firstPublishedAt`.
  - Product photos: `addProductPhotos`, `reorderProductPhotos`, `setProductPhotoAltText`, `setRepresentative({imageId, on})` (livestock products only), `deleteProductPhoto`. Each takes a row lock on the product, as in Task 2.
  - `getProduct(actor, id)` returns the product with variants, stock, photos and history (AuditLog `entityType: "product"`).
  - All of these write `AuditLog` (`entityType: "product"` or `"brand"`).
- Product descriptions reuse `parseDescription`. The care profile reuses `CARE_OPTIONS` from `species.ts`.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** `"SKUs are built from the name and size"`, `"a clash gets a number"`, `"SKUs are at most 40 characters"`.
  - **Integration:**
    - `"a product with two sizes and opening stock creates variants, stock and one movement each"`;
    - `"a size with history is archived, not deleted"`;
    - `"an SKU in use can't change"`;
    - `"staff can change prices until first publish, not after"`;
    - `"publishing needs a photo and an active size"`;
    - `"the type is locked after the first sale"`;
    - `"brands: unique names, rename, refuse deleting a used brand"`;
    - `"saving without changes writes no history"`;
    - `"every change writes one audit row"`;
    - `"a disabled user is refused"`;
    - `"the representative-photo flag is for livestock products only"`.
- [ ] **Step 2:** Implement. Move `attachPhotos` into `src/modules/media/attach.ts` as `attachUploads(tx, actor, owner: { specimenId: string } | { productId: string }, ids, existing, altBase)`, and make the livestock service use it.
- [ ] **Step 3:** Run unit and integration. Expected: PASS, including every Part 1 test.
- [ ] **Step 4:** Commit `Products and brands service`.

### Task 5: The product editor and the brands page

**Files:**
- Create:
  - `src/app/admin/(app)/products/new/page.tsx`
  - `src/app/admin/(app)/products/[id]/page.tsx`
  - `src/app/admin/(app)/products/ProductForm.tsx` (client)
  - `src/app/admin/(app)/products/VariantRows.tsx` (client)
  - `src/app/admin/(app)/brands/page.tsx`
  - `src/app/admin/(app)/brands/BrandList.tsx`
- Modify:
  - `src/components/admin/AdminShell.tsx` (nav: Brands under Products, permission `catalog.edit`)
  - `src/app/admin/(app)/[section]/page.tsx` (remove `products` and `inventory`)
- Test: `tests/e2e/products-journeys.cjs` (new). CI: add it to `.github/workflows/ci.yml` next to the livestock journeys (Chromium and WebKit).

**The editor**, one page with sections in this order:
- **Basics:** name, category (all categories except Corals, as an indented select), brand (select plus "New brand" in a dialog), livestock flag (defaults from the category).
- **Photos:** `PhotoPicker`; reorder with buttons; alt text; "Representative photo" toggle for livestock.
- **Sizes and options:** one row per size with name, SKU (suggested and editable until used), price, compare-at price, low-stock threshold, and opening stock (new sizes only). "Add size", and "Archive" (or "Remove" when the size has no history).
- **Care** (livestock only), using the species care fields.
- **Description, highlights and specifications.**
- **Fulfilment:** per-order limit, collection only.
- **Visibility:** status, plus Publish / Unpublish / Archive buttons as permissions allow.
- **History.**

Price fields are disabled with "Ask the Owner to change prices." where the server would refuse.

- [ ] **Step 1:** Write the journeys and run them against a fresh build. Expected: FAIL.
  - `"Staff add a counted product with two sizes and opening stock on iPad"`: on the stock page, the product's two sizes show their opening stock.
  - `"Owner publishes it; staff can't then change its price"`.
  - `"A size with stock is archived, not removed"`.
  - `"Brands: add and rename"`.
  - `"No sideways scrolling on a phone for the editor"`.
  - `"No JavaScript errors"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run all the journeys. Expected: PASS.
- [ ] **Step 4:** Commit `Product editor and brands`.

### Task 6: The products list and bulk actions

**Files:**
- Create:
  - `src/modules/catalog/product-query.ts` (parser, like `list-query.ts`)
  - `src/modules/catalog/product-export.ts`
  - `src/app/api/products/export/route.ts`
  - `src/app/admin/(app)/products/page.tsx`
  - `src/app/admin/(app)/products/BulkBar.tsx` (client)
- Modify: `src/modules/catalog/products.ts` (`listProducts`, `bulkProducts`)
- Test:
  - `tests/unit/product-query.test.ts`
  - `tests/integration/products-list.test.ts`
  - `tests/e2e/products-journeys.cjs`

**Interfaces:**
- **`ProductQuery` params:**
  - `status` (DRAFT, PUBLISHED, ARCHIVED; the page defaults to DRAFT and PUBLISHED through a redirect, as Livestock does);
  - `q`; `cat` (a tree over every category; a parent includes its children);
  - `type` (`QUANTITY,SPECIMEN`); `brand`;
  - `price` (the range of a product's lowest active size price);
  - `stock` (`low,out,ok`); `photos=missing`; `updated` (days);
  - `sort` from `name, category, type, price, stock, status, updated`, plus `dir` and `view`.
- **Columns:** photo, name, category, type (Counted / Unique), price or range, stock (total available, with low/out), status, updated. Unique products show "—" for stock and link to their pieces on the Livestock board.
- **`bulkProducts(actor, { ids: string[] (1–200), action: "publish" | "unpublish" | "archive" | "restore" | "move", categoryId? })`** returns `{ changed: string[]; skipped: { id, name, reason }[] }`.
  - The permission is checked first for the whole action; nothing changes without it.
  - Each product then changes or is skipped with a reason: "No photo", "No active size", "Already published", "Archived", or "Unique products can't move to a non-livestock category".
  - One transaction per product, so one failure doesn't undo the others. One audit row per changed product.
- **Export:** columns Name, Category, Sub-category, Brand, Type, Status, Lowest price, Highest price, Sizes, Available, Reserved, On hand, Low/out, Photos, Updated.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** parser cases, as in the coral tests (hostile address, round trip, swapped ranges).
  - **Integration:**
    - each filter and each sort;
    - `"low and out follow the threshold rule"`;
    - `"bulk publish skips products without photos and says why"`;
    - `"bulk actions need the action's permission for the whole selection"`;
    - `"bulk move refuses unique products to non-livestock categories"`;
    - `"the export matches the list"`.
  - **Journeys:**
    - `"Filter products by low stock and category, then export"`;
    - `"Select three products and publish; the one without a photo is reported"`;
    - `"Phone: the Filters panel and bulk bar fit"`.
- [ ] **Step 2:** Implement. The list shows a selection checkbox per row and a sticky bulk bar ("3 selected · Publish · Unpublish · Archive · Move to…").
- [ ] **Step 3:** Run all tests and journeys. Expected: PASS.
- [ ] **Step 4:** Commit `Products list: filters, sort, export and bulk actions`.

### Task 7: The stock service

**Files:**
- Create:
  - `src/modules/inventory/stock.ts` (pure: `stockState`, `ADJUST_REASONS`)
  - `src/modules/inventory/service.ts`
  - `src/modules/inventory/actions.ts`
  - `src/modules/inventory/query.ts` (stock list and history parsers)
- Test:
  - `tests/unit/stock.test.ts`
  - `tests/integration/inventory.test.ts`

**Interfaces:**
- Produces:
  - `stockState({ onHand, reserved, lowStockThreshold }): "ok" | "low" | "out"` (Global Constraints rule).
  - `ADJUST_REASONS`, mapping reason → `{ type: MovementType; sign: 1 | -1 | 0; label: string; livestockOnly?: boolean }`. Sign 0 is a count.
  - `adjustStock(actor, { inventoryItemId, reason, quantity, note?, reference?, pricePaidCents? }): Result<{ onHand: number }>`
    - One `UPDATE "InventoryItem" SET "onHand" = "onHand" + $d WHERE id = $id AND "onHand" + $d >= "reserved" RETURNING "onHand"`.
    - No row back means: "Only N available." (N is read after).
    - Then one movement (`onHandAfter`, `amountCents` for in-store sales) and one audit row, in the same transaction.
  - `countStock(actor, { inventoryItemId, counted: number, note? })`:
    - sets onHand to `counted` when `counted ≥ reserved`;
    - otherwise refuses: "3 are in customers' checkouts, so the count can't be below 3.";
    - writes `ADJUSTMENT` with delta = counted − before, or nothing when they're equal ("No change: the count matches.").
  - `receiveStock(actor, { lines: { inventoryItemId, quantity }[] (1–100), reference?, note? })`: all lines in one transaction; one `RECEIVED` movement each.
  - `setThreshold(actor, { inventoryItemId, lowStockThreshold })`
  - `listStock(actor, StockQuery)` returns rows of variant + product + onHand / reserved / available / threshold / state, plus facets.
  - `listMovements(actor, MovementQuery)`, with filters: product, type, user, day range, reference; newest first.
  - `stockExport` / `movementsExport`, through the shared writer.
  - `lowStockSummary(actor): { low: number; out: number; items: { name, size, available }[] (first 5) }`
- **Permission:** `inventory.adjust` for every write; listing needs `inventory.adjust` too, as the nav does.

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Unit:** `stockState` boundaries; reason table signs.
  - **Integration:**
    - `"two in-store sales of the last one: exactly one succeeds, one movement"` (Review Focus 1);
    - `"twenty concurrent adjustments never go below zero or below reserved"`;
    - `"a count below what's reserved is refused in plain words"` (Review Focus 2);
    - `"a count records the difference as one adjustment; an equal count records nothing"`;
    - `"receive stock adds every line in one go, or none"` (one bad line fails the whole receipt);
    - `"in-store sale records the price paid, default price × quantity"`;
    - `"livestock loss is only for livestock products"`;
    - `"history can't be edited or deleted"` (through Prisma: throws);
    - `"stock list filters: low, out, category, product; export matches"`;
    - `"movement list filters by type, user, day range; export matches"`;
    - `"staff without inventory.adjust are refused"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run the integration suite. Expected: PASS.
- [ ] **Step 4:** Commit `Stock service: adjustments, counts, receiving, history`.

### Task 8: The inventory screens and the Overview low-stock item

**Files:**
- Create:
  - `src/app/admin/(app)/inventory/page.tsx` (stock table)
  - `src/app/admin/(app)/inventory/AdjustDialog.tsx`
  - `src/app/admin/(app)/inventory/receive/{page.tsx,ReceiveForm.tsx}`
  - `src/app/admin/(app)/inventory/history/page.tsx`
  - `src/app/api/inventory/export/route.ts` (`?sheet=stock|history`)
- Modify:
  - `src/app/admin/(app)/products/[id]/page.tsx` (per-product stock and history)
  - `src/app/admin/(app)/page.tsx` (the low-stock line reads `lowStockSummary`)
- Test: `tests/e2e/products-journeys.cjs`

**Screens:**
- **Stock table:** product, size, SKU, on hand, reserved, available, threshold, state (OK / Low / Out, as words with colour). The shared table supplies filters, sort, export and the phone panel. Each row has **Adjust** (dialog: reason, quantity or counted number, price paid for a sale, note, reference; the result shows the new on-hand) and **History**. Quick filters "Low" and "Out" are chips.
- **Receive stock:** search and add sizes, enter quantities, then one reference (e.g. a supplier invoice) and **Receive**. It works one-handed on a phone.
- **History:** every movement, newest first, with date and time, product and size, change (+/−), on hand after, reason, price paid, reference, who and note. Filters and export come from the shared table; the export is the till sheet for counted items.
- **Overview:** "N low-stock products" becomes the real count with the first names, linking to the stock table filtered to Low.

- [ ] **Step 1:** Write the journeys and run them. Expected: FAIL.
  - `"Count a size on iPad: type the counted number, see the new on-hand and one history row"`;
  - `"Record an in-store sale of 2 with the price paid"`;
  - `"Receive a delivery of three sizes with one reference"`;
  - `"A sale bigger than what's available is refused in words"`;
  - `"History filtered to in-store sales this week, then exported; the sheet matches"`;
  - `"Overview shows the low-stock count and links to it"`;
  - `"Phone: adjust and receive without sideways scrolling"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run every journey and the full suites. Expected: PASS.
- [ ] **Step 4:** Commit `Inventory screens: stock, adjust, count, receive, history, low stock`.

### Task 9: Unique fish and inverts

**Files:**
- Modify:
  - `src/modules/catalog/categories.ts`: categories directly under Marine life (Fish, Invertebrates) may take a code. The message becomes "Only coral, fish and invertebrate categories have an ID code."
  - `src/modules/catalog/species.ts` (`coralCategoryPath` → `uniqueCategoryPath`): unique species may sit under a coded Fish or Invertebrates category.
  - `src/modules/livestock/service.ts` (`coralTree` covers both groups);
  - `src/app/admin/(app)/livestock/page.tsx` (subtitle);
  - `src/app/admin/(app)/categories/CategoryTree.tsx` (code controls for those two);
  - `src/app/admin/(app)/species/SpeciesForm.tsx` (category options).
- Test:
  - `tests/integration/{catalog,livestock-list}.test.ts`
  - `tests/e2e/livestock-journeys.cjs`

**Rules:**
- The codes are chosen by the Owner or Staff when first needed, with the same three-letter rule; FSH and INV are suggested in the field's placeholder.
- A species under a category without a code can't get unique pieces: "Give Fish an ID code on the Categories page first."
- The Livestock category filter shows Corals and Marine life as two top groups.
- The Livestock page's line reads "Unique corals and livestock. Each one is a single physical piece with its own ID."

- [ ] **Step 1:** Write the tests and run them. Expected: FAIL.
  - **Integration:**
    - `"Fish takes the code FSH; a unique fish species gets CF-FSH-0001"`;
    - `"a fish species without a coded category can't get unique pieces"`;
    - `"Equipment can't take a code"`;
    - `"the livestock category filter includes Marine life"`.
  - **Journey:** `"Owner gives Fish a code and lists a unique fish"`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run the suites and journeys. Expected: PASS.
- [ ] **Step 4:** Commit `Unique fish and invertebrates`.

### Task 10: Owner screenshots and docs

**Files:**
- Create: `tests/e2e/phase3-part2-screenshots.cjs`. For desktop, iPad and phone, it shoots:
  - the products list (filtered, with the bulk bar);
  - the product editor (sizes and photos);
  - the stock table (Low);
  - the adjust dialog (count);
  - receive stock;
  - history (in-store sales);
  - the Overview low-stock line;
  - the Categories page with FSH.
  - It also records an iPad video of receiving a delivery and counting a size.
- Modify:
  - `docs/HANDOVER.md` (item 9: Part 2; next steps);
  - `CLAUDE.md` (current stage; new commands; where things live);
  - `README.md` if it lists the journeys.

- [ ] **Step 1:** Run the screenshot script into `docs/design/phase3-part2/`, then look at every image. Fix anything broken; any fix gets a test first.
- [ ] **Step 2:** Update the docs.
- [ ] **Step 3:** Run every check once more: lint, format, typecheck, unit, integration, build, `check:security`, contrast, and all journeys. Then commit, push and confirm CI is green.
