# Livestock filters, sorting and Excel export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Livestock page gets a category filter, sorting by any column, Excel-style column filters and an Excel export of exactly the rows shown.

**Architecture:** Filters and sort are read from the page address by one checked parser (`parseCoralQuery`). The livestock service turns the checked query into one Prisma `where`/`orderBy`. The page and the export route both call the service, so the sheet always matches the screen. Generic pieces (range/list/sort parsing, the header menu, filter editors, chips, the phone panel, the sheet writer) are shared, so Part 2's counted products can reuse them.

**Tech Stack:** Next.js 16 App Router (server components and route handlers), Prisma 7, zod 4, Radix Popover from the existing `radix-ui` package, exceljs 4.4.0 (new, MIT, server only), Vitest, Playwright journeys.

**Spec:** `docs/superpowers/specs/2026-11-30-livestock-filters-export-design.md`

## Global Constraints

- Filters, sort and view live in the page address. The export reads the same address; its rows and order equal the table's.
- The status tabs stay. A tab is a single status tick; the Status column filter allows several.
- One column sorted at a time. Default: newest listed first (`publishedAt desc nulls last, createdAt desc`, as now).
- A top category includes its sub-categories (coral categories go at most three levels deep).
- Unknown or malformed filter values are ignored, never passed into a query, never an error page.
- Dates are Singapore days (`Asia/Singapore`, UTC+8, no daylight saving). "Sold 30 Nov" means 30 Nov 00:00 to 23:59:59.999 Singapore time.
- Money in the address is S$ (e.g. `85.50`); in the database it is integer cents.
- Export: `.xlsx` named `coral-fanatics-corals-YYYY-MM-DD.xlsx` (Singapore date). Columns, in this order: ID, Category, Sub-category, Species, Scientific name, Size, Status, Reason, Listed price, Listed, Days listed, Sold, Sold where, Price paid, Marked sold by, Order, Notes. No photo column. Prices are numbers formatted `"S$"#,##0.00`. Dates are real Excel dates in Singapore wall-clock time (Listed: date; Sold: date and time). Text is always written as text. Header row frozen; Excel's filter buttons switched on. A second sheet, "About this export", records who exported it, when, the filters and sort, and the row count.
- Export permission: `livestock.status`. The route uses `apiActor` and answers 404 when refused, like `/api/media`. Each export writes one audit row: action `coral.exported`, entityType `coral`, entityId `export`, after `{ filters, rows }`.
- Phone (below Tailwind `md`, 768 px): no header dropdowns; a **Filters** button opens one panel holding every filter and the sort. iPad portrait (834 px) gets the header dropdowns.
- Admin look: rev 4 Deep sea tokens, Hanken body, gold primary buttons, `field` borders, components from `src/components/ui/`. Plain copy, sentence case.
- No new paid services. exceljs is imported only from server code (`import "server-only"`); `npm run check:security` must still pass.

## Review Focus

1. **A sale late in the evening, Singapore time.** A coral sold at 23:30 on 30 Nov (15:30 UTC) is in "Sold 30 Nov–30 Nov" and not in "1 Dec–1 Dec". Its Sold cell in Excel reads 30 Nov 23:30. Pinned in Task 2 and Task 3.
2. **Hostile or broken addresses.** `price=abc`, `sort=password`, `dir=sideways`, `status=BOGUS`, `cat=<id that doesn't exist>`, `listed=2026-13-45~`, or a 500-item list: the page renders and these are ignored. Pinned in Task 1 (parser) and Task 2 (service with an unknown id).
3. **Notes and names that look like formulas.** A note `=HYPERLINK("http://x")` or `+65 9123` stays text in the sheet; IDs stay text. Pinned in Task 3.
4. **Tab counts under a category filter.** With SPS chosen, each tab's count counts SPS corals only, and choosing a tab keeps the category. Pinned in Task 2 (counts) and Task 4 (journey).
5. **A parent and its child both ticked, or a species moved to another category.** No duplicate rows. The filter follows the species' current category, while the coral's ID keeps its old code. Pinned in Task 2.

---

### Task 1: Read filters and sort from the address

**Files:**
- Create: `src/modules/shared/table-query.ts` (generic, no Prisma)
- Create: `src/modules/livestock/list-query.ts`
- Test: `tests/unit/list-query.test.ts`

