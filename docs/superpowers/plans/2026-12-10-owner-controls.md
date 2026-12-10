# Owner controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Owner deletes catalogue items nothing depends on (and renames or hides the four groups), and edits the shop's details in **Settings → Store details**, which the shop, checkout, emails and policy pages then use.

**Architecture:** Each delete is one service function per thing (categories, brands, species, products, sizes, corals) behind a new `catalog.delete` permission: one transaction, the writers' locks in ADR 0006 order, the rule re-checked under them through one pure rules file (`delete-rules.ts`), one `AuditLog` row, photo files removed after commit with `deleteQuietly`. Store details are one `Setting` row (`store`), read field by field over the code defaults in `src/config/placeholders.ts` by a new `src/modules/store-details/` module (pure rules, a 5-second cached server read like outlets, a service with audit); every former reader of `store`/`fulfilment`/`policyDrafts` takes the stored values (server reads, client props), and checkout prices the delivery fee and hashes the livestock terms from a read inside the order's transaction.

**Tech Stack:** Next.js 16 App Router, TypeScript, Prisma 7 on PostgreSQL 17, zod, Better Auth, Vitest (unit + integration), Playwright journeys (`tests/e2e/*.cjs`).

**Spec:** `docs/superpowers/specs/2026-12-10-owner-controls-design.md`

## Global Constraints

- Money is integer cents (SGD). The form takes dollars; `parseDollars` (`src/lib/money.ts`) converts; only cents are stored. Fee 0 to 20000 cents; free-from 0 to 500000 cents; **free-from 0 means never free** (spec Part 2).
- Every admin page calls `await requirePermission(...)`; every server action calls `requireActor()` then a service that re-checks with `requireCan` and writes `AuditLog` in the same transaction (`tests/unit/guards.test.ts`). Hiding a button is a courtesy only.
- New permission `catalog.delete`: OWNER and DEVELOPER base permissions, never a Staff switch, never grantable. Every delete in this plan requires it; Staff keep archive and hide.
- Store details read and save with `settings.manage` (today: Owner only; see ruling 1 at the end).
- Never hard-delete anything an `OrderItem`, a `Payment` or a hold (`StockReservation`, `InventoryItem.reserved > 0`, `Specimen.reservedOrderId`, status `RESERVED`) points at. Past orders, receipts and the Sales and Livestock reports read the same after any delete.
- A coral ID is never reused: no delete touches `SpecimenSequence`.
- The four groups (Corals, Marine life, Equipment, Additives; `parentId = null`) are never deleted, never added; rename changes `name` only, never `slug`.
- Lock order is ADR 0006: outlet → membership → product (share for stock/checkout writers, update for catalogue edits) → stock rows ascending id → unique pieces. Deletes take the catalogue-edit locks (`FOR UPDATE` on the thing deleted) and read state only after the locks.
- Photo files are removed only after the transaction commits, with `deleteQuietly` (`src/modules/media/storage.ts`); a storage failure is logged and never undoes a delete.
- Each delete writes exactly one `AuditLog` row whose `before` names what went (name, SKUs, stock per outlet, photo count as listed per task) and `after` is empty.
- No secrets in client code; HitPay, Resend and R2 keys never appear in Store details.
- Policy wording stays in `src/modules/policies/content.ts`; only the blanks (Q18 to Q23) are editable. A blank field shows today's code value, with "to be confirmed" exactly as today.
- Admin look is Deep sea: components from `src/components/ui/` (`Button` incl. `variant="danger"`, `Dialog`/`DialogContent`, `Alert`, `Input`, `Label`, `Card`), Newsreader page titles, gold primary buttons, `field` borders. Plain, concrete copy; no triplets; sentence case.
- No new dependency, no new paid service, no `migrate reset`. The one migration is hand-written SQL applied with `npm run db:deploy` (tests use `migrate deploy`).
- `git add <paths>` only, never `git add -A`. Commit messages end with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_011tXvXLqJBqgGX9jCPADsfS`.
- After each task: `npm run typecheck`, `npm run lint`, `npm test`, and the task's integration file with `npm run test:integration -- <file>` all pass.

## Review Focus

1. **A delete sent twice** (double tap, two tabs): the second call returns `{ ok: false, error: "That … no longer exists." }`, never a 500. Tested in Tasks 1 to 4.
2. **A stored `store` row with junk or an older shape** (a field of the wrong type, a negative fee, a `javascript:` link, a slot like "noon"): that field falls back to its code default and the shop renders. Tested in Task 5 (`readStored`).
3. **The database is down** while a shop page needs store details (footer, policy pages): the page renders with the code defaults, as it does for outlets. Tested in Task 5 (`storeDetailsIfAvailable`).
4. **A deleted product or coral is still in a shopper's bag**: the bag drops the line and counts it as removed, no error. Tested in Tasks 3 and 4 (`resolveBag`).
5. **Unsafe or malformed contact input** (an `http://` or `javascript:` social link, an email with a space, a phone with letters): refused with the field's plain message, nothing saved. Tested in Task 5.

---

### Task 1: `catalog.delete`, category delete, group rename and hide

**Files:**
- Modify: `src/modules/auth/permissions.ts` (add `"catalog.delete"` to `Permission`, OWNER and DEVELOPER `BASE`)
- Create: `src/modules/catalog/delete-rules.ts` (pure: messages and block rules for every delete)
- Modify: `src/modules/catalog/categories.ts` (`deleteCategory`; `CategoryNode.deleteBlock`, `CategoryNode.isGroup`; `createCategory` locks the parent `FOR SHARE`)
- Modify: `src/modules/catalog/actions.ts` (`deleteCategoryAction`)
- Modify: `src/app/admin/(app)/categories/page.tsx`, `CategoryTree.tsx` (bin icon per row; Rename and eye on group rows)
- Create: `src/lib/shop-groups.ts` (pure), `src/modules/storefront/groups.ts` (server read)
- Modify: `src/app/(store)/layout.tsx`, `src/components/store/Header.tsx`, `src/components/store/Footer.tsx`, `src/app/(store)/page.tsx` (group links follow name and hidden)
- Test: `tests/unit/permissions.test.ts`, `tests/unit/delete-rules.test.ts` (create), `tests/unit/shop-groups.test.ts` (create), `tests/integration/catalog-delete.test.ts` (create)

**Interfaces:**
- Produces (`delete-rules.ts`, no imports beyond types):
  - `export const NO_DELETE = "You don't have permission to delete.";`
  - `export const GROUP_KEPT = "The four groups can't be deleted. Rename or hide it instead.";`
  - `export function categoryDeleteBlock(c: { isGroup: boolean; childCount: number; productCount: number }): string | null` → `GROUP_KEPT`; else when `childCount + productCount = N > 0`: `` `Move or delete its ${N} item${N === 1 ? "" : "s"} first.` ``; else `null`. (Corals sit under species, which are products, so N covers them.)
  - `export function brandDeleteBlock(b: { productCount: number }): string | null` → `` `Used by ${n} product${s}.` ``
  - `export function speciesDeleteBlock(s: { coralCount: number; orderCount: number }): string | null` → coralCount first: `` `Delete or move its ${n} coral${s} first.` ``; then `ordered(orderCount)`.
  - `export function productDeleteBlock(p: { orderCount: number; held: boolean }): string | null` → `ordered(orderCount)` first, then `HELD`.
  - `export function sizeDeleteBlock(v: { orderCount: number; held: boolean; lastSize: boolean }): string | null` → ordered, `HELD`, then `LAST_SIZE`.
  - `export function coralDeleteBlock(c: { orderCount: number; status: string; reservedOrderId: string | null }): string | null` → `HELD` when status `RESERVED` or `reservedOrderId`; then `` "In an order, so it can't be deleted. Use its statuses instead." `` when orderCount > 0; then `SOLD_KEPT` when status `SOLD`.
  - Constants: `ordered(n)` = `` `In ${n} order${n === 1 ? "" : "s"}, so it can only be archived.` ``; `HELD = "Held in a checkout right now, so it can't be deleted."`; `LAST_SIZE = "A product needs at least one size. Delete the product instead."`; `SOLD_KEPT = "Sold in store, so it stays as the record of the sale."`
