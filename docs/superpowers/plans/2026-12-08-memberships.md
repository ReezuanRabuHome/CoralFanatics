# Memberships Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member types the code the owner gave them at checkout and the server takes their membership's discount off the items it covers; Staff and the Owner manage memberships under Customers › Members.

**Architecture:** A `Membership` table (details, rate, coverage, dates) plus a `MembershipCode` table holding every code ever issued, so a retired code can never be issued again. Pure rules (`src/modules/memberships/rules.ts`, `discount.ts`) decide code format, dates, status and the discount; `priceOrder` applies them inside the order's transaction after taking the membership row `FOR SHARE`, and the order stores `discountCents` plus a snapshot (membership id, code, rate, coverage with section names). The checkout's Apply is a separate public, rate-limited preview action; Pay re-checks everything on the server.

**Tech Stack:** Next.js 16 App Router (server components, server actions), Prisma 7 / PostgreSQL 17, Zod, Vitest (unit + integration), Playwright journeys (`.cjs`), exceljs through `src/lib/xlsx.ts`.

**Spec:** `docs/superpowers/specs/2026-12-08-memberships-design.md`

## Global Constraints

- Money is integer cents (SGD). The browser never sends a price or a discount; `placeOrder`'s schema has no such field.
- Code: 4 to 20 letters and numbers, no spaces; stored and compared in capitals (`tan88` works); unique across all memberships and all codes ever issued, including ended and changed ones.
- Rate: a whole percentage, 1 to 50, per membership. Discount = rate × covered item lines' total, rounded half up to the cent, one amount per order, never on delivery.
- Covers: "Everything", or a set of top-level categories (`parentId IS NULL`) read by id from the category tree, never by name. An item counts under its category's top-level section.
- Free delivery is judged on the items' total **before** the member discount. Total = items − member discount + delivery. HitPay is asked for this total; the webhook amount check is unchanged.
- "Active on the day" is the Singapore day (`sgDay` in `src/modules/shared/table-query.ts`). Start and end days are inclusive. Default end: start + a year − a day.
- Checkout copy, exactly: `Member code applied: 10% off items` (or `10% off equipment and additives`); `We don't recognise this code. Check it, or ask us in the shop.`; `This membership has ended. Ask us in the shop to renew it.`; `This membership starts on 1 January 2027.`; discount line `Member discount (10%)`.
- The checkout never sends a member's name, email or phone to the browser.
- Code checks: their own bucket `member-code:<visitor>` at the order lookup's limits, **10 in 15 minutes**.
- Permissions: new `members.manage` (Owner; Staff by default through a new Staff switch `manageMembers`); new `members.coverage` (Owner only); list and detail need `customers.view`; Remove details needs `customers.pdpa`; Excel export needs `customers.export`. Every page `requirePermission`, every action `requireActor()` then a service that re-checks with `requireCan` and writes `AuditLog` (`tests/unit/guards.test.ts`).
- Audit actions (entityType `membership`): `member.added`, `member.updated`, `member.code_changed` (before/after code), `member.renewed`, `member.ended`, `member.coverage_changed`, `member.details_removed`. Name, email, phone and note values are never written to the audit log, only which of them changed.
- Design: Deep sea tokens, Newsreader page titles, gold primary buttons, `field` borders, sentence case, plain copy, no badges.
- Tests run on `*_test` databases only; never `migrate reset`.

## Review Focus

1. **A membership ended, or its code changed, between Apply and Pay** → Pay is refused with the spec's words (code `MEMBER_CODE`), nothing is held, and no order carries the old discount. Test: Task 3 `a code ended after Apply is refused at Pay and nothing is held`.
2. **Enter pressed in the Member code field** → applies the code and never submits the payment form. Test: Task 4 journey step in "Member code: valid".
3. **Guessing codes through Pay instead of Apply** → `placeOrderAction` with a `memberCode` also draws from the `member-code:` bucket. Test: Task 3 guards entry and integration `the 11th code check in 15 minutes is refused, through Apply or Pay`.
4. **The last day of a membership in Singapore time** → the code works until 23:59:59 Singapore time on the end day and is refused from 00:00 the next day, whatever the UTC date. Test: Task 3 `the end day is a Singapore day`.
5. **Two people give the same new code at once** (two Adds, or Add and Change code) → exactly one wins; the other is told `That code is already in use, or was used before. Choose another.` Test: Task 2 `two memberships can't take the same code at once`.

---

### Task 1: Schema, migration and the pure membership rules

**Files:**
- Modify: `prisma/schema.prisma` (new `Membership`, `MembershipCode`; `Order` member snapshot columns)
- Create: `prisma/migrations/20261208090000_memberships/migration.sql` (generated, then the CHECKs appended by hand, as in `20261130135624_catalogue_part1`)
- Create: `src/modules/memberships/rules.ts` (pure, no `server-only`), `src/modules/memberships/discount.ts` (pure)
- Modify: `src/modules/checkout/rules.ts` (`computeTotals`), `src/modules/checkout/fees.ts` (doc comment only: the subtotal passed is before any member discount)
- Modify: `src/modules/storefront/map.ts` (`categoryTree(...).root(id)`)
- Modify: `src/modules/customers/anonymise.ts` (`KEPT_ORDER_FIELDS`)
- Test: `tests/unit/membership-rules.test.ts`, `tests/unit/checkout-rules.test.ts`, `tests/unit/storefront-map.test.ts`, `tests/unit/anonymise.test.ts` (already fails on unclassified columns), `tests/integration/constraints.test.ts`