**Interfaces:**
- Produces (shared):
  - `type Range<T> = { from?: T; to?: T }`
  - `parseMoneyRange(s?: string): Range<number> | undefined`: `"50~200.5"` → `{from: 5000, to: 20050}` (cents). Either side may be empty. Negative or non-numeric sides are dropped; if both are dropped → `undefined`.
  - `parseIntRange(s?: string): Range<number> | undefined`: whole numbers ≥ 0.
  - `parseDayRange(s?: string): Range<Date> | undefined`: `"2026-11-01~2026-11-30"` → `from` is Singapore midnight of the first day, `to` is the instant before Singapore midnight after the last day. Invalid calendar dates are dropped.
  - `parseList(s: string | undefined, ok: (v: string) => boolean, max = 100): string[] | undefined`: comma-separated, trimmed, de-duplicated, filtered by `ok`, at most `max` entries. Empty → `undefined`.
  - `parseSort<K extends string>(sort: string | undefined, dir: string | undefined, keys: readonly K[]): { key: K; dir: "asc" | "desc" } | undefined`
  - `formatRange(r: Range<number> | Range<Date> | undefined, kind: "money" | "int" | "day"): string`: the address form, for building links.
  - `type SearchParams = Record<string, string | string[] | undefined>`. A repeated param uses its first value.
- Produces (livestock):
  - `CORAL_SORTS = ["id", "category", "species", "price", "status", "listed", "days", "sold", "paid"] as const`
  - `type CoralQuery = { status?: SpecimenStatus[]; q?: string; id?: string; categoryIds?: string[]; speciesIds?: string[]; price?: Range<number>; paid?: Range<number>; listed?: Range<Date>; sold?: Range<Date>; days?: Range<number>; sort?: { key: (typeof CORAL_SORTS)[number]; dir: "asc" | "desc" }; view: "board" | "table" }`
  - `parseCoralQuery(sp: SearchParams): CoralQuery`. Params:
    - `status`: comma list of statuses; `ALL` or none means all statuses. The page still defaults a bare `/admin/livestock` to AVAILABLE, as now.
    - `q`; `id` (ID contains text, at most 40 characters);
    - `cat` and `species`: id lists; each id must match `/^[a-z0-9]{20,40}$/i` (ids are cuid2);
    - `price` and `paid`: money ranges; `listed` and `sold`: day ranges; `days`: int range;
    - `sort` and `dir`; `view`.
  - `coralQueryToParams(q: CoralQuery): URLSearchParams`: the inverse; drops empty values. `view=board` is omitted.

- [ ] **Step 1: Write the failing tests** in `tests/unit/list-query.test.ts`:
  - `"money ranges are read in dollars and kept in cents"`: `parseMoneyRange("50~200.5")` → `{from:5000,to:20050}`; `"~80"` → `{to:8000}`; `"abc~-3"` → `undefined`.
  - `"a Singapore day runs midnight to midnight, Singapore time"`: `parseDayRange("2026-11-30~2026-11-30")` → `from` is `2026-11-29T16:00:00.000Z` and `to` is `2026-11-30T15:59:59.999Z`; `"2026-13-45~"` → `undefined`.
  - `"lists are trimmed, de-duplicated, checked and capped"`: `parseList(" a,b,a ,", ok)` → `["a","b"]`; 500 entries → 100.
  - `"unknown sort keys and directions are ignored"`: `parseSort("password","asc",CORAL_SORTS)` → `undefined`; `parseSort("price","sideways",CORAL_SORTS)` → `{key:"price",dir:"asc"}`.
  - `"a hostile address gives an empty query, not an error"`: `parseCoralQuery({status:"BOGUS",price:"abc",sort:"password",cat:"'; drop table",listed:"x"})` → `{ view: "board" }`.
  - `"the address round-trips"`: a full query → `coralQueryToParams` → `parseCoralQuery` equals the original.
  - `"status lists and ALL"`: `{status:"SOLD,AVAILABLE"}` → `["SOLD","AVAILABLE"]`; `{status:"ALL"}` → `status` is undefined.