- Produces (`categories.ts`): `export function deleteCategory(actor: Actor, input: unknown): Promise<Result>` (input `{ id }`); `CategoryNode` gains `isGroup: boolean` and `deleteBlock: string | null`.
- Produces (`src/lib/shop-groups.ts`, pure): `export type GroupSlug = "corals" | "marine-life" | "equipment" | "additives"`; `export type ShopGroup = { slug: GroupSlug; name: string; hidden: boolean }`; `export function groupShown(groups: ShopGroup[], slug: GroupSlug): boolean` (true when the group is missing from the list); `export function groupLabel(groups: ShopGroup[], slug: GroupSlug, menuWord: string): string` (returns `menuWord` while the stored name equals the `BASE_CATALOGUE` name for that slug, else the stored name).
- Produces (`src/modules/storefront/groups.ts`, server-only): `export async function groupsIfAvailable(): Promise<ShopGroup[]>` (top-level categories by slug; `[]` when the database is down, so every link shows with today's words).

- [ ] **Step 1: Write the failing unit tests**

`tests/unit/permissions.test.ts`: add `"catalog.delete": [true, true, false],` to `expected`, and a test `"catalog.delete is never a Staff switch or a grant"`: `can(user("STAFF"), "catalog.delete", { viewRevenue: true, publish: true, changePrices: true, manageMembers: true })` is false; `can(user("DEVELOPER", { grantedPermissions: ["catalog.delete"] }), "catalog.delete")` is true (base) and `can(user("DEVELOPER", { status: "DISABLED" }), "catalog.delete")` is false.

`tests/unit/delete-rules.test.ts`, one test per function, each asserting the exact strings above, e.g.:

```ts
expect(categoryDeleteBlock({ isGroup: true, childCount: 0, productCount: 0 })).toBe(GROUP_KEPT);
expect(categoryDeleteBlock({ isGroup: false, childCount: 1, productCount: 2 })).toBe("Move or delete its 3 items first.");
expect(categoryDeleteBlock({ isGroup: false, childCount: 0, productCount: 1 })).toBe("Move or delete its 1 item first.");
expect(categoryDeleteBlock({ isGroup: false, childCount: 0, productCount: 0 })).toBeNull();
expect(productDeleteBlock({ orderCount: 1, held: true })).toBe("In 1 order, so it can only be archived.");
expect(productDeleteBlock({ orderCount: 0, held: true })).toBe("Held in a checkout right now, so it can't be deleted.");
expect(sizeDeleteBlock({ orderCount: 0, held: false, lastSize: true })).toBe("A product needs at least one size. Delete the product instead.");
expect(coralDeleteBlock({ orderCount: 0, status: "SOLD", reservedOrderId: null })).toBe("Sold in store, so it stays as the record of the sale.");
expect(coralDeleteBlock({ orderCount: 0, status: "AVAILABLE", reservedOrderId: "o1" })).toBe("Held in a checkout right now, so it can't be deleted.");
expect(speciesDeleteBlock({ coralCount: 2, orderCount: 0 })).toBe("Delete or move its 2 corals first.");
expect(brandDeleteBlock({ productCount: 1 })).toBe("Used by 1 product.");
```

`tests/unit/shop-groups.test.ts`: `groupLabel([{ slug: "marine-life", name: "Marine life", hidden: false }], "marine-life", "Marine Life")` is `"Marine Life"`; with name `"Ocean life"` it is `"Ocean life"`; `groupShown([], "equipment")` is true; hidden → false.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm test -- tests/unit/permissions.test.ts tests/unit/delete-rules.test.ts tests/unit/shop-groups.test.ts`
Expected: FAIL (`catalog.delete` not a permission; modules not found).

- [ ] **Step 3: Add the permission, `delete-rules.ts` and `shop-groups.ts`**

- [ ] **Step 4: Run the unit tests to verify they pass**

Run: `npm test -- tests/unit/permissions.test.ts tests/unit/delete-rules.test.ts tests/unit/shop-groups.test.ts`
Expected: PASS

- [ ] **Step 5: Write the failing integration tests**

Create `tests/integration/catalog-delete.test.ts` with the `brands.test.ts` scaffold (`resetData`, `seed(db)`, `owner`, `staff`, `developer` from `createUser`, an `ok()` helper). `describe("categories and groups")`:

- `"the Owner deletes an empty sub-category; one audit row names it"`: create a sub-category under Equipment (`createCategory` as Staff), `deleteCategory(actorOf(owner), { id })` is `{ ok: true }`, the row is gone, one `AuditLog` with `action: "category.deleted"`, `entityType: "category"`, `before` matching `{ name, slug, parentId, specimenCode: null, status: "ACTIVE" }`.
- `"Staff are refused; a Developer may delete"`: Staff → `{ ok: false, error: NO_DELETE }`, row still there, no audit row; Developer → ok.
- `"a category with sub-categories or products says why"`: a category with one child → `{ ok: false, error: "Move or delete its 1 item first." }`; the seeded SPS category → refusal starting `"Move or delete its "`.
- `"the four groups can't be deleted"`: for each of `corals`, `marine-life`, `equipment`, `additives` → `{ ok: false, error: GROUP_KEPT }`.
- `"an emptied coral category goes, and its used code is never given again"`: create coral category `ZZT` under Corals, issue one ID by setting `SpecimenSequence` `{ prefix: "ZZT", nextValue: 2 }` (as `catalog.test.ts` does for spent codes), delete the category (ok), then `createCategory(actorOf(owner), { parentId: corals.id, name: "New", code: "ZZT" })` is `{ ok: false, error: "That code was used for earlier IDs and can't be reused." }` and the sequence row still has `nextValue: 2`.
- `"a group renames and hides; its slug never changes"`: `renameCategory` on Equipment to `"Gear"` → name `"Gear"`, slug `"equipment"`; `setCategoryHidden` hidden true → status `HIDDEN`; both audited as today (`category.renamed`, `category.hidden`).
- `"deleting twice says it no longer exists"`: second `deleteCategory` → `{ ok: false, error: "That category no longer exists." }`.
- `"the tree carries each row's delete block"`: `listCategoryTree(actorOf(owner))` → the Equipment group node has `isGroup: true`, `deleteBlock: GROUP_KEPT`; an empty child has `deleteBlock: null`.

- [ ] **Step 6: Run them to verify they fail**

Run: `npm run test:integration -- tests/integration/catalog-delete.test.ts`
Expected: FAIL (`deleteCategory` is not exported)

- [ ] **Step 7: Implement `deleteCategory(actor, input)` in `categories.ts`**

`requireCan(actor, "catalog.delete", NO_DELETE)`; parse `{ id }`; in one transaction: `SELECT id FROM "Category" WHERE id = ${id} FOR UPDATE`; load (else refuse `"That category no longer exists."`); counts `tx.category.count({ where: { parentId: id } })` and `tx.product.count({ where: { categoryId: id } })`; refuse with `categoryDeleteBlock({ isGroup: c.parentId === null, ... })`; `tx.category.delete`; audit `category.deleted` with `before` above. Map a Prisma `P2003` from the delete (a product moved in at that moment) to `refuse("Move or delete its items first.")`. Never touch `SpecimenSequence`.

Also in `createCategory`, before reading the parent: `SELECT id FROM "Category" WHERE id = ${data.parentId} FOR SHARE`, because `Category_parentId_fkey` is `ON DELETE SET NULL` and a child created during a parent's delete would otherwise become a top-level group. In `listCategoryTree`, set `isGroup` and `deleteBlock` with `categoryDeleteBlock({ isGroup, childCount: children.length, productCount: c._count.products })`.

Add `deleteCategoryAction(input)` to `actions.ts` (`requireActor`, service, `revalidatePath("/admin/categories")`).

- [ ] **Step 8: Run the integration tests to verify they pass**

Run: `npm run test:integration -- tests/integration/catalog-delete.test.ts tests/integration/catalog.test.ts`
Expected: PASS

- [ ] **Step 9: The Categories screen**

`page.tsx` passes `canDelete={await isActorAllowed(actor, "catalog.delete")}` to `CategoryTree`. In `CategoryTree.tsx`: each non-group row gets a bin icon button (`Trash2`, `aria-label={`Delete ${node.name}`}`) beside the eye when `canDelete`; it opens a `Dialog` titled `` `Delete ${node.name}?` `` with description `"It comes off the Categories list for good. Nothing else is removed."` and a `variant="danger"` button "Delete category". The bin shows on every non-group row; when `node.deleteBlock` is set, the dialog shows that reason (`text-[13px] text-fg-2`) and only a Close button. Group rows (depth 1) get Rename and the eye with the same actions the other rows use, and no bin.

- [ ] **Step 10: The shop's menus follow the groups**

`(store)/layout.tsx` reads `const groups = await groupsIfAvailable()` beside the outlets and passes `groups` to `Header` and `Footer`. `Header.tsx`: the Corals, Marine Life and Equipment items map to slugs `corals`, `marine-life`, `equipment`; drop an item when `!groupShown`, label with `groupLabel(groups, slug, <today's word>)`. `Footer.tsx`: the Shop column (coral links) drops when Corals is hidden; the Marine Life column title uses `groupLabel(..., "marine-life", "Marine Life")` and drops when hidden; in the Equipment column, the Equipment and Additives links each drop when hidden (labels via `groupLabel`), and the column drops when both are. `(store)/page.tsx`: the Marine life links (around line 77) and the Additives link (around line 89) drop when their group is hidden. Pages of hidden groups behave as today (their listings are already empty).

- [ ] **Step 11: Run all checks**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 12: Commit**

```bash
git add src/modules/auth/permissions.ts src/modules/catalog/delete-rules.ts src/modules/catalog/categories.ts src/modules/catalog/actions.ts "src/app/admin/(app)/categories" src/lib/shop-groups.ts src/modules/storefront/groups.ts "src/app/(store)/layout.tsx" "src/app/(store)/page.tsx" src/components/store/Header.tsx src/components/store/Footer.tsx tests/unit/permissions.test.ts tests/unit/delete-rules.test.ts tests/unit/shop-groups.test.ts tests/integration/catalog-delete.test.ts
git commit -m "feat(catalog): catalog.delete, delete an empty category, rename and hide the groups"
```

---

### Task 2: Brand and species delete

**Files:**
- Modify: `src/modules/catalog/brands.ts` (`deleteBrand` moves to `catalog.delete`, message from `brandDeleteBlock`)
- Modify: `src/modules/catalog/species.ts` (`deleteSpecies`; `getSpecies` returns `deleteBlock`)
- Modify: `src/modules/catalog/actions.ts` (`deleteSpeciesAction`)
- Modify: `src/app/admin/(app)/brands/page.tsx`, `BrandList.tsx` (`canDelete` prop)
- Modify: `src/app/admin/(app)/species/[id]/page.tsx`, `src/app/admin/(app)/species/SpeciesForm.tsx` (Danger section)
- Test: `tests/integration/brands.test.ts`, `tests/integration/catalog-delete.test.ts`

**Interfaces:**
- Consumes: `NO_DELETE`, `brandDeleteBlock`, `speciesDeleteBlock` (Task 1); `lockProduct` (`product-common.ts`); `deleteQuietly`.
- Produces: `export function deleteSpecies(actor: Actor, input: unknown): Promise<Result>` (input `{ id }`); `getSpecies(...).species.deleteBlock: string | null`; `deleteSpeciesAction(input)`.

- [ ] **Step 1: Update and add the failing tests**

`tests/integration/brands.test.ts`: the delete calls run as `owner`; the used brand's refusal becomes `{ ok: false, error: "Used by 2 products." }`; add `expect(await deleteBrand(actorOf(staff), { id: b.id })).toEqual({ ok: false, error: NO_DELETE })` before the Owner's delete.

`catalog-delete.test.ts`, `describe("brands and species")`:
- `"a species with no corals and no orders goes with its photos; the audit row names it"`: create a species (`createSpecies` as Owner) and give it one `ProductImage` row (`r2KeyBase: "test/species-photo"`, as `media.test.ts` creates rows); `deleteSpecies(actorOf(owner), { id })` ok; product and image rows gone; audit `{ action: "species.deleted", entityType: "species", entityId: id }` with `before` matching `{ name, scientificName, categoryId, photos: 1 }`.
- `"a species with corals says how many"`: a seeded species with corals → `{ ok: false, error: "Delete or move its N corals first." }` with N from `db.specimen.count`.
- `"a species on an order can only be archived"`: create a species with no corals and add one `OrderItem` row to a seeded order with `productId: species.id` and no specimen → `{ ok: false, error: "In 1 order, so it can only be archived." }`.
- `"Staff are refused, and a second delete says it no longer exists"`: Staff → `NO_DELETE`; after the Owner's delete, again → `{ ok: false, error: "That species no longer exists." }`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run test:integration -- tests/integration/brands.test.ts tests/integration/catalog-delete.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement**

`deleteBrand`: `requireCan(actor, "catalog.delete", NO_DELETE)`; keep its `FOR UPDATE` and count; refuse with `brandDeleteBlock`; `before: { name, slug }`.

`deleteSpecies`: `requireCan(actor, "catalog.delete", NO_DELETE)`; parse `{ id }`; transaction (`TX` options from `product-common.ts`): `lockProduct(tx, id)` (a new coral takes this row `FOR SHARE`, so it waits or is seen); load `findFirst({ where: { id, inventoryModel: "SPECIMEN" } })` else `"That species no longer exists."`; counts `specimen.count({ productId })`, `orderItem.count({ productId })`; refuse with `speciesDeleteBlock`; collect `productImage` keys, `deleteMany` images by `productId`, delete product; audit (entityType `"species"`, the file's existing `audit` helper). After commit `deleteQuietly` each key. `getSpecies` adds `deleteBlock` from the same counts.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test:integration -- tests/integration/brands.test.ts tests/integration/catalog-delete.test.ts tests/integration/catalog.test.ts`
Expected: PASS

- [ ] **Step 5: The screens**

Brands page passes `canDelete={await isActorAllowed(actor, "catalog.delete")}`; `BrandList` shows the Delete button only with `canDelete`; a brand in use shows `brandDeleteBlock(...)` as its button `title` and the button stays disabled as today. Species page passes `canDelete`; `SpeciesForm` gets a "Danger" `Card` at the bottom: with `deleteBlock` null, a `variant="danger"` "Delete species" button opening a `Dialog` (`` `Delete ${name}?` ``, description `"The species and its photos go for good. This can't be undone."`), on success `router.push("/admin/species")`; otherwise the line `deleteBlock`.

- [ ] **Step 6: Run all checks and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

```bash
git add src/modules/catalog/brands.ts src/modules/catalog/species.ts src/modules/catalog/actions.ts "src/app/admin/(app)/brands" "src/app/admin/(app)/species" tests/integration/brands.test.ts tests/integration/catalog-delete.test.ts
git commit -m "feat(catalog): delete an unused brand or an empty species (Owner and Developer)"
```

---

### Task 3: Product and size delete, including bulk

**Files:**
- Create: `prisma/migrations/20261210090000_catalogue_delete/migration.sql`
- Modify: `src/modules/catalog/product-common.ts` (`allowHistoryDelete`)
- Modify: `src/modules/catalog/products.ts` (`deleteProduct`, `deleteProductSize`, `applyDelete`, bulk `"delete"`, `getProduct` delete blocks)
- Modify: `src/modules/catalog/actions.ts` (`deleteProductAction`, `deleteProductSizeAction`; the bulk action passes through)
- Modify: `src/app/admin/(app)/products/[id]/page.tsx`, `ProductForm.tsx`, `VariantRows.tsx`, `types.ts`, `BulkBar.tsx`, `page.tsx`
- Create: `src/app/admin/(app)/products/DangerZone.tsx`
- Modify: `docs/adr/0006-stock-locking.md` (a "Deletes (10 Dec 2026)" note under Decision 2)
- Test: `tests/integration/catalog-delete.test.ts`

**Interfaces:**
- Consumes: `productDeleteBlock`, `sizeDeleteBlock`, `speciesDeleteBlock`, `NO_DELETE` (Task 1); the species delete body from Task 2 (factor it into `applySpeciesDelete(tx: Tx, actor: Actor, id: string, extra?: object): Promise<string[]>` in `species.ts`, returning photo keys, so bulk can reuse it).
- Produces:
  - `export async function allowHistoryDelete(tx: Tx): Promise<void>` → `` tx.$executeRaw`SELECT set_config('cf.catalogue_delete', 'on', true)` ``
  - `export function deleteProduct(actor: Actor, input: unknown): Promise<Result>` (input `{ id }`)
  - `export function deleteProductSize(actor: Actor, input: unknown): Promise<Result>` (input `{ productId, variantId }`)
  - `bulkProducts` accepts `action: "delete"` (permission `catalog.delete`), result shape unchanged (`BulkProductsResult`)
  - `getProduct(...)` adds `product.deleteBlock: string | null` and each variant `deleteBlock: string | null`
  - `EditorCan` (`products/types.ts`) gains `delete: boolean`; `BulkBar` `can` gains `delete: boolean`

- [ ] **Step 1: Write the failing integration tests**

`catalog-delete.test.ts`, `describe("products and sizes")`. Build fresh counted products with `createProduct` as `tests/integration/products.test.ts` does (two sizes, opening stock at Changi Road, one photo row `r2KeyBase: "test/p-photo"`), and receive stock once so movements exist.

- `"a never-ordered product goes with its sizes, stock at every outlet, history, photos and cart lines"`: also move 1 unit to Yishun (`transferStock`) and add a `CartItem` for one size. `deleteProduct(actorOf(owner), { id })` ok. Then `product`, `productVariant`, `inventoryItem` (both outlets), `inventoryMovement` (by `inventoryItem.variantId` before delete: capture ids first), `productImage`, `cartItem` rows for it are all gone. One audit row `{ action: "product.deleted", entityType: "product", entityId: id }` with `before` matching `{ name, skus: [<both SKUs>], stock: expect.arrayContaining([{ sku, outlet: "Changi Road", onHand: n }, { sku, outlet: "Yishun", onHand: 1 }]), photos: 1 }`.
- `"a product on any order can only be archived"`: a seeded product with an `OrderItem` → `{ ok: false, error: "In N orders, so it can only be archived." }` (N = `orderItem.count({ where: { productId } })`), nothing removed.
- `"held stock blocks the delete"`: set `reserved: 1` on one of its stock rows → `"Held in a checkout right now, so it can't be deleted."`.
- `"Staff are refused; deleting twice says it no longer exists"`: Staff → `NO_DELETE`; second Owner call → `{ ok: false, error: "That product no longer exists." }`.
- `"history stays append-only outside a delete"`: `db.inventoryMovement.delete({ where: { id: <a movement with inventoryItemId> } })` rejects with `/inventory history is append-only/`.
- `"a deleted product's size drops out of a shopper's bag"`: after the delete, `resolveBag([{ kind: "variant", variantId, qty: 1 }])` equals `{ lines: [], removed: 1, capped: 0 }`.
- `"a size with stock and history but no orders goes; the audit row names it"`: `deleteProductSize(actorOf(owner), { productId, variantId })` ok; the other size remains; audit `{ action: "product.size_deleted", entityId: productId }` with `before` matching `{ size, sku, priceCents, stock: [{ outlet: "Changi Road", onHand }] }`.
- `"the last size can't be deleted"`: on a one-size product → `"A product needs at least one size. Delete the product instead."`.
- `"bulk delete deletes the allowed ones and reports the rest"`: ids = [fresh product, seeded ordered product, a fresh species with no corals, a seeded species with corals]; `bulkProducts(actorOf(owner), { ids, action: "delete" })` → `changed` = the two fresh ids; `skipped` reasons `"In orders"` and `"Has corals"`; each deleted product has its own audit row with `after` null and `before.bulk === true`. Staff → `{ ok: false, error: NO_DELETE }`.
- `"the editor shows each block"`: `getProduct` on the ordered product → `product.deleteBlock` starts with `"In "`; on a fresh two-size product → `product.deleteBlock` null and both variants' `deleteBlock` null; on a one-size product → that variant's `deleteBlock` is the last-size message.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run test:integration -- tests/integration/catalog-delete.test.ts`
Expected: FAIL

- [ ] **Step 3: Write the migration**

`prisma/migrations/20261210090000_catalogue_delete/migration.sql` (hand-written; the function is the whole change, so `schema.prisma` does not change):

```sql
-- Owner controls (10 Dec 2026): a catalogue delete removes a never-ordered product's stock history with it. The delete
-- sets cf.catalogue_delete for its own transaction only (set_config(..., true)); everything else stays append-only.
CREATE OR REPLACE FUNCTION inventory_movement_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (OLD."inventoryItemId" IS NULL OR current_setting('cf.catalogue_delete', true) = 'on') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'inventory history is append-only';
END;
$$ LANGUAGE plpgsql;
```

Run: `npm run db:deploy` (dev database). The integration setup applies it to the test database.

- [ ] **Step 4: Implement the product and size deletes**

Shared inside one transaction (`TX` options), in this order (ADR 0006 catalogue-edit order):
1. `lockProduct(tx, id)` (`FOR UPDATE`): a checkout's product share lock and every stock writer wait for it, or go first and are seen.
2. Load the product (else `"That product no longer exists."`). In `deleteProduct`, a `SPECIMEN` product is refused with `UNIQUE_ELSEWHERE`.
3. Lock its stock rows ascending: `` SELECT i.id FROM "InventoryItem" i JOIN "ProductVariant" v ON v.id = i."variantId" WHERE v."productId" = ${id} ORDER BY i.id FOR UPDATE `` (for a size, `WHERE i."variantId" = ${variantId}`).
4. Read after the locks: `orderItem.count` (by `productId`, or by `variantId` for a size), `held = sum(reserved) > 0 || stockReservation.count({ inventoryItem: { variantId in sizes } }) > 0`, and for a size `lastSize = variant count === 1`. Refuse with `productDeleteBlock` / `sizeDeleteBlock`.
5. Build the audit `before` (name, slug, status, categoryId, brandId, SKUs, stock per outlet by outlet name, photo count; for a size: size, sku, priceCents, stock per outlet).
6. `allowHistoryDelete(tx)`; then delete `cartItem` (by variant), `inventoryMovement` (by `inventoryItemId in` the locked rows), `inventoryItem`, `productVariant`; for the product also `productImage` (collect keys first) and the product.
7. One audit row (`product.deleted` or `product.size_deleted`, entityType `"product"`, entityId the product id).
After commit, `deleteQuietly` each photo key.

`applyDelete(tx, actor, id, extra)`: dispatches on `inventoryModel` (`QUANTITY` → the product delete body; `SPECIMEN` → `applySpeciesDelete`) and returns photo keys. `bulkProducts` with `"delete"`: `requireCan(actor, "catalog.delete", NO_DELETE)`, then per id its own transaction via `applyDelete(tx, actor, id, { bulk: true })` and `deleteQuietly` after each commit. Add to `SHORT_REASON`: any message starting `"In "` and ending `"can only be archived."` → `"In orders"`; `HELD` → `"Held in a checkout"`; messages starting `"Delete or move its "` → `"Has corals"` (match by prefix in the catch, since N varies). `getProduct` adds both blocks from the same counts (read without locks: they are a preview; the service re-checks).

Add `deleteProductAction` and `deleteProductSizeAction` (`revalidatePath("/admin/products")` and the product's path).

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run test:integration -- tests/integration/catalog-delete.test.ts tests/integration/products.test.ts tests/integration/products-list.test.ts tests/integration/constraints.test.ts tests/integration/inventory.test.ts`
Expected: PASS

- [ ] **Step 6: The screens**

`[id]/page.tsx` passes `delete: await isActorAllowed(actor, "catalog.delete")` in `can`. `DangerZone.tsx` (client), rendered last in `ProductForm` when `can.delete`: heading "Danger", then either a `variant="danger"` "Delete product" button (disabled while the form has unsaved changes, like `VisibilityPanel`'s `dirty`) opening a `Dialog` (`` `Delete ${name}?` ``, description `"Its sizes, stock at every outlet, stock history and photos go for good. This can't be undone."`), on success `router.push("/admin/products")`; or the line `product.deleteBlock` (for an ordered product: "In N orders, so it can only be archived."). `VariantRows`: for a saved size, when `can.delete && !variant.deleteBlock && !dirty`, a "Delete size" ghost button with its own confirm `Dialog` (`` `Delete ${size}?` ``, `"Its stock and stock history go for good."`) calling `deleteProductSizeAction`; removing a row from the list and saving keeps today's behaviour. Products list `page.tsx` passes `delete: await isActorAllowed(actor, "catalog.delete")` to `BulkBar`; `BulkBar` shows "Delete" (danger) beside Archive, confirming `` `Delete ${n} products?` `` with `"Products that were ordered or are held stay, and you'll see which."`, then shows the existing changed/skipped summary.

- [ ] **Step 7: ADR note**

In `docs/adr/0006-stock-locking.md`, under Decision 2, add: "**Deletes (10 Dec 2026, owner controls).** A product or size delete takes the product `FOR UPDATE`, then its stock rows `FOR UPDATE` in ascending id, and only then counts order lines and holds; a coral delete takes its species `FOR SHARE` then the coral `FOR UPDATE`; a category delete takes the category `FOR UPDATE`, and a new sub-category takes its parent `FOR SHARE`. Stock history rows go only inside a delete, which sets `cf.catalogue_delete` for its own transaction."

- [ ] **Step 8: Run all checks and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

```bash
git add prisma/migrations/20261210090000_catalogue_delete src/modules/catalog/product-common.ts src/modules/catalog/products.ts src/modules/catalog/species.ts src/modules/catalog/actions.ts "src/app/admin/(app)/products" docs/adr/0006-stock-locking.md tests/integration/catalog-delete.test.ts
git commit -m "feat(catalog): delete a never-ordered product or size, one at a time or in bulk"
```

---

### Task 4: Coral and unique piece delete

**Files:**
- Modify: `src/modules/livestock/service.ts` (`deleteCoral`; `getCoral` returns `deleteBlock`)
- Modify: `src/modules/livestock/actions.ts` (`deleteCoralAction`)
- Modify: `src/app/admin/(app)/livestock/[code]/page.tsx`, `CoralDetail.tsx`
- Test: `tests/integration/catalog-delete.test.ts`

**Interfaces:**
- Consumes: `coralDeleteBlock`, `NO_DELETE` (Task 1); `lockCoral`, `loadCoral` (in `service.ts`).
- Produces: `export function deleteCoral(actor: Actor, input: unknown): Promise<Result>` (input `{ code }`, the existing `code` schema); `getCoral(...).coral.deleteBlock: string | null`; `deleteCoralAction(input)`.

- [ ] **Step 1: Write the failing tests**

`catalog-delete.test.ts`, `describe("corals")`, creating corals with `createCoral` as the Owner (as `livestock.test.ts` does):
- `"an unordered coral goes with its photos and movements; its ID is never given again"`: create (publish with one upload, as the livestock tests do), note its code (e.g. `CF-SPS-0001` on a fresh sequence) and the `SpecimenSequence.nextValue`; `deleteCoral(actorOf(owner), { code })` ok; specimen, its `productImage` and `inventoryMovement` rows gone; `nextValue` unchanged; the next `createCoral` gets a higher number and `db.specimen.findUnique({ where: { code } })` stays null. Audit `{ action: "coral.deleted", entityType: "coral", entityId: code }` with `before` matching `{ species, status: "AVAILABLE", priceCents, outlet: "Changi Road", photos: 1 }`.
- `"a reserved or held coral can't go"`: set `status: "RESERVED"` → `HELD`; a coral with `reservedOrderId` set → `HELD`.
- `"a coral on an order can't go"`: a seeded sold-online coral (has `soldOrderItemId`) → `"In an order, so it can't be deleted. Use its statuses instead."`.
- `"a coral sold in store stays as the record of the sale"`: `changeCoralStatus` to sold in store → `SOLD_KEPT`.
- `"a lost coral can go"`: marked unavailable `LOST` → ok.
- `"Staff are refused; deleting twice says it no longer exists"`: `NO_DELETE`; then `{ ok: false, error: "That coral no longer exists." }`.
- `"a deleted coral drops out of a shopper's bag"`: `resolveBag([{ kind: "specimen", code }])` → `{ lines: [], removed: 1, capped: 0 }`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run test:integration -- tests/integration/catalog-delete.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement `deleteCoral`**

`requireCan(actor, "catalog.delete", NO_DELETE)`; transaction (`TX`): species share lock through the coral, `` SELECT p.id FROM "Product" p JOIN "Specimen" s ON s."productId" = p.id WHERE s.code = ${code} FOR SHARE OF p ``; then `loadCoralLocked(tx, code)` (else `"That coral no longer exists."`); `orderItem.count({ where: { specimenId } })`; refuse with `coralDeleteBlock`; audit `before`; collect image keys; delete `cartItem`, `productImage`, `inventoryMovement` (by `specimenId`; the trigger already allows rows without a stock row), then `specimen.deleteMany({ where: { id, status: s.status } })`, refusing `CHANGED` unless the count is 1. Never touch `SpecimenSequence`. After commit `deleteQuietly` each key. `getCoral` adds `deleteBlock` from the same rule.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test:integration -- tests/integration/catalog-delete.test.ts tests/integration/livestock.test.ts tests/integration/bag-resolve.test.ts`
Expected: PASS

- [ ] **Step 5: The coral page**

`[code]/page.tsx` passes `canDelete={can(actor, "catalog.delete", toggles)}`. `CoralDetail` shows a "Danger" section at the bottom when `canDelete`: with `deleteBlock` null, "Delete coral" (danger) with a confirm `Dialog` (`` `Delete ${code}?` ``, `"The coral, its photos and its history go for good. Its ID is never used again."`), on success `router.push("/admin/livestock")`; else the line `deleteBlock`. A never-published draft keeps today's Discard.

- [ ] **Step 6: Run all checks and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

```bash
git add src/modules/livestock/service.ts src/modules/livestock/actions.ts "src/app/admin/(app)/livestock/[code]" tests/integration/catalog-delete.test.ts
git commit -m "feat(livestock): delete a coral or unique piece nothing depends on; its ID stays used"
```

---

### Task 5: Store details: storage, rules, service and the Settings page

**Files:**
- Create: `src/modules/store-details/rules.ts` (pure; types, the code defaults, form schema, tolerant reading, texts)
- Create: `src/modules/store-details/read.ts` (server-only; reads and cache)
- Create: `src/modules/store-details/service.ts` (server-only; edit and save with audit)
- Modify: `src/modules/settings/actions.ts` (`updateStoreDetailsAction`)
- Modify: `src/app/admin/(app)/settings/page.tsx`; Create: `src/app/admin/(app)/settings/StoreDetailsForm.tsx`
- Test: `tests/unit/store-details.test.ts` (create), `tests/integration/store-details.test.ts` (create)

**Interfaces:**
- Consumes: `DeliveryFee` type (`src/modules/checkout/fees.ts`); the address check in `isValidRecipient` (`src/modules/email/transport.ts` imports `node:fs` and `env`, so move the check's body into `rules.ts` as `export function isEmailAddress(s: string): boolean` and make `isValidRecipient` call it; `rules.ts` must stay importable from client code, since `policies/content.ts` and the checkout form reach it); `parseDollars`, `formatPrice`; `writeAudit`; `parse`, `refuse`, `requireCan`, `run`; the advisory `lockSetting` pattern in `src/modules/settings/service.ts` (export it from there as `lockSetting`).
- Produces (`rules.ts`):

```ts
export type SocialLink = { label: string; href: string };
export type PolicyBlanks = {
  collectionHold: string; livestockReportWindow: string; livestockRemedy: string; returnsDays: string;
  retentionOrders: string; retentionEmails: string; retentionStaffRecords: string; dpo: string;
};
/** The stored row: only fields the Owner filled in. A missing field reads as its code default. */
export type StoredStoreDetails = Partial<{
  phone: string; email: string; whatsapp: string; social: SocialLink[]; legalName: string;
  deliveryDays: string; deliverySlots: string[]; deliveryFeeCents: number; freeFromCents: number;
} & PolicyBlanks>;
export type StoreField = keyof StoredStoreDetails;
export type StoreDetails = {
  phone: string; email: string; whatsapp: string | null; social: SocialLink[]; legalName: string;
  /** null until the Owner sets it: the shop then says "to be confirmed". */
  deliveryDays: string | null;
  deliverySlots: string[]; deliveryFee: DeliveryFee; policy: PolicyBlanks;
  /** Fields the Owner saved (not code defaults). */
  saved: StoreField[];
};
export type FulfilmentText = { title: string; detail: string };
export const STORE_KEY = "store";
/** What the Settings form sends: every text as typed ("" = blank), money as dollars text, lists as rows. */
export type StoreDetailsFormValues = {
  phone: string; email: string; whatsapp: string; social: SocialLink[]; legalName: string;
  deliveryDays: string; deliverySlots: string[]; deliveryFee: string; freeFrom: string;
} & PolicyBlanks;
/** zod 4 schema: parses StoreDetailsFormValues, outputs StoredStoreDetails (blanks left out). */
export const storeDetailsForm: z.ZodType<StoredStoreDetails>;
export function readStored(value: unknown): StoredStoreDetails; // tolerant: drops each unreadable field
export function withDefaults(stored: StoredStoreDetails): StoreDetails;
export function toForm(stored: StoredStoreDetails): StoreDetailsFormValues; // blanks as "", money as dollars text
export function deliveryFeeText(fee: DeliveryFee): string;
export function fulfilmentTexts(d: StoreDetails): { collection: FulfilmentText; delivery: FulfilmentText; deliveryDryGoods: FulfilmentText };
```

- Produces (`rules.ts`, too): `export const DEFAULT_STORE_DETAILS: StoreDetails` (= `withDefaults({})`). `rules.ts` is the only module, with `ErrorScreen.tsx`, that reads `store`, `fulfilment` and `policyDrafts` from placeholders after Task 7 (one file, so defaults and rules can't import each other in a cycle).
- Produces (`read.ts`): `export async function readStoreDetails(db: Pick<Prisma.TransactionClient, "setting"> = prisma): Promise<StoreDetails>` (uncached; use inside transactions); `export function getStoreDetails(): Promise<StoreDetails>` (5 s cache, off when `NODE_ENV === "test"`, a failed read never kept, exactly like `allOutlets`); `export function forgetStoreDetails(): void`; `export async function storeDetailsIfAvailable(read: () => Promise<StoreDetails> = getStoreDetails): Promise<StoreDetails>` (`await connection()` first, outside the try; on error returns `DEFAULT_STORE_DETAILS`, logged once when failing starts and once when it recovers, like `outletsIfAvailable`).
- Produces (`service.ts`): `export function storeDetailsForEdit(actor: Actor): Promise<Result<{ form: StoreDetailsFormValues; details: StoreDetails }>>`; `export function updateStoreDetails(actor: Actor, input: unknown): Promise<Result<{ details: StoreDetails }>>`.
- Produces (`settings/actions.ts`): `updateStoreDetailsAction(input: unknown)` (revalidates `"/"` with `"layout"` and `"/admin/settings"`).

Validation rules and exact messages (`storeDetailsForm`; every text is trimmed and a blank leaves the field out of the stored row):
- `phone`, `whatsapp`: `/^\+?[0-9][0-9 -]{5,19}$/`; messages `"Enter a phone number using digits, spaces, + and -."` / `"Enter the WhatsApp number using digits, spaces, + and -."`.
- `email`: `isEmailAddress`, lower-cased, at most 254; `"Enter an email address like shop@example.com."`.
- `social`: rows with both parts blank are dropped; at most 5 (`"Add up to 5 social links."`); label 1 to 30 (`"Give each link a short name, e.g. Instagram."`); href parses with `new URL` and has protocol `https:`, at most 200 (`"Each link must start with https://."`).
- `legalName`, `deliveryDays` and each policy blank: at most 120 (`"Keep it under 120 characters."`).
- `deliverySlots`: blanks dropped; at most 6 (`"Add 1 to 6 delivery times."`); each matches `HH:MM` dash `HH:MM` with `-` or `–` and optional spaces, hours 00–23, start before end (`"Write each time as 12:00 – 16:00, with the start before the end."`); stored normalised as `"12:00 – 16:00"` (en dash, one space each side).
- `deliveryFee`, `freeFrom` (dollars text): blank leaves it out; else `parseDollars`, fee 0 to 20000 cents (`"Enter the delivery fee in dollars, from 0 to 200."`), free-from 0 to 500000 (`"Enter the free-delivery amount in dollars, from 0 to 5,000 (0 means never free)."`). Saved only as a pair: one blank and one filled stores the filled one; the other reads its default.

`fulfilmentTexts` exact strings: collection is always `{ title: "Collect in store", detail: "Collect from one of our outlets: choose which, and the day and time, at checkout." }`. With `deliveryDays` null: delivery `{ title: "Delivery in Singapore", detail: `Scheduled livestock delivery: ${fee}. Delivery days to be confirmed.` }` and dry goods `{ title: "Delivery in Singapore", detail: `Delivered to your door: ${fee}. Timing to be confirmed.` }`; with days set, both end `` `Delivery days: ${deliveryDays}.` `` instead. `deliveryFeeText`: fee 0 → `"free"`; free-from 0 → `"S$15"`; else `"S$15, free from S$200"` (whole dollars without `.00`, as today's copy).

- [ ] **Step 1: Write the failing unit tests**

`tests/unit/store-details.test.ts`:
- `"an empty row reads as today's shop exactly"`: `withDefaults({})` equals `DEFAULT_STORE_DETAILS` with `phone: "Phone to be confirmed"`, `email: "Email to be confirmed"`, `whatsapp: null`, `social: []`, `deliverySlots: ["12:00 – 16:00", "16:00 – 20:00"]`, `deliveryFee: { feeCents: 1500, freeFromCents: 20000 }`, `policy.collectionHold: "7 days"`, `saved: []`; and `fulfilmentTexts(DEFAULT_STORE_DETAILS)` equals today's three `fulfilment.*` objects from `src/config/placeholders.ts` (`toEqual`, imported in the test).
- `"each field falls back on its own"` (Review Focus 2): `readStored({ phone: 5, email: "shop@example.com", deliverySlots: "x", deliveryFeeCents: -1, freeFromCents: 30000, social: [{ label: "X", href: "javascript:alert(1)" }], dpo: "A. Tan" })` → `{ email: "shop@example.com", freeFromCents: 30000, dpo: "A. Tan" }`; `withDefaults` of it has `saved` = `["email", "freeFromCents", "dpo"]` (any order) and the default phone and fee.
- `"the form refuses unsafe or malformed contact details"` (Review Focus 5): `storeDetailsForm.safeParse` fails with the exact message for `social: [{ label: "Site", href: "http://x.sg" }]`, `{ label: "Site", href: "javascript:alert(1)" }`, `email: "shop @example.com"`, `phone: "call us"`.
- `"slots are normalised and checked"`: `"12:00-16:00"` stores `"12:00 – 16:00"`; `"16:00 – 12:00"`, `"noon"` and seven slots fail with their messages.
- `"money is dollars in, cents stored, within range"`: `deliveryFee: "15.50"` → `deliveryFeeCents: 1550`; `"200.01"` fails; `freeFrom: "0"` → `freeFromCents: 0`; `freeFrom: "5000.01"` fails.
- `"delivery texts follow the fee and days"`: `deliveryFeeText({ feeCents: 1500, freeFromCents: 0 })` is `"S$15"`; `{ feeCents: 0, freeFromCents: 20000 }` is `"free"`; with `deliveryDays: "Tuesdays and Fridays"` the delivery detail ends `"Delivery days: Tuesdays and Fridays."`.
- `"the page falls back to the code defaults when the database is down"` (Review Focus 3): `await storeDetailsIfAvailable(() => Promise.reject(new Error("down")))` equals `DEFAULT_STORE_DETAILS` (mock `next/server`'s `connection` with `vi.mock` as `tests/unit/outlets-unavailable.test.ts` does).

- [ ] **Step 2: Run them to verify they fail**

Run: `npm test -- tests/unit/store-details.test.ts`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `rules.ts` and `read.ts`**

- [ ] **Step 4: Run the unit tests to verify they pass**

Run: `npm test -- tests/unit/store-details.test.ts`
Expected: PASS

- [ ] **Step 5: Write the failing integration tests**

`tests/integration/store-details.test.ts` (owner, staff, developer users; `resetData` clears `Setting`):
- `"with nothing saved the shop reads the code defaults"`: `readStoreDetails()` equals `DEFAULT_STORE_DETAILS`.
- `"the Owner saves details; they read back; one audit row has before and after"`: `updateStoreDetails(actorOf(owner), { ...blankForm, phone: "+65 6123 4567", email: "Shop@Example.com", deliveryFee: "18", freeFrom: "250", deliverySlots: ["11:00 - 15:00"], returnsDays: "14 days" })` ok; `readStoreDetails()` has those values (email lower-cased), `deliveryFee: { feeCents: 1800, freeFromCents: 25000 }`, `deliverySlots: ["11:00 – 15:00"]`, `policy.returnsDays: "14 days"`, the other fields default; the `Setting` row `store` holds only the filled fields; one `AuditLog` `{ action: "settings.store_details_changed", entityType: "setting", entityId: "store", before: {}, after: <the stored row> }`.
- `"saving the same values writes nothing"`: a second identical save adds no audit row.
- `"a blank field goes back to the default"`: save `phone: ""` after a saved phone → `readStoreDetails().phone` is `"Phone to be confirmed"`, `saved` lacks `"phone"`.
- `"Staff and the Developer are refused"`: both get `{ ok: false, error: NO_SETTINGS }` from save and from `storeDetailsForEdit`; no row written.
- `"a refused value saves nothing"`: `social: [{ label: "Site", href: "http://x.sg" }]` → `{ ok: false, error: "Each link must start with https://." }`, the row unchanged.
- `"a save is seen at once in this process"`: `getStoreDetails()` after a save returns the new phone (the save calls `forgetStoreDetails`).

- [ ] **Step 6: Run them to verify they fail**

Run: `npm run test:integration -- tests/integration/store-details.test.ts`
Expected: FAIL

- [ ] **Step 7: Implement `service.ts` and the action**

`requireCan(actor, "settings.manage", NO_SETTINGS)`; `parse(storeDetailsForm, input)`; transaction: `lockSetting(tx, STORE_KEY)`, read the row with `readStored`, compare with `JSON.stringify` of the canonical stored objects (sorted keys), return early when equal; upsert `{ key: "store", value: stored, updatedBy: actor.id }`; `writeAudit` as above. After commit `forgetStoreDetails()`. Return `withDefaults(stored)`.

- [ ] **Step 8: Run the integration tests to verify they pass**

Run: `npm run test:integration -- tests/integration/store-details.test.ts tests/integration/settings.test.ts`
Expected: PASS

- [ ] **Step 9: The Settings page**

`settings/page.tsx` loads `storeDetailsForEdit(actor)` with the others and replaces the read-only "Store details, fulfilment and policies" section with a `Section id="settings-store-details" title="Store details"` (intro: `"What the shop, checkout, emails and policy pages show. Leave a box empty to keep showing what it shows now."`) holding `StoreDetailsForm`. Keep, read-only below the form, the facts that are not editable here: shop name, website, each outlet (with "Change it in Outlets."), collection times per outlet, the checkout hold, and GST. Drop the `STORE_FACTS`, `FULFILMENT` and `POLICIES` constants and the page's imports of `store`, `fulfilment`, `policies` from placeholders (keep `siteUrl`, and `policies.priceNote` for the GST fact). The Notifications note reads `` `None saved yet, so these emails go to the shop email in Store details (“${details.email}”)` `` with the existing "isn't an address yet" ending.

`StoreDetailsForm.tsx` (client): three groups under `h3` headings "Shop", "Delivery", "Policy blanks"; each `Input` with a `Label`, the code default shown as the `placeholder` (e.g. "Phone to be confirmed"), social links as up to five label + address rows with "Add a link", delivery times as up to six rows with "Add a time", fee and free-from as dollar inputs with `S$` prefix and the note `"0 means never free."` under free-from. Policy blank labels: "Collection hold (Q18)", "Livestock report window (Q19)", "Livestock remedy (Q20)", "Returns window (Q21)", "Order records kept (Q22)", "Emails kept (Q22)", "Staff records kept (Q22)", "Data Protection Officer (Q23)". Gold "Save store details" button; on success the line `"Saved. The shop shows it within a few seconds."`; a refusal shows in an `Alert` above the button.

- [ ] **Step 10: Run all checks and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

```bash
git add src/modules/store-details src/modules/settings/actions.ts src/modules/settings/service.ts src/modules/email/transport.ts "src/app/admin/(app)/settings/page.tsx" "src/app/admin/(app)/settings/StoreDetailsForm.tsx" tests/unit/store-details.test.ts tests/integration/store-details.test.ts
git commit -m "feat(settings): Store details: the Owner edits the shop's details, stored over the code defaults"
```

---

### Task 6: Checkout and policies read the stored details

**Files:**
- Modify: `src/modules/checkout/fees.ts`, `src/modules/checkout/rules.ts`, `src/modules/checkout/service.ts`, `src/modules/checkout/member-code.ts`
- Modify: `src/modules/storefront/today.ts`
- Modify: `src/modules/policies/content.ts`, `src/config/placeholders.ts` (drop `policies.livestockTerms`)
- Modify: `src/app/(store)/checkout/page.tsx`, `CheckoutForm.tsx`; `src/components/store/ProductPages.tsx`, `src/app/(store)/corals/[type]/[species]/[code]/page.tsx` (terms text only); `scripts/policies-markdown.ts` if it calls changed names
- Test: `tests/unit/checkout-rules.test.ts`, `tests/unit/today-strip.test.ts`, `tests/unit/policies.test.ts`, `tests/integration/place-order.test.ts`

**Interfaces:**
- Consumes: `StoreDetails`, `readStoreDetails`, `getStoreDetails`, `DEFAULT_STORE_DETAILS`, `deliveryFeeText` (Task 5).
- Produces:
  - `fees.ts`: `deliveryFeeAt(fee: DeliveryFee, subtotalCents: number): number` (0 when `fee.freeFromCents > 0 && subtotalCents >= fee.freeFromCents`, else `max(0, fee.feeCents)`); `deliveryFeeFor(method: FulfilmentMethod, subtotalCents: number, fee: DeliveryFee): number`; `freeDeliveryShortfall(subtotalCents: number, fee: DeliveryFee): number | null` (null when free-from is 0 or the fee is 0). No placeholders import; still no Node imports.
  - `rules.ts`: `windowsFor(method: Method, date: string, now: Date, hours: OpeningHours = {}, deliverySlots: readonly string[] = []): string[]`; `computeTotals(lines, method, fee: DeliveryFee, discountCents = 0)`.
  - `service.ts`: `priceOrder(tx, lines, method, member: MemberTerms | null, fee: DeliveryFee)`; `inputSchema` gains `livestockTermsVersion: z.string().regex(/^[0-9a-f]{12}$/).optional()`.
  - `content.ts`: `export function livestockTermsText(d: StoreDetails): string`; `export function policyPagesFor(d: StoreDetails): Record<PolicySlug, PolicyPage>`; `export const livestockTermsAccepted = (d: StoreDetails): string`; `export const TERMS_CHANGED = "The livestock terms were just updated. Please read them again and tick the box."`; `policiesMarkdown()` uses `DEFAULT_STORE_DETAILS`; the `policyPages` constant is removed (callers use `policyPagesFor`).
  - `today.ts`: `deliveryRule(fee)` → `"Free delivery"` when `feeCents === 0`; `` `Delivery ${fee}` `` when free-from is 0; else as today.

- [ ] **Step 1: Pin today's terms version, then write the failing tests**

The default livestock terms version before this change is `be5cc033e906` (printed on 10 Dec from the current `livestockTermsAccepted()`). `tests/unit/policies.test.ts`:
- `"the default terms version is unchanged by the move to stored details"`: `expect(termsVersion(livestockTermsAccepted(DEFAULT_STORE_DETAILS))).toBe("be5cc033e906")`.
- `"a saved blank is shown without (to be confirmed) and makes a new version"`: `const d = withDefaults({ livestockReportWindow: "24 hours" })`; `livestockTermsText(d)` contains `"within 24 hours of delivery"` and not `"24 hours (to be confirmed)"`; `policyPagesFor(d).livestock` text contains a `strong` node `"24 hours"` and no `tbc` node `"24 hours"`; `termsVersion(livestockTermsAccepted(d))` is not `"be5cc033e906"`.
- `"the delivery page follows the fee"`: `policyPagesFor(withDefaults({ freeFromCents: 0 })).delivery` mentions `"**S$15**"` and no `"or more"`; with `deliveryFeeCents: 0` it says `"Delivery is free."`.
- Existing tests switch `policies.livestockTerms` → `livestockTermsText(DEFAULT_STORE_DETAILS)` and `policyPages` → `policyPagesFor(DEFAULT_STORE_DETAILS)`; the markdown sync test stays as is and must pass unchanged (`docs/policies-draft.md` is not rewritten).

`tests/unit/checkout-rules.test.ts`: every `computeTotals(lines, m, discount)` call becomes `computeTotals(lines, m, FEE, discount)` with `const FEE = { feeCents: 1500, freeFromCents: 20000 }`; add `"a free-from of 0 means never free"`: `deliveryFeeFor("DELIVERY", 1_000_000, { feeCents: 1500, freeFromCents: 0 })` is 1500 and `freeDeliveryShortfall(100, { feeCents: 1500, freeFromCents: 0 })` is null; `"delivery windows are the saved slots"`: `windowsFor("DELIVERY", <tomorrow>, now, {}, ["11:00 – 15:00"])` equals `["11:00 – 15:00"]` and with no slots equals `[]`.

`tests/unit/today-strip.test.ts`: the test "free from S$0 means free delivery" becomes `"the delivery rule: no fee is free delivery; free from S$0 is never free"`: `deliveryRule({ feeCents: 0, freeFromCents: 20000 })` is `"Free delivery"`, `deliveryRule({ feeCents: 1500, freeFromCents: 0 })` is `"Delivery S$15"`.

`tests/integration/place-order.test.ts`, new tests (use the file's existing order builders):
- `"a delivery fee saved after the page loaded is the fee charged, and the hold panel gets it"`: save store details `deliveryFee: "18"` with `updateStoreDetails` as the Owner; a DELIVERY order under S$200 → `order.deliveryFeeCents` 1800 and the result's `totalCents` = subtotal + 1800.
- `"a saved free-from of 0 charges the fee on any order"`: `freeFrom: "0"`, an order over S$200 → `deliveryFeeCents` 1500.
- `"delivery times are the saved ones"`: save `deliverySlots: ["11:00 – 15:00"]`; a DELIVERY order with window `"11:00 – 15:00"` is placed; one with `"12:00 – 16:00"` is refused `"Please choose a time from the list."` and holds nothing.
- `"livestock terms changed since the page: refused, nothing held"`: a livestock order with `livestockTermsAccepted: true, livestockTermsVersion: "000000000000"` → `{ ok: false, error: TERMS_CHANGED }`, no order row, no stock reserved; with the version from `termsVersion(livestockTermsAccepted(await readStoreDetails()))` → placed and `order.livestockTermsVersion` equals it.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm test -- tests/unit/checkout-rules.test.ts tests/unit/today-strip.test.ts tests/unit/policies.test.ts && npm run test:integration -- tests/integration/place-order.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement the fee, windows and totals changes** (`fees.ts`, `rules.ts`, `today.ts`)

- [ ] **Step 4: Implement the policies refactor**

`content.ts` builds the pages from `d: StoreDetails` instead of the module-level constants. A value marker `val(d, field, text)` writes `` `**${text}**` `` when `d.saved` includes the field and `` `[[${text}]]` `` otherwise (today's markup), for every former `tbc(...)` of a store or policy value (email, phone, legal name, the Q18 to Q23 blanks, the delivery days, whose unsaved text stays `"to be confirmed"`). The fee sentences use `deliveryFeeText` and the three cases pinned above. `livestockTermsText(d)` is today's `policies.livestockTerms` sentence, plain text (it is shown as a paragraph, not parsed): the report window reads `"within 24 hours of delivery"` when saved and `"within 2 hours (to be confirmed) of delivery"` when not, which is exactly today's default text. Remove `livestockTerms` from `policies` in `placeholders.ts` (keep `gstRegistered`, `priceNote`).

- [ ] **Step 5: Implement the checkout changes**

`placeOrder`: `const shop = await getStoreDetails()` before `checkDetails`, which passes `shop.deliverySlots` to `windowsFor`. `reserve`: after the member lock and before the product locks, `const shop = await readStoreDetails(tx)` (a plain read inside the order's transaction; it takes no lock, so ADR 0006 is unchanged); for DELIVERY re-check `windowsFor("DELIVERY", d.date, now, {}, shop.deliverySlots).includes(d.window)` (refuse `"Please choose a time from the list."`); `priceOrder(tx, d.lines, d.method, member, shop.deliveryFee)`; when the order contains livestock, `const version = termsVersion(livestockTermsAccepted(shop))`, refuse `TERMS_CHANGED` when `d.livestockTermsVersion` is sent and differs, and store `version`. `member-code.ts` passes `(await readStoreDetails(tx)).deliveryFee`.

`checkout/page.tsx` reads `getStoreDetails()` and passes `windowsFor("DELIVERY", d.value, now, {}, shop.deliverySlots)` for delivery days, and to `CheckoutForm` the props `deliveryFee: DeliveryFee`, `livestockTerms: string` (`livestockTermsText(shop)`) and `livestockTermsVersion: string` (`termsVersion(livestockTermsAccepted(shop))`). `CheckoutForm` uses them for `deliveryFeeFor`, `freeDeliveryShortfall` (hide "Free delivery from …" and the "Add … more" line when it is null), the price label (`deliveryFeeText`), the terms paragraph, and sends `livestockTermsVersion` with Pay; when the error equals `TERMS_CHANGED`, it unticks the terms box and calls `router.refresh()`. The hold panel already shows the server's `totalCents`, which is how a fee change reaches the shopper before HitPay.

`ProductPages.tsx` and the coral page replace `policies.livestockTerms` with `livestockTermsText(await getStoreDetails())`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm test && npm run test:integration -- tests/integration/place-order.test.ts tests/integration/memberships.test.ts tests/integration/webhook.test.ts`
Expected: PASS (and `npm run policies:md` leaves `docs/policies-draft.md` unchanged: `git diff --exit-code docs/policies-draft.md`)

- [ ] **Step 7: Run all checks and commit**

Run: `npm run typecheck && npm run lint`
Expected: PASS

```bash
git add src/modules/checkout src/modules/storefront/today.ts src/modules/policies/content.ts src/config/placeholders.ts "src/app/(store)/checkout" src/components/store/ProductPages.tsx "src/app/(store)/corals/[type]/[species]/[code]/page.tsx" scripts/policies-markdown.ts tests/unit/checkout-rules.test.ts tests/unit/today-strip.test.ts tests/unit/policies.test.ts tests/integration/place-order.test.ts
git commit -m "feat(checkout): price delivery and hash the livestock terms from the stored details, read in the order's transaction"
```

---

### Task 7: Shop pages, emails and notifications read the stored details

**Files:**
- Modify: `src/app/(store)/layout.tsx`, `src/components/store/Footer.tsx` (phone, WhatsApp, social links)
- Modify: `src/components/store/FactsGrid.tsx` (`FulfilmentSummary` takes texts), `src/components/store/ProductPages.tsx`, `src/app/(store)/corals/[type]/[species]/[code]/page.tsx`
- Modify: `src/app/(store)/page.tsx` (Visit phone, today strip fee, JSON-LD contact), `src/modules/storefront/seo.ts` (`storesJsonLd` contact)
- Modify: `src/app/(store)/checkout/confirmation/page.tsx`, `src/app/(store)/policies/[slug]/page.tsx`
- Modify: `src/modules/email/templates.ts`, `src/modules/worker/outbox.ts`
- Modify: `src/modules/settings/notifications.ts`
- Test: `tests/unit/store-details-readers.test.ts` (create), `tests/unit/email-templates.test.ts`, `tests/unit/seo.test.ts`, `tests/integration/store-details.test.ts`, `tests/integration/worker.test.ts`

**Interfaces:**
- Consumes: Task 5 reads and `fulfilmentTexts`; Task 6 `policyPagesFor`.
- Produces:
  - `FulfilmentSummary({ livestock, texts }: { livestock: boolean; texts: ReturnType<typeof fulfilmentTexts> })`
  - `Footer({ outlets, groups, contact }: { …; contact: Pick<StoreDetails, "phone" | "whatsapp" | "social"> })`
  - `storesJsonLd(outlets, contact: { telephone?: string; email?: string } = {})`: adds `telephone`/`email` to each Store only when given; callers pass only fields in `details.saved`.
  - `export type ShopContact = Pick<StoreDetails, "phone" | "email">`; `renderEmail(template, payload, contact: ShopContact)`; `renderOutboxEmail(template, payload, contact: ShopContact)` (required parameter).
  - `notificationRecipients(db)` and `shopAddresses(db)` read the email from `readStoreDetails(db)`.

- [ ] **Step 1: Write the failing tests**

`tests/unit/store-details-readers.test.ts`: walk `src` (as `guards.test.ts` does); for each file importing from `"@/config/placeholders"`, collect the imported names; files other than `src/modules/store-details/rules.ts`, `src/components/ErrorScreen.tsx` (an error boundary runs in the browser and can't read the database; it keeps the code defaults, spec Part 2) and `src/app/admin/(app)/orders/[number]/packing-slip/page.tsx` (shop name only) may import only `siteUrl` and `policies`. Assert also that no file imports `policyDrafts` except `rules.ts`.

`tests/unit/email-templates.test.ts`: renders pass `{ phone: "+65 6123 4567", email: "shop@example.com" }` and the confirmation text contains `"Phone: +65 6123 4567"` and `"Email: shop@example.com"`.

`tests/unit/seo.test.ts`: `storesJsonLd(outlets)` has no `telephone`; `storesJsonLd(outlets, { telephone: "+65 6123 4567" })` has it on every Store.

`tests/integration/store-details.test.ts`, add:
- `"the shop's own emails go to the saved email when no recipients are saved"`: save `email: "shop@example.com"` → `notificationRecipients()` equals `["shop@example.com"]`; `shopAddresses()` contains it.

`tests/integration/worker.test.ts`, add `"order emails carry the saved phone"`: save `phone: "+65 6123 4567"`, queue a confirmation as the file's tests do, run the outbox with `EMAIL_TRANSPORT=log`, and the written email's text contains `"Phone: +65 6123 4567"`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm test -- tests/unit/store-details-readers.test.ts tests/unit/email-templates.test.ts tests/unit/seo.test.ts && npm run test:integration -- tests/integration/store-details.test.ts tests/integration/worker.test.ts`
Expected: FAIL

- [ ] **Step 3: Rewire every reader**

- Layout: `const details = await storeDetailsIfAvailable()`; `Footer` gets `contact`. Footer shows the phone as today; when `whatsapp` is set, a `WhatsApp` link to `` `https://wa.me/${digits}` `` (digits only, leading `+` dropped); when `social` has links, one link per entry (`rel="noopener"`, `target="_blank"`) under the phone. Nothing shows for blank ones.
- `FulfilmentSummary`, `ProductPages`, coral page: texts from `fulfilmentTexts(await getStoreDetails())`.
- Home page: Visit block phone from `details.phone`; `todayFacts({ …, deliveryFee: details.deliveryFee })`; `storesJsonLd(outlets, { telephone: saved("phone"), email: saved("email") })` where `saved(f)` gives the value only when `details.saved` includes `f`.
- Confirmation: phone and email from `getStoreDetails()`; the collection line from `fulfilmentTexts(...).collection.detail`.
- Policy page: `const d = await storeDetailsIfAvailable()`; pages from `policyPagesFor(d)` (titles for metadata from `policyPagesFor(DEFAULT_STORE_DETAILS)`); the contact line marks the email and phone saved or not as `content.ts` does.
- Emails: `templates.ts` takes `contact` in place of `store.phone`/`store.email` (`store.name` stays the fixed "Coral Fanatics"); the worker reads `const shop = await getStoreDetails()` once per run before its loop and passes `{ phone: shop.phone, email: shop.email }`.
- `notifications.ts`: `notificationRecipients(db)` falls back to `(await readStoreDetails(db)).email`; `shopAddresses(db)` uses the same (the webhook calls these inside its own transaction with `tx`, so the read is in it).
- After this step nothing reads `store.phone`, `store.email`, `store.whatsapp`, `store.social`, `store.legalName`, `fulfilment.*` or `policyDrafts` except `store-details/rules.ts` and `ErrorScreen.tsx`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test && npm run test:integration -- tests/integration/store-details.test.ts tests/integration/worker.test.ts tests/integration/webhook.test.ts tests/integration/settings.test.ts tests/integration/customers.test.ts tests/integration/storefront-final.test.ts`
Expected: PASS (the existing tests that expect `store.email` still pass: with nothing saved the fallback is that value)

- [ ] **Step 5: Run all checks and commit**

Run: `npm run typecheck && npm run lint && npm run build`
Expected: PASS

```bash
git add "src/app/(store)" src/components/store/Footer.tsx src/components/store/FactsGrid.tsx src/components/store/ProductPages.tsx src/modules/storefront/seo.ts src/modules/email/templates.ts src/modules/worker/outbox.ts src/modules/settings/notifications.ts tests/unit/store-details-readers.test.ts tests/unit/email-templates.test.ts tests/unit/seo.test.ts tests/integration/store-details.test.ts tests/integration/worker.test.ts
git commit -m "feat(shop): footer, item pages, confirmation, policies, JSON-LD and emails show the stored details"
```

---

### Task 8: Browser journeys and the docs

**Files:**
- Modify: `tests/e2e/admin-journeys.cjs`, `tests/e2e/products-journeys.cjs`, `tests/e2e/livestock-journeys.cjs`, `tests/e2e/checkout-journeys.cjs`
- Modify: `CLAUDE.md`, `docs/HANDOVER.md`, `docs/design-issues-for-review.md`, `docs/guide/owner.md`, `docs/guide/daily.md`, `docs/runbooks/go-live-tonight.md`, `docs/planning/placeholders.md`, `docs/launch-checklist.md`

**Interfaces:**
- Consumes: every screen from Tasks 1 to 7; the e2e test users from `npm run e2e:setup`.

- [ ] **Step 1: Add the journey checks**

`admin-journeys.cjs` (44 → 48), each restoring what it changed:
1. `"Store details: the Owner saves a phone and a delivery fee; the shop footer and the delivery policy show them; clearing the phone shows 'Phone to be confirmed' again"` (wait 6 s after saving for the 5-second cache before reading the shop).
2. `"Staff see no Store details, and no delete buttons on Categories or Brands"` (Staff refused at `/admin/settings` as today; no `Delete …` buttons by aria-label on `/admin/categories` and `/admin/brands`).
3. `"Categories: the Owner deletes an empty category; a full one says why; Equipment is renamed and hidden, and the shop menu follows"` (the header loses "Equipment" while hidden; restored after).
4. `"Brands: the Owner deletes an unused brand; a used one says Used by N products"`.

`products-journeys.cjs` (27 → 29): `"The Owner deletes a never-ordered product from its editor, and deletes one size of another"`; `"Bulk delete deletes the allowed products and lists the ones kept, with why"` (iPad and phone as the file runs).

`livestock-journeys.cjs`: `"The Owner deletes a coral; the next coral gets a new ID"`; `"The Owner deletes an empty species; one with corals says Delete or move its N corals first"`.

`checkout-journeys.cjs` (22 → 23): `"A delivery fee saved in Store details is what checkout shows and charges"` (write the `store` Setting row through the journey's database client as the file sets up its data, wait 6 s, check the Delivery price line and the hold panel's total, then delete the row).

- [ ] **Step 2: Run the journeys**

Start the server as `CLAUDE.md` says for each file (`DATABASE_URL=$DATABASE_URL_TEST`, the checkout settings for checkout), re-run `DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup` before each, then:
Run: `BASE_URL=http://localhost:3000 node tests/e2e/admin-journeys.cjs`, then `products-journeys.cjs`, `livestock-journeys.cjs`, `DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 node tests/e2e/checkout-journeys.cjs`, and `consumer-journeys.cjs` (unchanged count, 79, must still pass).
Expected: every check passes; counts 48, 29, the livestock file's new total, 23, 79.

- [ ] **Step 3: Update the docs**

- `CLAUDE.md`: a new first **Current stage** line: "**Owner controls built (10 Dec), awaiting the owner's look:** Delete (`catalog.delete`, Owner and Developer) for empty categories, unused brands, empty species, never-ordered products and sizes (one or bulk) and corals nothing depends on (IDs never reused); the four groups rename and hide; **Settings → Store details** (`settings.manage`) stores phone, email, WhatsApp, social links, legal name, delivery days, times, fee and free-from, and the policy blanks in `Setting['store']` over the code defaults, read by the shop, checkout (fee and terms read in the order's transaction), emails and policies. Design: `docs/superpowers/specs/2026-12-10-owner-controls-design.md`; plan: `docs/superpowers/plans/2026-12-10-owner-controls.md`; what to look at: `docs/design-issues-for-review.md` ("Owner controls")." **Where things live**: add `src/modules/store-details/` (rules with the code defaults, read with the 5-second cache, service), `src/modules/catalog/delete-rules.ts`, `src/lib/shop-groups.ts`; change the `placeholders.ts` bullet to say it holds the code defaults Store details falls back to (and `siteUrl`, the shop name, the GST note). **Commands**: update the counts (admin 48, products 29, checkout 23) and list the new checks in each comment. **Rules that matter**: add "Deletes never remove anything an order, payment or hold points at; each is one transaction under ADR 0006 locks with one audit row; photo files go after commit."
- `docs/HANDOVER.md`: a new **Done so far** item 20 "Owner controls (10 Dec)" with what was built and the journey counts; in the open items, the shop email (Q15), phone and policy blanks are now set by the owner in Settings → Store details (not a code change).
- `docs/design-issues-for-review.md`: a new section "## Owner controls (10 Dec, owner controls design)" listing what the owner should look at (the Danger sections, the Categories bin and group rename/hide, the bulk Delete summary, Store details with the "to be confirmed" fallbacks, the footer's WhatsApp and social links) and "Calls I made": the spec's five plus the rulings at the end of this plan.
- `docs/guide/owner.md`: new sections "## Deleting from the catalogue" (what can go, what can only be archived and why, that a deleted coral's ID is never used again) and "## Store details" (each group of fields, blanks keep "to be confirmed", changes show within a few seconds, a fee change applies to orders paid after it). Help-page markdown subset only: headings, paragraphs, `- ` and `1. ` lists, bold, code, links.
- `docs/guide/daily.md`: under "Adding a product", one paragraph: "Only the Owner deletes. To take something off the shop, archive a product or hide a category; the Owner can delete it later if nothing depends on it."
- `docs/runbooks/go-live-tonight.md` Part 5: add "- The owner enters the shop's phone, email, WhatsApp, social links, legal name, delivery days and times, and the policy blanks in **Settings → Store details**, then checks the footer, a policy page and the checkout's delivery line." and change the policy-reading bullet to say anything left empty still shows "to be confirmed".
- `docs/planning/placeholders.md` (Q3, Q11, Q15, Q18 to Q23) and `docs/launch-checklist.md`: each says the value is now set in Settings → Store details by the owner (`grep -n "placeholders.ts" docs/launch-checklist.md docs/planning/placeholders.md docs/HANDOVER.md` lists the lines to change).
- Then `npm test` (the guide markdown test checks the Help subset).

- [ ] **Step 4: Run every check**

Run: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run test:integration && npm run build && npm run check:security`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add tests/e2e/admin-journeys.cjs tests/e2e/products-journeys.cjs tests/e2e/livestock-journeys.cjs tests/e2e/checkout-journeys.cjs CLAUDE.md docs/HANDOVER.md docs/design-issues-for-review.md docs/guide/owner.md docs/guide/daily.md docs/runbooks/go-live-tonight.md docs/planning/placeholders.md docs/launch-checklist.md
git commit -m "test(e2e), docs: owner controls journeys, guide sections and handover"
```

---

## Rulings made while planning (for the developer; recorded in design-issues in Task 8)

1. **Store details permission.** The spec says `settings.manage` "(Owner, Developer)", but the matrix gives `settings.manage` to the Owner only and the admin journeys check the Developer is refused Settings. The plan keeps the matrix: Store details are the Owner's. Widening Developer access would be a separate decision.
2. **Free-from 0.** The spec says 0 means never free; today's `deliveryFeeAt` and the today strip treat it as always free. The plan follows the spec (only a fee of 0 is free delivery). Nothing changes for the shop today (free-from is S$200).
3. **Corals sold in store can't be deleted.** The spec's coral rule would allow it, but the Livestock report counts in-store sales from the coral row, and the spec's non-goal says reports must read the same. Lost corals can be deleted. (Changed after the final review: lost corals are kept too, as `LOST_KEPT`, because the Livestock report counts losses from the coral row.)
4. **Brand delete moves to `catalog.delete`.** Staff could delete an unused brand until now; the spec puts every delete behind the new permission. Removing a never-used size row in the product editor and discarding a never-published coral draft stay with `catalog.edit`, as today (they remove nothing with history).
5. **The last size of a product can't be deleted** (delete the product instead), so no product is left with no size.
6. **Livestock terms "from the same read".** The page's text and the hashed text are read at different moments, so Pay sends the version the page showed; a mismatch is refused with "The livestock terms were just updated…" and the page reloads them. The stored version is always the one read inside the order's transaction.
7. **Group names in the menus.** A renamed group's new name replaces the menu word; until renamed, the menus keep today's words ("Marine Life" in title case), so nothing on the shop changes visually.
8. **WhatsApp and social links show in the footer** when set (today they are stored nowhere on the shop). Delivery days are words only: the checkout still offers the next six days for delivery.
9. **A saved policy blank shows without "(to be confirmed)"** (in bold where today's markup bolds it); the "Draft: to be confirmed by Coral Fanatics" notice on each policy page stays, because the wording is still a draft.