**Interfaces:**
- Produces (schema):
  - `Membership { id String @id @default(cuid(2)); code String @unique; name String?; email String? (lower-cased); phone String?; note String?; ratePercent Int; coversAll Boolean @default(true); coverSectionIds String[] @default([]); startsOn DateTime @db.Date; endsOn DateTime @db.Date; endedAt DateTime?; endReason String?; detailsRemovedAt DateTime?; createdAt; updatedAt; codes MembershipCode[]; orders Order[]; @@index([endsOn]); @@index([email]) }`
  - `MembershipCode { code String @id; membershipId String (FK, Restrict); issuedAt DateTime @default(now()); retiredAt DateTime?; @@index([membershipId]) }`
  - `Order`: `membershipId String?` (FK `Membership`, `onDelete: Restrict`), `memberCode String?`, `memberRatePercent Int?`, `memberCovers Json?` (`{ all: true } | { all: false, sections: { id: string; name: string }[] }`), `@@index([membershipId])`.
  - CHECKs: `Membership_code_format` and `MembershipCode_format` (`~ '^[A-Z0-9]{4,20}$'`), `Membership_rate` (`BETWEEN 1 AND 50`), `Membership_dates` (`"endsOn" >= "startsOn"`), `Membership_covers` (`"coversAll" = (cardinality("coverSectionIds") = 0)`), `Membership_details_removed` (removed ⇒ name, email, phone, note all NULL), `Order_member_snapshot` (the four Order columns all NULL or all set), `Order_discount` (`"discountCents" >= 0 AND "discountCents" <= "subtotalCents"`).
- Produces (`rules.ts`): `CODE_PATTERN = /^[A-Z0-9]{4,20}$/`; `normaliseCode(raw: string): string` (trim + upper case); `isCode(s: string): boolean`; `suggestCode(name: string, digits: () => string): string`; `MIN_RATE = 1`, `MAX_RATE = 50`; `ENDING_SOON_DAYS = 14`; `yearLessADay(start: string): string`; `renewedEnd(m: { endsOn: string; ended: boolean }, today: string): string`; `type MemberState = "NOT_STARTED" | "ACTIVE" | "ENDING_SOON" | "ENDED"`; `membershipState(m: { startsOn: string; endsOn: string; endedAt: Date | null }, today: string): MemberState`; `isUsable(state): boolean` (ACTIVE or ENDING_SOON); `STATE_LABEL: Record<MemberState, string>` = `Starts later`, `Active`, `Ending soon`, `Ended`; `type Coverage = { all: true } | { all: false; sectionIds: string[] }`; `coversText(ratePercent: number, sectionNames: string[] | "all"): string`; messages `UNKNOWN_CODE`, `ENDED_CODE`, `startsOnMessage(day: string): string`, `appliedText(coversText: string): string`, `uncoveredText(labels: string[]): string`. Days are `YYYY-MM-DD` strings throughout.
- Produces (`discount.ts`): `type DiscountLine = { label: string; lineCents: number; sectionId: string | null }`; `memberDiscount(lines: DiscountLine[], ratePercent: number, coverage: Coverage): { discountCents: number; coveredCents: number; uncovered: string[] }` — half up as `Math.floor((coveredCents * ratePercent + 50) / 100)`; `uncovered` keeps line order.
- Produces (`checkout/rules.ts`): `computeTotals(lines, method, discountCents = 0)` → `{ subtotalCents, deliveryFeeCents, gstCents: 0, totalCents }`, delivery from `deliveryFeeFor(method, subtotalCents)` (before the discount), `totalCents = subtotalCents - discountCents + deliveryFeeCents`.
- Produces (`map.ts`): `tree.root(id: string): CategoryNode | null` — the top of the category's chain when its `parentId` is null.

- [ ] **Step 1: Write the failing unit tests** in `tests/unit/membership-rules.test.ts`:
  - `codes are trimmed and upper-cased; spaces, symbols and lengths outside 4 to 20 are not codes` — `normaliseCode(" tan88 ") === "TAN88"`; `isCode("TAN 88") === false`; `isCode("AB1") === false`; `isCode("A".repeat(21)) === false`; `isCode("TAN-88") === false`; `isCode("A".repeat(20)) === true`.
  - `the suggestion is the name's first word and two digits` — `suggestCode("Tan Wei Ming", () => "88") === "TAN88"`; `suggestCode("Alexandria Rose", () => "12") === "ALEXANDR12"` (first word, letters only, up to 8); `suggestCode("李明", () => "40") === "CF40"`; every result passes `isCode`.
  - `a year less a day, and renewals` — `yearLessADay("2026-12-08") === "2027-12-07"`; `yearLessADay("2028-02-29") === "2029-02-28"`; `renewedEnd({ endsOn: "2027-12-07", ended: false }, "2027-11-30") === "2028-12-07"`; `renewedEnd({ endsOn: "2027-01-10", ended: true }, "2027-03-01") === "2028-02-29"`.
  - `states by Singapore day` — for `{ startsOn: "2026-12-08", endsOn: "2027-12-07", endedAt: null }`: `"2026-12-07"` → `NOT_STARTED`; `"2027-11-23"` → `ACTIVE` (14 days left); `"2027-11-24"` → `ENDING_SOON`; `"2027-12-07"` → `ENDING_SOON`; `"2027-12-08"` → `ENDED`; with `endedAt` set on `"2027-01-01"` → `ENDED`.
  - `covers words` — `coversText(10, "all") === "10% off items"`; `coversText(10, ["Equipment", "Additives"]) === "10% off equipment and additives"`; `coversText(5, ["Corals", "Marine life", "Additives"]) === "5% off corals, marine life and additives"`; `appliedText("10% off items") === "Member code applied: 10% off items"`; `startsOnMessage("2027-01-01") === "This membership starts on 1 January 2027."`; `UNKNOWN_CODE` and `ENDED_CODE` equal the spec's sentences.
  - `the discount covers only the chosen sections, rounded half up` — everything at 10% on 16300 → 1630; 5 cents at 10% → 1; 4 cents at 10% → 0; 1999 at 15% → 300; `{ all: false, sectionIds: ["equip"] }` with `[{ label: "CF-SPS-0142", lineCents: 5000, sectionId: "corals" }, { label: "Coral Frag Glue", lineCents: 2400, sectionId: "equip" }]` at 15% → `{ discountCents: 360, coveredCents: 2400, uncovered: ["CF-SPS-0142"] }`.
  Add to `tests/unit/checkout-rules.test.ts`: `free delivery is judged before the member discount` — `computeTotals([{ unitCents: 20000, qty: 1 }], "DELIVERY", 2000)` → `{ deliveryFeeCents: 0, totalCents: 18000 }`; `computeTotals([{ unitCents: 19000, qty: 1 }], "DELIVERY", 1900)` → `{ deliveryFeeCents: 1500, totalCents: 18600 }`; without a discount the old results are unchanged.
  Add to `tests/unit/storefront-map.test.ts`: `root finds the top-level category` — a fish category's root is Marine life; a top-level category is its own root; an unknown id is null.