- [ ] **Step 2: Run them to see them fail.** Run: `npx vitest run tests/unit/list-query.test.ts`. Expected: FAIL (modules don't exist).
- [ ] **Step 3: Implement** both files. Singapore day boundaries use a fixed +8 h offset (no daylight saving); validate the calendar date by round-tripping through `Date.UTC`.
- [ ] **Step 4: Run them to see them pass.** Run: `npx vitest run tests/unit/list-query.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `Livestock list: read filters and sort from the address`.

### Task 2: The service filters, sorts and counts

**Files:**
- Modify: `src/modules/livestock/service.ts` (`listCorals`, `CoralListItem`)
- Modify: `src/app/admin/(app)/livestock/page.tsx` (only the call: `listCorals(actor, parseCoralQuery(sp))`, keeping the AVAILABLE default)
- Test: `tests/integration/livestock-list.test.ts` (new); update the existing board test in `tests/integration/livestock.test.ts` to pass `status: ["RESERVED"]`

**Interfaces:**
- Consumes: `CoralQuery` (Task 1).
- Produces:
  - `listCorals(actor, query: Omit<CoralQuery, "view"> = {}): Promise<Result<{ corals: CoralListItem[]; counts: Record<SpecimenStatus, number>; facets: { species: { id: string; name: string; count: number }[]; categories: { id: string; name: string; depth: 1 | 2 | 3; parentId: string | null }[] } }>>`
    - `counts` apply every filter except status.
    - `facets.species`: the species present under every filter except species, sorted by name.
    - `facets.categories`: the coral category tree in tree order, with depth 1 being the top categories under Corals (SPS, LPS, Soft corals). Hidden categories are included.
  - `CoralListItem` adds `categoryId`, `topCategory: string` (e.g. "SPS"), `subCategory: string | null` (path below the top, joined with " › "), `soldAt`, `soldPriceCents`, `soldChannel`.
  - Internal, for Task 3: `coralWhere(query): Promise<Prisma.SpecimenWhereInput>` and `coralOrderBy(sort): Prisma.SpecimenOrderByWithRelationInput[]`. Both are exported from `service.ts` for the export.
- Rules:
  - `categoryIds` expands to the ticked categories plus all their descendants, then filters with `product.categoryId in (…)`. Ids that don't exist simply match nothing.
  - `days` filters on `publishedAt`: `days.from` means `publishedAt ≤ now − from days`. It excludes drafts, which have no "days listed".
  - Sort keys:
    - `id` → `code`; `category` → `code` (groups by code, i.e. top category), then `code`;
    - `species` → `product.name`; `price` → `priceCents`; `status` → `status`;
    - `listed` → `publishedAt`; `days` → `publishedAt` in the opposite direction;
    - `sold` → `soldAt`; `paid` → `soldPriceCents`.
    - Nulls always last. Ties broken by `code asc`.

- [ ] **Step 1: Write the failing tests** in `tests/integration/livestock-list.test.ts`. Seed with `seed(db)`, as `livestock.test.ts` does; expected sets are computed with direct Prisma queries, not hard-coded:
  - `"SPS includes its sub-categories; a sub-category narrows to itself"`: every result's code starts `CF-SPS-`, and the count equals the SPS corals in the DB; ticking Acropora gives only Acropora species' corals.
  - `"a parent and its child ticked together give no duplicates"`.
  - `"a species moved to another category follows its new category; its corals keep their IDs"`.
  - `"tab counts follow the category filter"`: with SPS, `counts` sum to the SPS total and `counts.AVAILABLE` equals the SPS available count.
  - `"each filter narrows the list"`: id contains `0142`; species ids; price `{from:8000,to:9000}`; status `["SOLD","RESERVED"]`; listed range; days `{from:30}`; paid range on in-store sales. Each is checked against a direct query.
  - `"a sale at 23:30 Singapore time counts on that Singapore day"`: set a coral's `soldAt` to `2026-11-30T15:30:00Z`; `sold` 30 Nov–30 Nov includes it; 1 Dec–1 Dec doesn't.
  - `"every sort key sorts both ways, nulls last, ties by ID"`: for each of `CORAL_SORTS`, `asc` and `desc` results are ordered by the documented field.
  - `"the species facet ignores the species filter but respects the others"`.
  - `"an unknown category id matches nothing rather than failing"`.
- [ ] **Step 2: Run them to see them fail.** Run: `npx vitest run --config vitest.integration.config.ts tests/integration/livestock-list.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `coralWhere`, `coralOrderBy` and the new `listCorals`. Run the rows, counts (`groupBy` with the status-free where) and species facet (`groupBy productId` with the species-free where) in parallel. Load the category tree once with one `category.findMany`.
- [ ] **Step 4: Run them to see them pass.** Run the integration suite and `npm run typecheck`. Expected: PASS, including the updated existing board test.
- [ ] **Step 5: Commit** `Livestock list: category, column filters, sort and counts in the service`.

### Task 3: The Excel export

**Files:**
- Modify: `package.json` / `package-lock.json` (`exceljs` exactly `4.4.0`)
- Create: `src/lib/xlsx.ts` (shared sheet writer, `import "server-only"`)
- Create: `src/modules/livestock/export.ts`
- Create: `src/app/api/livestock/export/route.ts`
- Test: `tests/integration/livestock-export.test.ts` (reads the file back with exceljs)

**Interfaces:**
- Consumes: `parseCoralQuery` (Task 1); `coralWhere`, `coralOrderBy` (Task 2); `apiActor`, `isActorAllowed`; `writeAudit`.
- Produces:
  - `type SheetColumn = { header: string; key: string; type: "text" | "money" | "int" | "date" | "datetime"; width?: number }`
  - `writeWorkbook(sheet: { name: string; columns: SheetColumn[]; rows: Record<string, string | number | Date | null>[] }, about: [string, string][]): Promise<Buffer>`
    - `money` values are cents in, dollars out, formatted `"S$"#,##0.00`.
    - `date`/`datetime` values are UTC instants, written as Singapore wall-clock time (instant + 8 h, formats `d mmm yyyy` and `d mmm yyyy hh:mm`).
    - `text` values are always written as plain strings (never `{ formula }`).
    - The header row is frozen and bold, and `autoFilter` spans the header row.
    - The second sheet is named "About this export".
  - `exportCorals(actor: Actor, query: Omit<CoralQuery, "view">): Promise<Result<{ file: Buffer; filename: string; rows: number }>>`
    - Requires `livestock.status`; writes the audit row.
    - "Marked sold by" is the name of the user on the latest `SALE_IN_STORE` movement. "Order" is the order number for online sales (`soldOrderItemId` → `OrderItem` → `Order.number`).
    - Status and Reason use the plain labels already on screen (Available, Sold…; Hold, Quarantine, Lost, Not for sale). "Sold where" is "In store" or "Online".
    - "About this export" rows: Exported by (name and email), Exported at (Singapore), Filters (plain words, e.g. "Category: SPS › Acropora; Status: Sold; Sold: 1 Nov 2026 – 30 Nov 2026"), Sort, Rows.
  - `GET /api/livestock/export?<the page's params>` → `200` with `content-type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `content-disposition: attachment; filename="coral-fanatics-corals-YYYY-MM-DD.xlsx"` and `cache-control: no-store`; `404` when signed out, missing two-factor setup, or lacking permission. A bare address with no `status` exports all statuses. The page's AVAILABLE default comes from the page, which always writes `status` into its export link.

- [ ] **Step 1: Write the failing tests** in `tests/integration/livestock-export.test.ts`:
  - `"the sheet has the table's rows in the table's order"`: for a filtered, sorted query, the sheet's ID column equals `listCorals(...).corals.map(c => c.code)`.
  - `"columns are in the agreed order"`: the header row equals the 17 headers in Global Constraints.
  - `"prices are numbers, dates are dates in Singapore time"`: Listed price is the number `85` with format `"S$"#,##0.00`; a `soldAt` of `2026-11-30T15:30:00Z` reads back as a date showing 30 Nov 2026 23:30.
  - `"text that looks like a formula stays text"`: a coral with notes `=HYPERLINK("http://x")` gives a string cell with no formula; ID cells are strings.
  - `"header frozen, Excel filters on, about sheet filled"`: `views[0].state === "frozen"` and `ySplit === 1`; `autoFilter` is set; the "About this export" sheet has the actor's name, the filters in plain words and the row count.
  - `"an empty result gives a header-only sheet"`.
  - `"every export writes one audit row"` with action `coral.exported` and `after.rows`.
  - `"the route refuses signed-out users and an Owner without two-factor with 404, and serves Staff the file"`: call `GET` from the route module with request headers, as `media.test.ts` does.
- [ ] **Step 2: Run them to see them fail.** Run: `npx vitest run --config vitest.integration.config.ts tests/integration/livestock-export.test.ts`. Expected: FAIL.
- [ ] **Step 3: Install and implement.** `npm install exceljs@4.4.0 --save-exact`, then write `xlsx.ts`, `export.ts` and the route. The guard test already requires `apiActor` in every API route.
- [ ] **Step 4: Run them to see them pass.** Run the integration suite, `npm test` (the guard test now also covers the new route), `npm run build` and `npm run check:security`. Expected: all PASS; no exceljs code in `.next/static`.
- [ ] **Step 5: Commit** `Livestock export: Excel sheet of the filtered list`.

### Task 4: The Livestock page: category control, column menus, chips, phone panel, export

**Files:**
- Create in `src/components/admin/table/`:
  - `ColumnMenu.tsx` (client; Radix Popover on a header);
  - `filters.tsx` (`TextFilter`, `TickFilter`, `RangeFilter`);
  - `FilterChips.tsx`; `FilterPanel.tsx` (phone, on `Dialog`); `SortMenu.tsx`;
  - `types.ts`.
- Modify: `src/app/admin/(app)/livestock/page.tsx`
- Test: `tests/e2e/livestock-journeys.cjs` (new checks); `tests/e2e/phase3-screenshots.cjs` (new shots)
- Docs: `docs/HANDOVER.md` (item 8: filters and export), `CLAUDE.md` (no new commands; mention `src/components/admin/table/` under "Where things live")

**Interfaces:**
- Consumes: `parseCoralQuery`, `coralQueryToParams`, `formatRange` (Task 1); `listCorals` with `facets` (Task 2); the export route (Task 3).
- Produces (shared, for Part 2):
  - `type TableColumn = { key: string; label: string; sort?: string; filter?: { kind: "text"; param: string } | { kind: "ticks"; param: string; options: { value: string; label: string; depth?: number }[]; searchable?: boolean } | { kind: "range"; param: string; unit: "money" | "int" | "day" } }`
  - The components know only params and their address strings (Task 1's formats). Applying a filter, removing a chip or choosing a sort navigates with `router.push` to the new address and keeps every other param. They never parse values for queries; the server does.
  - `TickFilter` with `depth` options shows an indented tree. Ticking a parent ticks its visible children in the editor, but only the parent's id goes into the address.
- Livestock page:
  - A **Category** button beside the search opens a `TickFilter` over `facets.categories`, param `cat`, in both views.
  - Table columns: ID, Photo, Category, Species, Price, Status, Listed, Days listed, Sold, Price paid. Every column except Photo has a sort and a filter (Category reuses `cat`; Species uses `facets.species`; Status ticks use the `status` param).
  - Header menus appear at `md` and up; below `md`, a **Filters** button opens `FilterPanel` with every filter and a sort select.
  - Board view: Category, tabs, search, `SortMenu`, chips.
  - Tab links and the search form keep all other params. The search keeps its "search looks across every status" rule: it sets `status=ALL` and keeps the rest.
  - Chips list each active filter in plain words with a remove button, plus **Clear all**, which keeps `view`.
  - **Export to Excel** (outline button, `Download` icon) next to the view switch. It is a plain link to `/api/livestock/export?<params>`; when the page is on its default, it writes `status=AVAILABLE`.
  - Tab counts come from `counts`, which now follow the other filters.

- [ ] **Step 1: Write the failing journeys** in `tests/e2e/livestock-journeys.cjs`, in the Owner iPad session and the Staff phone session. Re-run `e2e:setup` first:
  - `"Category SPS, then Acropora, narrows the board and keeps the tab"`: every visible ID starts `CF-SPS-`; choosing the Sold tab keeps `cat=` in the address.
  - `"Sorting by price both ways in the table"`: the Price column's values are ascending, then descending.
  - `"A column filter shows a chip; removing it restores the list"`: a price range from the header menu, then the chip's remove button.
  - `"On a phone, the Filters panel sets a filter and a sort"`: no sideways scroll; the panel opens and applies.
  - `"Export downloads the rows shown"`: `page.waitForEvent("download")`. The file read with exceljs has the same IDs, in the same order, as the table on screen, and the expected file name.
- [ ] **Step 2: Run them to see them fail.** Build, start on the test DB, then run `BASE_URL=http://localhost:3000 node tests/e2e/livestock-journeys.cjs`. Expected: the five new checks FAIL; the old ones pass.
- [ ] **Step 3: Implement** the shared components and the page. Popover content follows the Dialog's styling (`surface-2`, `field` border, 44 px tap targets).
- [ ] **Step 4: Run every check.**
  - `npm run lint && npm run format:check && npm run typecheck && npm test && npm run test:integration`;
  - `npm run build && npm run check:security && node scripts/check-contrast.mjs`;
  - the livestock, admin and consumer journeys (Chromium locally; CI adds WebKit).
  - Expected: all pass.
- [ ] **Step 5: Screenshots and docs.** Add to `phase3-screenshots.cjs`, for desktop, iPad and phone:
  - `livestock-filtered` (table with SPS and a price range, chips showing);
  - `livestock-column-menu` (a header menu open; desktop and iPad only);
  - `livestock-filters-phone` (the phone panel).
  - Re-run the script into `docs/design/phase3`, then update HANDOVER and CLAUDE.md as listed.
- [ ] **Step 6: Commit and push** `Livestock page: category filter, sortable columns, column filters and Excel export`. Confirm CI is green.