- [ ] **Step 2: Run** `npm test -- membership-rules checkout-rules storefront-map` → FAIL (module missing).
- [ ] **Step 3: Implement** `rules.ts`, `discount.ts`, `computeTotals`'s third parameter and `tree.root`.
- [ ] **Step 4: Schema and migration.** Edit the schema; generate SQL with `npx prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script` (shadow database as configured) into the new migration folder; append the CHECKs above; `npm run db:deploy` on the dev database. Add the four Order columns to `KEPT_ORDER_FIELDS` (the snapshot is the shop's record, not the customer's details).
- [ ] **Step 5: Constraint tests** in `tests/integration/constraints.test.ts`: `memberships: code format, rate 1 to 50, end on or after start, covers all-or-sections, removed details are empty` (each bad insert by SQL rejects with the constraint's name); `an order's member snapshot is all or nothing and its discount stays within the subtotal`.
- [ ] **Step 6: Run** `npm test` and `npm run test:integration -- constraints` → PASS; `npm run typecheck` clean.
- [ ] **Step 7: Commit** `Memberships 1: schema, migration and the pure code, date and discount rules`.

### Task 2: Permissions and the membership service

**Files:**
- Modify: `src/modules/auth/permissions.ts`, `src/modules/settings/service.ts` (`togglesSchema` gains `manageMembers`)
- Create: `src/modules/memberships/service.ts`, `src/modules/memberships/query.ts` (pure), `src/modules/memberships/actions.ts` (`"use server"`)
- Test: `tests/unit/permissions.test.ts`, `tests/unit/membership-query.test.ts`, `tests/integration/memberships.test.ts`, `tests/integration/settings.test.ts`

**Interfaces:**
- Consumes: Task 1 rules and schema.
- Produces (`permissions.ts`): `Permission` gains `"members.manage" | "members.coverage"`; OWNER base gets both; DEVELOPER gets neither; STAFF gets `members.manage` through `StaffToggles.manageMembers` (`DEFAULT_STAFF_TOGGLES.manageMembers = true`, mapped in `STAFF_TOGGLE`).
- Produces (`query.ts`): `MEMBER_SORTS = ["name", "ends", "orders", "saved"]`; `MemberQuery = { q?: string; status?: MemberState[]; ends?: Range<Date>; rate?: Range<number>; sort?: Sort<MemberSortKey> }`; `parseMemberQuery(sp)`, `memberQueryToParams(q)`, `describeMemberFilters(q)`, `DEFAULT_SORT_LABEL = "Ends, soonest first"` — same shape as `src/modules/customers/query.ts`.
- Produces (`service.ts`), all `Promise<Result<…>>` via `run`:
  - `addMember(actor, input: { name: string; email?: string; phone?: string; code: string; ratePercent: number; startsOn?: string; endsOn?: string; note?: string; coverage?: Coverage }) → { id: string; code: string }` — `members.manage`; `coverage` other than Everything also needs `members.coverage`; `startsOn` defaults to today (Singapore), `endsOn` to `yearLessADay(startsOn)`.
  - `updateMember(actor, { id, name, email?, phone?, note?, ratePercent }) → {}` — `members.manage`; dates change only through Renew and End.
  - `changeMemberCode(actor, { id, code }) → { code }` — retires the old `MembershipCode` row (`retiredAt`), inserts the new one, updates `Membership.code`; audit before/after code.
  - `renewMember(actor, { id }) → { endsOn: string }` — `renewedEnd`; clears `endedAt`/`endReason`.
  - `endMember(actor, { id, reason }) → {}` — sets `endedAt`, `endReason` (1 to 200 characters).
  - `setMemberCoverage(actor, { id, coverage }) → {}` — `members.coverage` only; every section id must be a top-level category.
  - `removeMemberDetails(actor, { id, confirm }) → {}` — `customers.pdpa`; only an ended membership; `confirm` must equal its code; sets `detailsRemovedAt`, clears name, email, phone, note; code, rate, dates and orders stay.
  - `listMembers(actor, query, opts?: { skip?: number; take?: number }) → { members: MemberRow[]; total: number }` and `getMember(actor, id) → { member: MemberDetail }` — `customers.view`. `MemberRow = { id; name: string | null; email: string | null; phone: string | null; code; ratePercent; covers: string /* "Everything" or section names joined */; startsOn: string; endsOn: string; state: MemberState; orders: number; savedCents: number; detailsRemoved: boolean }`. `orders`/`savedCents` count orders with this `membershipId` whose `paymentStatus` is PAID, PARTIALLY_REFUNDED or REFUNDED, over the membership's whole life. `MemberDetail` adds `note`, `endReason`, `coverage: Coverage`, `pastCodes: string[]`, and `orderList` (every order with the membership, any status: number, placed, payment status, code used, discount).
  - `MEMBERS_PAGE_SIZE = 200`.
  - Messages: `NO_MANAGE = "You don't have permission to manage memberships."`, `NO_COVERAGE = "Only the Owner can choose what a membership covers."`, `CODE_TAKEN = "That code is already in use, or was used before. Choose another."`, `CODE_FORMAT = "Use 4 to 20 letters and numbers, no spaces."`, `RATE_RANGE = "Enter a whole percentage from 1 to 50."`, `NEED_CONTACT = "Add an email or a phone number."`, `END_REASON = "Say why the membership is ending."`, `NOT_ENDED = "End this membership before removing its details."`, `DETAILS_GONE = "This membership's details were removed. Add a new member instead."`, `PICK_SECTIONS = "Choose at least one section, or Everything."`, `BAD_SECTION = "Choose sections from the list."`, `TYPE_CODE = "Type the membership's code exactly as it is shown."`, `BAD_DATES = "The end date must be on or after the start date."`.
  - Each write runs in one transaction that takes the membership row `FOR UPDATE` first (and nothing else), so it can't deadlock with checkout's `FOR SHARE`. A `P2002` on `MembershipCode.code` or `Membership.code` → `CODE_TAKEN`.
- Produces (`actions.ts`): `addMemberAction`, `updateMemberAction`, `changeMemberCodeAction`, `renewMemberAction`, `endMemberAction`, `setMemberCoverageAction`, `removeMemberDetailsAction` — each `const actor = await requireActor();` then the service, then `revalidatePath("/admin/customers/members")` and the member's page.

- [ ] **Step 1: Failing tests.** `tests/unit/permissions.test.ts`: `members.manage: Owner yes, Developer no, Staff by the manageMembers switch (on by default)`; `members.coverage: Owner only, whatever the switches`. `tests/unit/membership-query.test.ts`: `parse and back again` (`status=ACTIVE,ENDING_SOON&ends=2027-01-01~2027-12-31&rate=5~20&sort=saved&dir=desc` round-trips; unknown statuses dropped; `q` capped at 100 characters). `tests/integration/memberships.test.ts` (`resetData`, an Owner, a Staff, a Developer via `createUser` + `actorOf`):
  - `Staff add a member: capitals, a year less a day, Everything, audited without personal data` — `addMember(staff, { name: "Tan Wei Ming", phone: "9123 4567", code: "tan88", ratePercent: 10 })` on a fixed `now` → code `TAN88`, `endsOn` = `yearLessADay(today)`, `coversAll` true, one `MembershipCode` row; the `member.added` audit row's JSON contains neither the name nor the phone.
  - `Staff can't choose what a membership covers; the Owner can` — staff add with `coverage: { all: false, sectionIds: [equipmentId] }` → `NO_COVERAGE`; `setMemberCoverage(staff, …)` → `NO_COVERAGE`; owner → ok, audit `member.coverage_changed`; a non-top-level id (Fish) → `BAD_SECTION`; empty list → `PICK_SECTIONS`.
  - `rate, code and contact rules` — rate 0 and 51 → `RATE_RANGE`; code `"AB1"` → `CODE_FORMAT`; no email and no phone → `NEED_CONTACT`; `endsOn` before `startsOn` → `BAD_DATES`.
  - `a changed code is retired for good` — change `TAN88` → `TAN99`; audit before `{ code: "TAN88" }` after `{ code: "TAN99" }`; adding another member with `TAN88` → `CODE_TAKEN`; changing back to `TAN88` → `CODE_TAKEN`.
  - `two memberships can't take the same code at once` — `Promise.all` of two `addMember(…code: "SAME01")` → one ok, one `CODE_TAKEN`; one Membership row.
  - `renew extends from the end, or from today once ended` — active ending `2027-12-07` → `2028-12-07`; after `endMember` → `yearLessADay(today)`, `endedAt` null again; audit `member.renewed`.
  - `end needs a reason; remove details needs an ended membership, the Owner and the code typed` — `endMember` with `reason: ""` → `END_REASON`; `removeMemberDetails` on an active one → `NOT_ENDED`; by staff → `"Only the Owner can use the PDPA tools."`; wrong confirm → `TYPE_CODE`; then ok: name/email/phone/note null, code still taken; `renewMember` → `DETAILS_GONE`.
  - `the Owner's switch takes members.manage from Staff` — `updateStaffPermissions(owner, { viewRevenue: false, publish: true, changePrices: false, manageMembers: false })` → `addMember(staff, …)` → `NO_MANAGE`; `listMembers(staff, {})` still ok.
  - `the list counts paid orders with the code and what they saved` — two paid orders (`discountCents` 1630 and 500) and one EXPIRED order on the membership → `orders: 2`, `savedCents: 2130`; `getMember` lists all three; filters `status`, `q` (matches name, email, phone and code), `rate`, `ends` and every sort give the expected ids.
  - Extend `tests/integration/settings.test.ts`: `the Staff switches include Manage members` (saved, audited before/after; a stored value without the key reads as on).
- [ ] **Step 2: Run** `npm test -- permissions membership-query` and `npm run test:integration -- memberships settings` → FAIL.
- [ ] **Step 3: Implement** the permissions, `togglesSchema`, `query.ts`, `service.ts` and `actions.ts` as above. Dates from `@db.Date` columns read as `toISOString().slice(0, 10)`, written as `new Date(\`${day}T00:00:00Z\`)` (as `scheduledDate`). `email` lower-cased; `phone` through `normalisePhone` (`src/modules/checkout/contact.ts`), refusing with `PHONE_MESSAGE`.
- [ ] **Step 4: Run** the same commands → PASS; `npm test -- guards` PASS (the new actions call `requireActor()` first).
- [ ] **Step 5: Commit** `Memberships 2: permissions, Staff switch and the membership service`.

### Task 3: Pricing with a member code, and the code check

**Files:**
- Create: `src/modules/memberships/checkout.ts` (server: the lookup checkout uses), `src/modules/checkout/member-code.ts` (server: the preview)
- Modify: `src/modules/checkout/service.ts` (`inputSchema`, `requestHash`, `PricedItem`, `priceOrder`, `reserve`, `placeOrder`), `src/modules/checkout/actions.ts`, `src/modules/checkout/contact.ts` (`CheckoutCode` gains `"MEMBER_CODE"`), `docs/adr/0006-*.md` (the membership share lock in step 0)
- Test: `tests/integration/place-order.test.ts` (new `describe("member codes")`), `tests/unit/guards.test.ts`

**Interfaces:**
- Consumes: Task 1 `memberDiscount`, `membershipState`, `coversText`, messages; `tree.root`.
- Produces (`memberships/checkout.ts`):
  - `type MemberTerms = { membershipId: string; code: string; ratePercent: number; coverage: Coverage }`
  - `class MemberCodeRefusal extends Refusal` (from `src/modules/shared/service.ts`).
  - `memberForCheckout(tx: Tx, raw: string, now: Date, opts: { lock: boolean }): Promise<MemberTerms>` — `normaliseCode`; a non-code or no row → `MemberCodeRefusal(UNKNOWN_CODE)`; reads only `id, code, ratePercent, coversAll, coverSectionIds, startsOn, endsOn, endedAt` (`SELECT … FOR SHARE` when `lock`); state by `sgDay(now)`: `ENDED` → `ENDED_CODE`, `NOT_STARTED` → `startsOnMessage(startsOn)`.
- Produces (`checkout/service.ts`):
  - `inputSchema.memberCode: z.string().max(40).optional()`; `requestHash` includes `memberCode` normalised (or null), so a reused key with another code is `BAG_CHANGED`.
  - `PricedItem` gains `sectionId: string | null` (`tree.root(product.categoryId)?.id`).
  - `priceOrder(tx, lines, method, member: MemberTerms | null = null)` additionally returns `discountCents: number`, `uncovered: string[]` (item labels: coral code, or the size label) and passes `discountCents` to `computeTotals`.
  - `reserve`: step 0, after the outlet lock and before the product locks, `memberForCheckout(tx, d.memberCode, now, { lock: true })` when a code was sent; the order is created with `discountCents`, `membershipId`, `memberCode`, `memberRatePercent`, `memberCovers` (`{ all: true }` or `{ all: false, sections: [{ id, name }] }` with the names read from the tree now); the `order.placed` audit `after` gains `discountCents` and `memberCode`.
  - `placeOrder` maps `MemberCodeRefusal` to `{ ok: false, error, code: "MEMBER_CODE" }`, caught before the generic `Refusal` branch (it is a subclass).
- Produces (`checkout/member-code.ts`): `previewMemberCode(input: unknown): Promise<{ ok: true; text: string; ratePercent: number; discountCents: number; subtotalCents: number; uncovered: string[] } | { ok: false; error: string; code: "MEMBER_CODE" }>` — input `{ code: string; lines: CheckoutLine[] }` (the same line schema as `placeOrder`); prices with `priceOrder` in a read-only transaction (no locks), `member` from `memberForCheckout(…, { lock: false })`; `text = appliedText(coversText(...))`; never returns name, email or phone.
- Produces (`checkout/actions.ts`): `checkMemberCodeAction(input: unknown)` — public: `const ip = clientIp(await headers());` then `if (!(await limitRequest(\`member-code:${limiterKey(ip)}\`, 10, 15 * 60_000)).ok) return { ok: false, error: "Too many attempts. Please wait 15 minutes and try again.", code: "TOO_MANY" }` then `return previewMemberCode(input)`. `placeOrderAction` takes one from the same bucket when the input has a non-empty `memberCode`, before calling `placeOrder`, with the same refusal.

- [ ] **Step 1: Failing integration tests** in `tests/integration/place-order.test.ts`, `describe("member codes")` (memberships inserted with `db`, fixed `now` where dates matter):
  - `a valid code takes the rate off the covered items only, and HitPay is asked for the discounted total` — coral (Corals) + glue ×2 (Additives) by delivery; membership 15% covering Additives; the order's `discountCents` = half-up 15% of the glue lines, `totalCents = subtotal − discount + fee`, the fake HitPay's request amount equals `totalCents`, the snapshot holds the code, rate and `{ all: false, sections: [{ id, name: "Additives" }] }`.
  - `free delivery is judged before the discount` — items S$200.00 by delivery with a 10% code → `deliveryFeeCents` 0, `totalCents` 18000.
  - `lower case and spaces around the code work; unknown, ended and not started are refused with the spec's words, nothing held` — `" tan88 "` ok; `"NOPE99"` and `"TAN 88"` → `UNKNOWN_CODE`; ended → `ENDED_CODE`; starting `2027-01-01` → `This membership starts on 1 January 2027.`; each refusal has `code: "MEMBER_CODE"`, no new order, no reserved stock, the coral still AVAILABLE.
  - `a code ended after Apply is refused at Pay and nothing is held` — `previewMemberCode` ok, then `endMember`, then `placeOrder` with the code → `ENDED_CODE`; the same for a changed code → `UNKNOWN_CODE`.
  - `the end day is a Singapore day` — membership ending `2027-12-07`; `placeOrder` with `now = 2027-12-07T15:59:59Z` ok; with `2027-12-07T16:00:00Z` → `ENDED_CODE` (fake timers on `Date`, as the existing date tests do).
  - `a later change never alters a placed order` — place with 10%, then `updateMember` to 20%, `setMemberCoverage`, `changeMemberCode` → the order's `discountCents`, `memberCode`, `memberRatePercent`, `memberCovers` are unchanged.
  - `the same idempotency key with another code is BAG_CHANGED` and `a discountCents sent by the page is ignored`.
  - `the preview shows the discount and what isn't covered, never the member's details` — `JSON.stringify(result)` contains neither the name, email nor phone; `uncovered` names the coral; `text === "Member code applied: 15% off additives"`.
  - `the 11th code check in 15 minutes is refused, through Apply or Pay` — with `jar.ip` fixed: 6 `checkMemberCodeAction` + 4 `placeOrderAction` with a code → the next of either → `"Too many attempts. Please wait 15 minutes and try again."`; `placeOrderAction` without a code is unaffected.
- [ ] **Step 2: Guards.** In `tests/unit/guards.test.ts` `PUBLIC_ACTIONS` add `src/modules/checkout/actions.ts#checkMemberCodeAction` with `mustUse` `[/const ip = clientIp\(await headers\(\)\);/, /if \(!\(await limitRequest\(`member-code:\$\{limiterKey\(ip\)\}`, 10, 15 \* 60_000\)\)\.ok\)\s+return/, /return previewMemberCode\(input\)/]` and `alsoCheck` on `src/modules/memberships/checkout.ts` for the select list (`/select: \{ id: true, code: true, ratePercent: true, coversAll: true, coverSectionIds: true, startsOn: true, endsOn: true, endedAt: true \}/` or the equivalent raw `SELECT` column list); add to `placeOrderAction`'s `mustUse` the `member-code:` bucket line.
- [ ] **Step 3: Run** `npm run test:integration -- place-order` and `npm test -- guards` → FAIL.
- [ ] **Step 4: Implement** the interfaces above. Add the step-0 membership `FOR SHARE` to the lock-order comment at the top of `service.ts` and to ADR 0006 (admin membership writes lock only that row, so no cycle).
- [ ] **Step 5: Run** `npm run test:integration -- place-order webhook order-access` and `npm test` → PASS (existing checkout tests unchanged).
- [ ] **Step 6: Commit** `Memberships 3: server pricing with a member code, the preview and its own rate limit`.

### Task 4: The Member code field at checkout

**Files:**
- Create: `src/app/(store)/checkout/MemberCode.tsx` (client)
- Modify: `src/app/(store)/checkout/CheckoutForm.tsx`
- Test: `tests/e2e/checkout-journeys.cjs`

**Interfaces:**
- Consumes: `checkMemberCodeAction`, `placeOrderAction` (`memberCode`, refusal code `MEMBER_CODE`) from Task 3.
- Produces: `MemberCode({ lines, applied, onApplied, onRemoved, error })` where `applied: { code: string; text: string; ratePercent: number; discountCents: number; uncovered: string[] } | null`.
- Behaviour: in the order summary (`<aside>`), between the bag lines and the totals: label "Member code" (`#member-code`), an **Apply** button (`type="button"`); Enter in the field applies and never submits the form. Applied: a `role="status"` line with `text`, a **Remove** button, and when `uncovered` is not empty `uncoveredText(uncovered)` (`The member discount doesn't cover: CF-SPS-0142.`). The totals gain `Member discount (10%)` `−S$x` between Subtotal and Delivery; `total = subtotalCents − discountCents + deliveryCents`, so **Pay** shows it. A refusal shows under the field (`role="alert"`, linked by `aria-describedby`). When the bag shape changes while applied, the code is checked again; a refusal then clears it. `placeOrderAction` gets `memberCode` only while applied; a `MEMBER_CODE` refusal clears the applied code and shows the words under the field. Changing the applied code resets `attemptKey`. The bag drawer is unchanged.

- [ ] **Step 1: Journey fixtures.** At the start of `tests/e2e/checkout-journeys.cjs`, insert with `q` (idempotent, `ON CONFLICT DO NOTHING`): `TAN88` 10% Everything, active today; `OLD12` ended (ends yesterday); `DRY15` 15% covering the Equipment and Additives top-level ids (`SELECT id FROM "Category" WHERE "parentId" IS NULL AND slug IN ('equipment','additives')`); each with its `MembershipCode` row.
- [ ] **Step 2: Write four failing checks:**
  - `Member code: valid, applied with Enter, removed and applied again; HitPay is asked for the discounted total` — glue ×2 + alkalinity kit by delivery (items 6000); type `tan88`, press Enter → no hold panel opens, status `Member code applied: 10% off items`, line `Member discount (10%)` `−S$6.00`, Pay `S$69.00`; Remove → line gone, Pay `S$75.00`; Apply again; pay; the panel shows `S$69.00`; confirmation shows `Member discount (10%)`; the order row has `discountCents` 600 and `memberCode` `TAN88`; the customer email payload in `EmailOutbox` has `memberDiscount.ratePercent` 10.
  - `Member code: unknown` — `NOPE99` → `We don't recognise this code. Check it, or ask us in the shop.`; no discount line.
  - `Member code: ended` — `OLD12` → `This membership has ended. Ask us in the shop to renew it.`
  - `Member code: covers some items` — an available coral + glue with `DRY15` → `Member code applied: 15% off equipment and additives`, `The member discount doesn't cover: <coral code>.`, discount `−S$1.80` (15% of 1200); pay; order `discountCents` 180.
  Extend the existing axe check to run once with a code applied, and the phone check to apply a code without sideways scrolling.
- [ ] **Step 3: Run** (server per CLAUDE.md: `DATABASE_URL=$DATABASE_URL_TEST HITPAY_API_BASE=http://localhost:4010 HITPAY_API_KEY=e2e-hitpay-key HITPAY_WEBHOOK_SALT=e2e-hitpay-salt HOLD_MINUTES=1 EMAIL_TRANSPORT=log npm start` after `npm run build`), then `DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup` and `DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 node tests/e2e/checkout-journeys.cjs` → the four new checks FAIL. (The email payload field arrives in Task 6; until then that one assertion is the only failure left after Step 4.)
- [ ] **Step 4: Implement** `MemberCode.tsx` and the `CheckoutForm` changes.
- [ ] **Step 5: Run** the checkout journeys (also `BROWSER=webkit`) and `BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs` → PASS except the email assertion; `node scripts/check-contrast.mjs`, `npm run lint`, `npm run typecheck` clean.
- [ ] **Step 6: Commit** `Memberships 4: Member code field with Apply and Remove at checkout`.

### Task 5: Customers › Members in the admin, and the Staff switch

**Files:**
- Create: `src/app/admin/(app)/customers/CustomersTabs.tsx`, `src/app/admin/(app)/customers/members/page.tsx`, `members/new/page.tsx`, `members/[id]/page.tsx`, `members/MemberForm.tsx` (client), `members/[id]/MemberActions.tsx` (client), `src/modules/memberships/export.ts`, `src/app/api/members/export/route.ts`
- Modify: `src/app/admin/(app)/customers/page.tsx` (tabs), `src/app/admin/(app)/settings/StaffPermissions.tsx` (switch)
- Test: `tests/integration/memberships.test.ts`, `tests/e2e/admin-journeys.cjs`

**Interfaces:**
- Consumes: Task 2 service, actions and query.
- Produces: `exportMembers(actor, query): Promise<Result<{ file: Buffer; filename: string }>>` — `customers.export`; the list's rows in its order, through `writeWorkbook`, money as `money`, days as `date`; audit `member.exported` (no personal data). Route `GET /api/members/export` mirrors `src/app/api/customers/export/route.ts` (`apiActor`, `isActorAllowed(actor, "customers.export")`, 404 otherwise).
- Pages: tabs "Online customers" (`/admin/customers`) and "Members" (`/admin/customers/members`) on both lists. Members list (`requirePermission("customers.view")`): columns name, email, phone, code (Plex Mono), rate, covers, start, end, status, orders, saved; search, `ColumnMenu`/`FilterPanel`/`FilterChips` filters for status, ends, rate; cards below `lg`; **Add member** only with `members.manage`; **Export to Excel** only with `customers.export`. A removed member shows "Details removed" for the name. New (`requirePermission("members.manage")`): full name, email, phone, code (suggested from the name with `suggestCode` when the field is still empty), rate, start (today), end (`yearLessADay`), staff note; the Covers choice (Everything, or ticks for each top-level category) only with `members.coverage`. Detail (`requirePermission("customers.view")`): details, past codes, every order with the code (links to `/admin/orders/<number>`), and the actions the viewer may use: Edit, Change code, Renew, End now (reason), Covers (Owner), Remove details (Owner, ended only, type the code).
- Settings: a fourth switch `manageMembers`, label "Manage members", hint "Add, edit, renew and end memberships, and change their codes. Only the Owner chooses what a membership covers."

- [ ] **Step 1: Failing tests.** Integration: `the members export is the Owner's, rows as listed, audited` (staff → `"Only the Owner can export customer data."`; owner → workbook with the list's ids in order; audit row without names). Admin journeys (`tests/e2e/admin-journeys.cjs`), five checks:
  - `Staff add a member; the code is suggested and saved in capitals; it shows as Active` — fill name `Tan Wei Ming`, the code field shows `TAN` + two digits; replace with `tan88`, rate 10, phone; save → list row `TAN88`, `Active`, ends a year less a day from today; the audit has `member.added`.
  - `Staff see no Covers choice; the Owner sets Equipment and Additives` — staff's new and detail pages have no Covers controls; owner ticks Equipment and Additives on TAN88 → list shows `Equipment, Additives`; audit `member.coverage_changed`.
  - `Change code, Renew and End now` — owner changes TAN88 → TAN99 (detail lists TAN88 under past codes); Renew moves the end on by a year; End now with a reason → `Ended`; Remove details (type the code) → name reads `Details removed`.
  - `The Owner turns off Manage members; Staff can still see members but not add them` — Settings switch off → staff list has no **Add member**, `/admin/customers/members/new` refused (the existing not-allowed screen); switch back on.
  - `Members filter and export (Owner)` — status filter `Ended` shows only ended ones; the export downloads an `.xlsx`.
- [ ] **Step 2: Run** `npm run test:integration -- memberships`, then (server started with `DATABASE_URL=$DATABASE_URL_TEST`) `DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup` and `BASE_URL=http://localhost:3000 node tests/e2e/admin-journeys.cjs` → new checks FAIL.
- [ ] **Step 3: Implement** the export, route, tabs, pages, form, actions UI and the Settings switch.
- [ ] **Step 4: Run** the same, plus `BROWSER=webkit` for the admin journeys, `npm test -- guards`, `npm run lint`, `npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `Memberships 5: Customers › Members (list, add, change code, renew, end, covers, export) and the Staff switch`.

### Task 6: The discount on orders, emails, reports, Overview, PDPA and launch

**Files:**
- Modify: `src/modules/orders/read.ts`, `src/app/admin/(app)/orders/[number]/page.tsx`, `src/app/admin/(app)/orders/[number]/packing-slip/page.tsx`, `src/modules/orders/export.ts`
- Modify: `src/modules/checkout/order-email.ts`, `src/modules/email/templates.ts`, `src/modules/checkout/order-access.ts` (`ConfirmationView`), `src/app/(store)/checkout/confirmation/page.tsx`, `src/modules/checkout/lookup.ts` and the lookup page
- Modify: `src/modules/reports/common.ts` (`paidOrdersSql` adds `o."memberCode" IS NOT NULL AS "withMember"`), `src/modules/reports/sales.ts`, `src/modules/reports/export.ts`, `src/app/admin/(app)/reports/page.tsx`
- Modify: `src/modules/overview/service.ts`, `src/app/admin/(app)/page.tsx`
- Modify: `src/modules/customers/export.ts` (PDPA), `src/modules/launch/clear-test-orders.ts`
- Test: `tests/unit/email-templates.test.ts`, `tests/integration/orders.test.ts`, `reports.test.ts`, `overview.test.ts`, `customers.test.ts`, `launch-clear-test-orders.test.ts`, `order-access.test.ts`

**Interfaces:**
- Consumes: the Order snapshot columns (Task 1), orders placed with codes (Task 3).
- Produces:
  - `getOrder(...).order.member: { id: string; code: string; ratePercent: number } | null`. Admin order page: `Member discount, code TAN88 (10%)` `−S$16.30`, the code linking to `/admin/customers/members/<id>` (replaces the generic "Discount" row when a member code is set). Packing slip: a line `Member discount (10%)` with no amount (the slip shows no prices).
  - `OrderForEmail` gains `discountCents`, `memberCode`, `memberRatePercent`; `OrderEmailPayload.memberDiscount?: { ratePercent: number; code: string; cents: number }` (absent without a code, and on payloads queued before). Templates add a row after Subtotal: customer emails `Member discount (10%)`, the owner's `order-new-owner` `Member discount, code TAN88 (10%)`, value `−S$x`, in HTML and text.
  - `ConfirmationView.memberDiscount: { ratePercent: number; cents: number } | null` and the same on `OrderSummary` (lookup), shown as `Member discount (10%)` `−S$x`.
  - `SectionsReport.memberCodeOrders: number` (paid orders in the range with a member code); the page shows `Orders with a member code` with the count below the table; the sections export adds that row (quantity = count, amount empty). The existing Discounts row needs no change: it fills from `discountCents`.
  - Orders export gains `Discount` (money) and `Member code` (text) after Total.
  - `NeedsAttention.membersEndingSoon: number | null` (null without `customers.view`; usable memberships whose `endsOn` is within `ENDING_SOON_DAYS`) and `links.membersEndingSoon = "/admin/customers/members?status=ENDING_SOON"`; the Overview shows `2 memberships end in the next 14 days` (`1 membership ends …`) only when the count is above 0.
  - PDPA export JSON gains `memberships`: every membership whose `email` equals the customer's email, with its past codes.
  - Launch clear: memberships and their codes are kept; `ClearPlan.kept.memberships: number`.

- [ ] **Step 1: Failing tests:**
  - `email-templates`: `a member discount shows on customer and owner emails; old payloads have no row` — customer HTML/text contain `Member discount (10%)` and `−S$16.30` and not `TAN88`; owner contains `Member discount, code TAN88 (10%)`; a payload without `memberDiscount` renders exactly as before.
  - `orders`: `the order view carries the member code and links to the member`; `the export has Discount and Member code`.
  - `order-access`: `the confirmation and the lookup show the member discount`.
  - `reports`: `discounts land in the Discounts row and orders with a member code are counted` — two paid supplied orders, one with `discountCents` 1630 → Discounts row `amountCents` −1630, rows still add up to the gross, `memberCodeOrders` 1; the export has the row.
  - `overview`: `memberships ending in the next 14 days are counted, for those who can see customers` — ends today+13 counted, today+14 not, ended not; a viewer without `customers.view` gets null.
  - `customers`: `the PDPA export includes a membership with the same email`.
  - `launch-clear-test-orders`: `memberships and their codes stay; their test orders go` — no FK error, `kept.memberships` 1.
- [ ] **Step 2: Run** `npm test -- email-templates` and `npm run test:integration -- orders order-access reports overview customers launch-clear` → FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** the same → PASS; then the checkout journeys again (the email payload assertion from Task 4 now passes) and `DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup` + `DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 node tests/e2e/orders-journeys.cjs` and the admin journeys → PASS.
- [ ] **Step 5: Commit** `Memberships 6: the member discount on orders, emails, confirmation, reports, Overview, PDPA and launch`.

### Task 7: Notes for the owner and the developer

**Files:**
- Modify: `CLAUDE.md` (Current stage line "Memberships built (8 Dec), awaiting the owner's look"; journey counts 17 → 21 checkout, 39 → 44 admin; Where things live: `src/modules/memberships/`), `docs/HANDOVER.md` (Done so far + open items), `docs/design-issues-for-review.md` (new `## Memberships (8 Dec, memberships design)` with what was built and the rulings below), `docs/guide/daily.md` (`## Members`: look up, add, renew, change a code, end), `docs/guide/owner.md` (`## Memberships`: covers, the Manage members switch, Remove details; one line under "What Staff may do"), `docs/launch-checklist.md` (Needs the owner: enter current members and give each their code before launch)
- Test: `tests/unit/guide-markdown.test.ts`

- [ ] **Step 1:** Write the guide sections in the Help markdown subset only (headings, paragraphs, `- `/`1. ` lists, bold, code, links).
- [ ] **Step 2: Run** `npm test -- guide-markdown policies` and `npm run format:check` → PASS; open `/admin/help` as Staff and as the Owner and read the new sections.
- [ ] **Step 3:** Rulings to record in `design-issues-for-review.md` (each with "cost if wrong"): Developer has no `members.manage`; the four statuses (adds "Starts later"); Members list shows email to everyone with `customers.view`; export is the Owner's (`customers.export`); packing slip shows the words without an amount; the lookup page shows the discount too; Pay also draws from the code bucket; members' audit rows name changed fields, not values; renewing a membership with removed details is refused; email or phone, at least one, is required; edit changes details and rate, dates only through Renew and End; memberships survive the launch clear.
- [ ] **Step 4: Full check:** `npm run lint && npm run format:check && npm run typecheck && npm test && npm run test:integration`; `npm run build && npm run check:security`.
- [ ] **Step 5: Commit** `Memberships 7: handover, review notes and the training guide`.
