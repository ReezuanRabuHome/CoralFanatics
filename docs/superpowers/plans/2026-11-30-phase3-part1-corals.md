# Phase 3 Part 1 (Corals) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Real admin screens for coral categories, species and unique corals (photos, automatic IDs, statuses with history), built and shown to the owner for sign-off.

**Architecture:**
- The work follows Phase 2's pattern: pure rules in small modules, actor-explicit services that check permissions and write the audit log, thin `"use server"` wrappers, and admin pages that each call `requirePermission`.
- **Photos:** a storage interface with a local-folder driver, a one-time signed upload address, `sharp` processing straight after upload, a per-user holding area (`PendingUpload`), and attachment when a coral is saved.
- **Coral IDs:** taken from a per-code counter inside the transaction that creates the coral.

**Tech Stack:** Next.js 16.4.6 App Router, Prisma 7.10.1 + PostgreSQL, sharp 0.35.5, zod 4.6.7, Vitest 5.1.2, Playwright (Chromium here; WebKit added in CI), the existing `src/components/ui` kit.

**Spec:** `docs/superpowers/specs/2026-11-30-phase3-catalogue-design.md` (Part 1 sections). Screens: `docs/planning/06-admin-dashboard.md` §3–§4. Photos: `docs/planning/photography-spec.md`.

## Global Constraints

- **Branch:** work on `claude/magical-mayer-s0l9n4`. Never push to `claude/coral-fanatics-planning-6vlqq6`.
- **Storefront unchanged:** `consumer-journeys.cjs` stays 41/41. `src/data/sample.ts` keeps its `tank` field, because the storefront still shows it until Phase 4.
- **Money** is integer cents.
- **Photos:**
  - no colour changes, filters or "enhancement": resize and encode only;
  - EXIF and GPS are always stripped;
  - converted to sRGB from the embedded profile;
  - never cropped and never enlarged.
- **Coral IDs:** `CF-<CODE>-<NNNN>` (4 digits, zero-padded; 5 digits from 10000). Never duplicated, reused or changed after assignment.
- **Category codes:** exactly 3 capital letters, unique, only on categories directly under the Corals group, and locked once any coral uses them.
- **Category tree:** at most 3 levels: group → category → sub-category.
- **Uploads:**
  - JPEG, PNG or WebP;
  - at most 25 MB;
  - at least 1000 px on the long edge;
  - a warning under 2400 px;
  - at most 8 photos per coral;
  - upload addresses are one-time, last 10 minutes, and are tied to the signed-in user;
  - unattached uploads are deleted after 24 hours.
- **Output widths:** 2400, 1600, 1000, 600 and 400, only those up to the original width, each as WebP and JPEG.
- **Photo access:** photos are served only to signed-in admin users in this phase.
- **Server-side guards:**
  - every admin page calls `requirePermission`;
  - every exported server action calls `requireActor()`;
  - every change writes `AuditLog`;
  - every coral status change also writes an `InventoryMovement`.
- **Phase 2 rules apply:** Deep sea admin look, sentence case, plain copy, touch-only (no dragging), exact version pins, tests on `*_test` databases only, no AI-run `migrate reset`.
- **Commits** end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_011tXvXLqJBqgGX9jCPADsfS
  ```

## Review Focus

1. **The same upload address used twice:** a phone retries a PUT after a timeout, or someone replays the request. The second PUT is refused and only one photo exists. Pinned in Task 5.
2. **An iPhone photo taken in portrait** (EXIF orientation 6) is stored upright: output width and height are swapped relative to the raw pixels. Pinned in Task 5.
3. **A small file that decodes to a huge image** (e.g. 20000 × 20000) is refused before it's processed, so it can't stall the server. Pinned in Task 5.
4. **Editing a coral that changed meanwhile:** a price change or edit on a coral that is now Sold or Reserved is refused with a plain message, instead of silently changing a sold piece. Pinned in Task 6.
5. **Moving a species to another coral category** keeps every existing coral's ID; only new corals use the new code. Pinned in Task 6.

---

## File map

| Path | Responsibility |
|---|---|
| `prisma/schema.prisma` + migration `*_catalogue_part1` | `Category.specimenCode`, `Specimen.soldPriceCents` / `firstPublishedAt` (drop `tankLocation`), `InventoryMovement.amountCents`, `MovementType.REVERSAL`, `PendingUpload`; MUS → SFT sequence row |
| `prisma/seed.ts` | Corals → SPS / LPS / SFT (with codes); Mushrooms under SFT; mushroom corals as `CF-SFT-00xx` |
| `src/modules/auth/permissions.ts` | Adds `livestock.undoSale` (Owner only) |
| `src/modules/livestock/codes.ts` | `formatSpecimenCode`, `isValidCategoryCode` (pure); `takeSpecimenCode` (tx) |
| `src/modules/livestock/transitions.ts` | Status transition table (pure) |
| `src/modules/catalog/description.ts` | Safe formatting subset → nodes (pure) |
| `src/modules/catalog/categories.ts`, `species.ts`, `actions.ts` | Category and species services and their server actions |
| `src/modules/media/storage.ts`, `local-storage.ts`, `process.ts`, `uploads.ts` | Storage interface and local driver, sharp pipeline, upload slots and the holding area |
| `src/app/api/uploads/route.ts`, `src/app/api/uploads/[token]/route.ts`, `src/app/api/media/[...key]/route.ts` | Create a slot, receive the upload, serve photos to admin users |
| `src/modules/livestock/service.ts`, `actions.ts` | Coral create, edit, transitions, undo, duplicate, discard, photos |
| `src/app/admin/(app)/categories/…`, `species/…`, `livestock/…` | Screens |
| `src/components/admin/Photo*.tsx`, `CoralCard.tsx`, `StatusActions.tsx` | Shared admin UI for those screens |
| `tests/unit/{codes,transitions,description}.test.ts` | Pure-rule tests |
| `tests/integration/{catalog,media,livestock}.test.ts` | Database and file tests |
| `tests/e2e/livestock-journeys.cjs` | Coral journeys on iPad and phone viewports |
| `.github/workflows/ci.yml` | Adds the WebKit runs |
| `docs/adr/0005-media-storage.md` | Decision record for photo storage |

---

### Task 1: Schema, seed and the undo permission

**Files:**
- Modify: `prisma/schema.prisma`, `prisma/seed.ts`, `src/modules/auth/permissions.ts`, `tests/unit/permissions.test.ts`, `tests/integration/seed.test.ts`, `tests/integration/constraints.test.ts`
- Create: migration `prisma/migrations/<ts>_catalogue_part1/migration.sql`, via `prisma migrate dev --create-only` then edited by hand for the sequence row

**Interfaces:**
- **Schema changes:**
  - `Category.specimenCode String? @unique`.
  - `Specimen`: drop `tankLocation`; add `soldPriceCents Int?` and `firstPublishedAt DateTime?`.
  - `InventoryMovement.amountCents Int?`.
  - `enum MovementType` gains `REVERSAL`.
  - New model:
    ```prisma
    model PendingUpload {
      id String @id @default(cuid(2))
      userId String
      tokenHash String @unique
      contentType String
      status PendingUploadStatus @default(WAITING) // WAITING | READY | ATTACHED
      keyBase String?
      width Int?
      height Int?
      dominantColour String?
      blurDataUrl String?
      warning String?
      expiresAt DateTime
      createdAt DateTime @default(now())
      @@index([userId, status])
    }
    ```
- **Migration SQL:**
  - adds `CHECK ("soldPriceCents" IS NULL OR "soldPriceCents" >= 0)`;
  - `UPDATE "SpecimenSequence" SET prefix='SFT' WHERE prefix='MUS'`.
- **Permissions:** `Permission` gains `"livestock.undoSale"`, for OWNER only.
- **Seed:**
  - Corals → SPS (code `SPS`), LPS (`LPS`), SFT ("Soft corals", `SFT`).
  - Sub-categories come from the sample `subType`, except every mushroom species goes into one sub-category, "Mushrooms", under SFT.
  - Sample `CF-MUS-00NN` becomes `CF-SFT-00NN` in the database.
  - `firstPublishedAt` = `publishedAt` for non-draft corals.
  - Sold sample corals get `soldPriceCents = priceCents`.
  - Sequences after seeding: SPS 147, LPS 91, SFT 53.

- [ ] **Step 1: Write the failing tests.**
  - `seed.test.ts`:
    - `"mushroom corals are CF-SFT with the sample numbers"`: the set of seeded codes equals the sample codes with `MUS` replaced by `SFT`.
    - `"coral categories carry their codes"`: the children of Corals are `[["LPS","LPS"],["SFT","Soft corals"],["SPS","SPS"]]` as `[code, name]`, sorted by code.
    - `"Mushrooms sits under Soft corals"`.
    - The sequence test expects `{ SPS: 147, LPS: 91, SFT: 53 }`.
  - `constraints.test.ts`:
    - `"category codes are unique"`;
    - `"sold price cannot be negative"`.
  - `permissions.test.ts`: add `"livestock.undoSale": [false, true, false]` to the expected table.
- [ ] **Step 2: Run the tests.** `npm test && npm run test:integration`. Expected: the new assertions FAIL.
- [ ] **Step 3: Write the schema, migration, permission and seed changes.** Then run `npx prisma migrate dev` (dev DB) and `npx prisma generate`. Remove the `tankLocation` use from the seed.
- [ ] **Step 4: Re-run the tests.** `npm test && npm run test:integration`. Expected: PASS.
- [ ] **Step 5: Run the other checks.** `npm run typecheck && npm run lint`. The admin prototype board still compiles; Task 7 replaces it.
- [ ] **Step 6: Commit.** "Phase 3: coral category codes, SFT, sale price and holding-area schema"

---

### Task 2: Pure rules (IDs, transitions, description formatting)

**Files:**
- Create: `src/modules/livestock/codes.ts`, `src/modules/livestock/transitions.ts`, `src/modules/catalog/description.ts`, `tests/unit/codes.test.ts`, `tests/unit/transitions.test.ts`, `tests/unit/description.test.ts`

**Interfaces (produced):**
```ts
// codes.ts
export function formatSpecimenCode(code: string, n: number): string;       // ("SFT", 7) → "CF-SFT-0007"; (… ,12345) → "CF-SFT-12345"
export function isValidCategoryCode(code: string): boolean;                // /^[A-Z]{3}$/
export function takeSpecimenCode(tx: Prisma.TransactionClient, code: string): Promise<string>;
// INSERT … ON CONFLICT DO NOTHING (nextValue 1), then UPDATE … SET "nextValue" = "nextValue" + 1 RETURNING "nextValue" - 1

// transitions.ts
export type CoralState = { status: SpecimenStatus; soldChannel: "ONLINE" | "IN_STORE" | null; unavailableReason: UnavailableReason | null; firstPublishedAt: Date | null; photoCount: number };
export type CoralAction = "publish" | "unpublish" | "markSoldInStore" | "markUnavailable" | "makeAvailable" | "undoSale" | "undoLost" | "discard";
export function nextStatus(state: CoralState, action: CoralAction, ctx?: { reason?: UnavailableReason }):
  { ok: true; to: SpecimenStatus | "DELETED"; permission: Permission } | { ok: false; reason: string };

// description.ts
export type DescNode = { type: "p"; children: Inline[] } | { type: "ul"; items: Inline[][] };
export type Inline = { type: "text"; text: string } | { type: "strong"; text: string } | { type: "link"; text: string; href: string };
export function parseDescription(src: string): DescNode[];  // blank-line paragraphs; "- " lines → list; **bold**; [text](https://… | http://…) only
```

- [ ] **Step 1: Write the failing tests.**
  - `codes.test.ts`:
    - formats 7 → `CF-SFT-0007`, 142 → `CF-SPS-0142`, 9999 → `CF-SPS-9999`, 10000 → `CF-SPS-10000`;
    - `isValidCategoryCode` accepts `SFT` and rejects `sft`, `SF`, `SFTX`, `S1T`.
  - `transitions.test.ts`: a table test over every `CoralAction` × relevant state. In particular:
    - `publish` from DRAFT with 0 photos is refused with "Add at least one photo before publishing.";
    - `publish` from DRAFT with photos → AVAILABLE, `catalog.publish`;
    - `unpublish` from AVAILABLE → DRAFT, `catalog.publish`;
    - `markSoldInStore` from AVAILABLE → SOLD, `livestock.status`;
    - `markSoldInStore` from RESERVED is refused with "This coral is in a customer's checkout.";
    - `markUnavailable` from AVAILABLE or DRAFT → UNAVAILABLE;
    - `makeAvailable` from UNAVAILABLE, unless the reason is LOST → AVAILABLE;
    - `undoSale` from SOLD + IN_STORE → AVAILABLE, `livestock.undoSale`;
    - `undoSale` from SOLD + ONLINE is refused with "Online sales can't be undone here.";
    - `undoLost` from UNAVAILABLE + LOST → AVAILABLE, `livestock.undoSale`;
    - `discard` from DRAFT with `firstPublishedAt` null → `"DELETED"`, `catalog.edit`;
    - `discard` when it has ever been published is refused with "Only drafts that were never published can be discarded.";
    - every action from RESERVED is refused ("This coral is in a customer's checkout.").
  - `description.test.ts`:
    - paragraphs and lists;
    - `**bold**`;
    - `[shop](https://example.com)` becomes a link;
    - `[x](javascript:alert(1))` stays plain text;
    - `<script>` comes out as text, never markup;
    - a 10 KB input parses in under 50 ms.
- [ ] **Step 2: Run the tests.** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement the three modules** (`takeSpecimenCode` uses `$queryRaw`).
- [ ] **Step 4: Re-run the tests.** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** "Phase 3: coral ID format, status transition rules, safe descriptions"

---

### Task 3: Categories

**Files:**
- Create: `src/modules/catalog/categories.ts`, `src/modules/catalog/actions.ts` (category actions now, species actions added in Task 4), `src/app/admin/(app)/categories/page.tsx`, `src/app/admin/(app)/categories/CategoryTree.tsx`, `tests/integration/catalog.test.ts`
- Modify: `src/components/admin/AdminShell.tsx` (nav: "Categories", `catalog.edit`), `tests/unit/guards.test.ts` (check every `src/modules/**/actions.ts`)

**Interfaces:** each function takes `(actor: Actor, input: unknown)` and returns `Result<…>` in the shape of `src/modules/users/service.ts`. Each one is zod-validated, checks `catalog.edit`, and writes audit `category.*`.
- `listCategoryTree(actor)` returns nested groups → categories → sub-categories with `specimenCount` and `codeLocked`.
- `createCategory(actor, { parentId, name, code? })`:
  - depth ≤ 3;
  - `code` is required and valid only when the parent is the Corals group, and refused anywhere else;
  - the slug comes from the name, unique under its parent.
- `renameCategory(actor, { id, name })`.
- `setCategoryCode(actor, { id, code })`: refused with "This code is in use by corals and can't change." once any specimen of a species in that category or its sub-categories exists.
- `moveCategory(actor, { id, direction: "up" | "down" })` swaps `sortOrder` with the sibling.
- `setCategoryHidden(actor, { id, hidden })`.

- [ ] **Step 1: Write the failing tests** in `catalog.test.ts` (categories describe):
  - create a sub-category under SPS;
  - a 4th level is refused with "Categories go at most three levels deep.";
  - a code under Equipment is refused;
  - a duplicate code is refused with "That code is already used by another category.";
  - a code change after a coral exists is refused;
  - a code change before any coral works;
  - moving up and down reorders siblings only;
  - a disabled actor is refused;
  - each change writes one audit row.
  - `guards.test.ts`: walk `src/modules/**/actions.ts`, every exported function calls `await requireActor()`.
- [ ] **Step 2: Run the tests.** `npm run test:integration -- catalog && npm test`. Expected: FAIL.
- [ ] **Step 3: Implement the service, actions, page and tree.**
  - The tree is a list with indentation.
  - Rows have "Rename", "Up", "Down", "Hide" or "Show", and "Add sub-category" buttons (no dragging).
  - The code is shown as a mono badge `SPS`, with a lock icon when locked.
  - The page calls `requirePermission("catalog.edit")`.
- [ ] **Step 4: Re-run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** "Phase 3: categories screen with coral ID codes"

---

### Task 4: Species

**Files:**
- Create: `src/modules/catalog/species.ts`, `src/app/admin/(app)/species/page.tsx`, `src/app/admin/(app)/species/[id]/page.tsx`, `src/app/admin/(app)/species/SpeciesForm.tsx`, `src/components/admin/Description.tsx` (renders `DescNode[]`)
- Modify: `src/modules/catalog/actions.ts`, `tests/integration/catalog.test.ts`, `AdminShell.tsx` (nav: "Species", `catalog.edit`)

**Interfaces:** a species is a `Product` with `inventoryModel = SPECIMEN`, `isLivestock = true`.
- `SpeciesInput = { name: string (1–100); scientificName?: string; categoryId: string; care: { lighting?, flow?, placement?, difficulty?, growth?, reefSafe?: boolean, temperament? }; colourTags: string[]; description: string (≤ 5000); highlights: string[] (≤ 6) }`.
- `categoryId` must be a coral category or sub-category, i.e. under Corals.
- Functions:
  - `listSpecies(actor, { q? })`: name, scientific name, category path, coral counts by status;
  - `createSpecies(actor, input)`: the slug is unique and taken from the name;
  - `updateSpecies(actor, { id, ...input })`;
  - `archiveSpecies(actor, { id })`: needs `catalog.archive`, and is refused while it has Available or Reserved corals.
- Stored fields: `descriptionJson = { text }` with the raw source (rendered through `parseDescription`), and care in `careProfile`.

- [ ] **Step 1: Write the failing tests** (`catalog.test.ts`, species describe):
  - create and update round-trip every field;
  - a non-coral category is refused;
  - a duplicate name gets a distinct slug (`fox-flame-acropora-2`);
  - archive is refused while a coral is Available;
  - Staff archive is refused (`catalog.archive`);
  - audit rows are written.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement the service, actions and screens.**
  - The list has search and links to edit.
  - The form uses the shared `Input`/`Label`/`Button`, a category select grouped by SPS / LPS / SFT, and the care fields as selects.
  - The description is a textarea with a live preview through `Description`.
- [ ] **Step 4: Re-run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** "Phase 3: species templates"

---

### Task 5: Photos (storage, upload, processing, serving)

**Files:**
- Create: `src/modules/media/storage.ts`, `src/modules/media/local-storage.ts`, `src/modules/media/process.ts`, `src/modules/media/uploads.ts`, `src/app/api/uploads/route.ts`, `src/app/api/uploads/[token]/route.ts`, `src/app/api/media/[...key]/route.ts`, `tests/integration/media.test.ts`, `tests/fixtures/` (orientation-6 JPEG, 20000×20000 PNG made in the test, a text file renamed `.jpg`)
- Modify: `src/env.ts` (`MEDIA_DIR`, default `.media`), `.env.example`, `.gitignore` (`.media/`), `src/modules/auth/auth.ts` (no change; uploads aren't Better Auth paths)

**Interfaces:**
```ts
// storage.ts
export interface MediaStorage { put(key: string, data: Buffer, contentType: string): Promise<void>; get(key: string): Promise<{ data: Buffer; contentType: string } | null>; delete(prefix: string): Promise<void>; }
export function mediaStorage(): MediaStorage; // local driver now; R2 in Phase 7

// process.ts
export type Processed = { width: number; height: number; dominantColour: string; blurDataUrl: string; warning?: string; files: { key: string; width: number; format: "webp" | "jpeg" }[] };
export function processPhoto(input: Buffer, keyBase: string): Promise<Processed>;
// sharp(input, { limitInputPixels: 50_000_000 }).rotate() (orientation), .toColourspace("srgb"), no .modulate/.sharpen/etc.;
// original stored as `${keyBase}/original` untouched; widths [2400,1600,1000,600,400].filter(w => w <= width);
// files `${keyBase}/${w}.webp` (quality 82) and `${keyBase}/${w}.jpg` (quality 85, mozjpeg); metadata stripped (sharp default: no withMetadata)

// uploads.ts
export function createUploadSlot(actor: Actor, input: { contentType: string; size: number }): Promise<Result<{ uploadId: string; uploadUrl: string; expiresAt: Date }>>;
export function receiveUpload(actor: Actor, token: string, body: Buffer, contentType: string): Promise<Result<{ uploadId: string; width: number; height: number; warning?: string }>>;
export function takeReadyUploads(tx: Prisma.TransactionClient, userId: string, uploadIds: string[]): Promise<PendingUpload[]>; // marks ATTACHED; refuses ids not READY or not this user's
export function purgeStaleUploads(): Promise<number>; // WAITING/READY older than 24 h: delete files and rows; called from createUploadSlot
```
- **Upload URL:** `/api/uploads/<token>`. The token is 32 random bytes in base64url; only its SHA-256 is stored.
- **Content checks:** the request content type must match the slot, and the size must be ≤ the declared size ≤ 25 MB.
- **Magic-byte check** with `sharp(…).metadata()`: format must be jpeg, png or webp. Otherwise "This file isn't a photo."
- **Size checks:**
  - long edge < 1000 is refused: "This photo is too small (under 1000 px).";
  - long edge < 2400 gets the warning "Smaller than recommended for zoom (2400 px)."
- **Serving:** `GET /api/media/<key>` needs `getActor()` and `catalog.edit`, and returns `Cache-Control: private, max-age=3600`. Signed-out requests get 404.

- [ ] **Step 1: Write the failing tests** in `media.test.ts` (`MEDIA_DIR` set to a temp dir):
  - `processPhoto` on `public/photos/acropora-lime.jpg` (2000 px wide):
    - produces widths 1600, 1000, 600, 400 (not 2400), each in webp and jpeg;
    - the warning is set;
    - the mean RGB of the 400 px JPEG is within 6 of the mean of the original resized to 400 by sharp with no colour ops (colours unchanged);
    - no output has EXIF (`metadata().exif` undefined).
  - **Orientation-6 fixture:** output width and height are swapped relative to the raw pixels (Review Focus 2).
  - **20000×20000 PNG:** refused (Review Focus 3).
  - **Text file named `.jpg`:** "This file isn't a photo."
  - **Upload slots:**
    - a slot by a disabled actor is refused;
    - a body over the declared size is refused;
    - a wrong content type is refused;
    - an expired token is refused;
    - another user's token is refused ("This upload address isn't yours.");
    - **a second PUT to the same token is refused and only one READY upload exists** (Review Focus 1).
  - **`takeReadyUploads`:** refuses another user's ids, and marks ATTACHED.
  - **`purgeStaleUploads`:** removes a 25-hour-old READY upload and its files, and keeps a fresh one.
  - **Serving route** (call the route handler with a Request): signed-out is 404; a signed-in owner gets 200 with `private` cache.
- [ ] **Step 2: Run the tests.** `npm run test:integration -- media`. Expected: FAIL.
- [ ] **Step 3: Implement the storage, processing, upload service and the three routes.** Upload routes call `getActor()` and refuse with 401 JSON when there is none.
- [ ] **Step 4: Re-run the tests.** Expected: PASS. Then run `npm run build && npm run check:security`. Expected: pass.
- [ ] **Step 5: Commit.** "Phase 3: photo uploads with a holding area, sharp sizes, admin-only serving"

---

### Task 6: Corals service

**Files:**
- Create: `src/modules/livestock/service.ts`, `src/modules/livestock/actions.ts`, `tests/integration/livestock.test.ts`

**Interfaces** (actor-explicit, returning `Result`; status changes use `nextStatus`, check its `permission` with `can`, and do one conditional `updateMany({ where: { id, status: from } })`; count 0 → "This coral changed while you were working. Refresh and try again."):
- `createCoral(actor, { speciesId, priceCents, sizeNote?, notes?, uploadIds: string[], publish: boolean })`:
  - needs `catalog.edit`, plus `catalog.publish` if `publish`;
  - one transaction: the code comes from the species' coral category's `specimenCode` (walking up from a sub-category) via `takeSpecimenCode`; a species without a coded category is refused with "This species' category has no ID code yet.";
  - `takeReadyUploads` → `ProductImage` rows (first is primary; `altText` = `"<species> <code>"`; `r2KeyBase` = the upload `keyBase`);
  - a movement (`STATUS_CHANGE`, `toStatus`) and audit `coral.created`;
  - returns `{ code }`.
- `updateCoral(actor, { code, priceCents?, sizeNote?, notes? })`:
  - refused unless the status is DRAFT, AVAILABLE or UNAVAILABLE (Review Focus 4: "This coral is sold or in a checkout and can't be edited.");
  - a price change needs `catalog.price` once `firstPublishedAt` is set; Staff on a never-published draft may change it.
- `changeCoralStatus(actor, { code, action, reason?, salePriceCents?, note? })` covers publish, unpublish, markSoldInStore, markUnavailable, makeAvailable, undoSale, undoLost:
  - **publish** sets `publishedAt` and, the first time, `firstPublishedAt`;
  - **markSoldInStore** sets `soldChannel IN_STORE`, `soldAt` and `soldPriceCents = salePriceCents ?? priceCents`, with movement `SALE_IN_STORE` (`amountCents`);
  - **markUnavailable LOST** writes movement `LIVESTOCK_LOSS`;
  - **undo\*** clears the sale fields, writes movement `REVERSAL` with `reason = note` (required: "Say why you're undoing this."), and audit `coral.sale_undone` or `coral.loss_undone`.
- `duplicateCoral(actor, { code, uploadIds, priceCents })` creates a new DRAFT of the same species, with a new code.
- `discardDraft(actor, { code })` deletes the specimen, its images and its files. The code is left unused.
- Photo functions:
  - `addCoralPhotos(actor, { code, uploadIds })`: refused when the total would go over 8 ("A coral can have at most 8 photos.");
  - `reorderCoralPhotos(actor, { code, imageIds })`: the first becomes primary;
  - `setPhotoAltText(actor, { imageId, altText })`;
  - `deleteCoralPhoto(actor, { imageId })`: refused if it's the last photo of a non-draft coral.
- Reads:
  - `listCorals(actor, { status?, q? })` for the board: code, species, scientific name, price, status, primary image key, publishedAt, days listed, reserving order number and expiry;
  - `getCoral(actor, code)` for detail, with images and history (movements and audit, newest first, with actor names).

- [ ] **Step 1: Write the failing tests** in `livestock.test.ts`:
  - **ID concurrency:** 20 `createCoral` calls in parallel for one SPS species return 20 distinct codes, exactly `CF-SPS-0147`…`CF-SPS-0166` (sequence from seed).
  - **ID independence:** an SFT coral takes `CF-SFT-0053` and doesn't touch SPS.
  - **Moving species** (Review Focus 5): move a species from SPS to LPS via `updateSpecies`; its existing coral keeps `CF-SPS-…`; the next coral is `CF-LPS-…`.
  - Two parallel `markSoldInStore` on one coral give exactly one ok.
  - `markSoldInStore` on seeded reserved `CF-SPS-0139` is refused, and the message names `CF-10043`.
  - In-store sale stores `soldPriceCents` and a `SALE_IN_STORE` movement with `amountCents`.
  - Owner `undoSale` restores AVAILABLE with the same code and clears the sale fields. Staff and Developer `undoSale` are refused.
  - `undoSale` of an ONLINE sale is refused.
  - Staff price change on a published coral is refused; on a never-published draft it's allowed.
  - Edits to a SOLD coral are refused (Review Focus 4).
  - Publish without photos is refused; with an attached upload it works and sets `firstPublishedAt`.
  - `discardDraft` works for a never-published draft and is refused after unpublish.
  - Photo limit of 8; deleting the last photo of an Available coral is refused.
  - Every status change writes exactly one movement and one audit row.
- [ ] **Step 2: Run the tests.** `npm run test:integration -- livestock`. Expected: FAIL.
- [ ] **Step 3: Implement the service and actions.**
- [ ] **Step 4: Re-run the tests and the guards test.** `npm run test:integration && npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** "Phase 3: corals service with IDs, statuses, undo and history"

---

### Task 7: Coral screens (board, new coral, detail)

**Files:**
- Replace: `src/app/admin/(app)/livestock/page.tsx` (server, `requirePermission("livestock.status")`, `listCorals`), `LivestockBoard.tsx` (client, takes data via props)
- Create: `src/app/admin/(app)/livestock/new/page.tsx` + `NewCoralFlow.tsx`, `src/app/admin/(app)/livestock/[code]/page.tsx` + `CoralDetail.tsx`, `src/components/admin/PhotoPicker.tsx`, `CoralCard.tsx`, `StatusActions.tsx`, `tests/e2e/livestock-journeys.cjs`
- Modify: `scripts/e2e-setup.ts` (also empties `MEDIA_DIR`), `AdminShell.tsx` ("New specimen" → "New coral", link `/admin/livestock/new`)

**Interfaces:**
- **`PhotoPicker({ max, onChange(uploadIds) })`:**
  - `<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple>` plus a "Choose from library" input without `capture`;
  - per file: POST a slot, then PUT, showing progress, the warning and a "Retry" button on failure (a retry gets a new slot);
  - thumbnails with "Move left", "Move right" and "Remove" buttons.
- **Board:**
  - tabs with counts: Available, Reserved, Sold, Unavailable, Draft, All;
  - search by ID or species;
  - board view (`CoralCard`: primary photo via `/api/media/<key>/400.webp`, `PhotoPlaceholder` if none, ID in `.t-id`, species, price, status pill);
  - table view: ID · photo · species · price · status · listed · days listed;
  - Reserved cards show "In checkout CF-10043, expires …".
- **New coral:** the steps on one page. Photos, then species (searchable list plus "+ New species", which opens the species form in a dialog), then price (S$, entered as dollars and stored as cents), size, notes. Then "Save as draft" or "Publish now", which is disabled until there's a photo. After saving, the coral's detail page shows the new ID.
- **Detail:**
  - photos (add, reorder, alt text, delete);
  - fields (price read-only when not allowed, with "Ask the Owner to change prices");
  - `StatusActions` (only allowed actions, from `nextStatus` + `can`);
  - confirmation dialogs: "Mark CF-SPS-0142 as sold in store for S$85?" (sale price editable) and "Mark CF-… as lost?";
  - Owner "Undo" with a required reason;
  - "Duplicate as new coral";
  - "Discard draft";
  - a history list.
- The prototype marker is removed from Livestock.

- [ ] **Step 1: Write the failing journeys** in `tests/e2e/livestock-journeys.cjs`, in the same harness style. Contexts are `devices["iPad Pro 11"]` and `devices["iPhone 13"]`; the browser type comes from `process.env.BROWSER || "chromium"`.
  - `"owner adds a coral on iPad: photo, species, price, draft, then publish"`:
    - upload `public/photos/hammer-green.jpg` and see the warning "Smaller than recommended";
    - pick "Hammer Coral" and price 120;
    - "Save as draft" lands on a detail page whose heading contains `CF-LPS-0091`;
    - "Publish" changes the status to Available.
  - `"staff adds a coral on a phone with a new species"`: the species is created inline and the coral gets a `CF-SFT-` code once a Mushrooms sub-category is chosen.
  - `"board tabs and search find a coral by ID"`.
  - `"mark sold in store asks for confirmation and records the price"`.
  - `"a coral in a checkout can't be marked sold"`: the action is absent on `CF-SPS-0139`, and the detail shows `CF-10043`.
  - `"owner undoes an in-store sale; the ID stays"`.
  - `"staff can't change the price of a published coral"`: the field is read-only and the server refuses a forged action call (call the server action endpoint via `fetch` from the page with the form's action id, expect an error message).
  - `"photos aren't reachable signed out"`: GET of a media URL in a fresh context returns 404.
  - `"no sideways scrolling on iPad and phone for board, new coral and detail"`.
  - `"no JavaScript errors"`.
- [ ] **Step 2: Run the journeys.** `DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup && npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start &`, then the journeys. Expected: FAIL.
- [ ] **Step 3: Implement the screens.**
- [ ] **Step 4: Run every check.** Livestock journeys, admin journeys (26/26), consumer journeys (41/41), `npm test`, `npm run test:integration`, contrast, `check:security`. Expected: all pass.
- [ ] **Step 5: Commit.** "Phase 3: livestock board, new coral flow and coral detail"

---

### Task 8: WebKit in CI, screenshots, docs and the owner checkpoint

**Files:**
- Modify: `.github/workflows/ci.yml`, `tests/e2e/admin-journeys.cjs` (browser from `BROWSER`), `tests/e2e/admin-screenshots.cjs`, `CLAUDE.md`, `docs/HANDOVER.md`, `README.md`
- Create: `docs/adr/0005-media-storage.md`, `docs/design/phase3/`

- [ ] **Step 1: Extend CI.**
  - After the Chromium journeys: `npx playwright install --with-deps webkit`, then `npm run e2e:setup && BROWSER=webkit node tests/e2e/admin-journeys.cjs`, then `npm run e2e:setup && BROWSER=webkit node tests/e2e/livestock-journeys.cjs`.
  - Also run `npm run e2e:setup && node tests/e2e/livestock-journeys.cjs` (Chromium) before them.
  - Expected locally: the Chromium parts pass. WebKit can't run here, so its first real run is on GitHub.
- [ ] **Step 2: Screenshots and recording.**
  - Extend `admin-screenshots.cjs` with an `ipad` context (`devices["iPad Pro 11"]`) and the screens: categories, species edit, livestock board, new coral (with a photo picked), coral detail, mark-sold confirmation.
  - Record the new-coral flow on iPad with `recordVideo` to `docs/design/phase3/new-coral-ipad.webm`.
  - Output to `docs/design/phase3/`. View each image and fix anything that looks wrong.
- [ ] **Step 3: Docs.**
  - ADR 0005: local storage now, the R2 driver in Phase 7, the holding area, no crop, the warning threshold, admin-only serving.
  - CLAUDE.md: commands (livestock journeys, `MEDIA_DIR`), where things live (`src/modules/{catalog,livestock,media}`), and the rule that coral IDs never change.
  - HANDOVER: Part 1 delivered, the Phase 7 R2 item, and the "Tank" row removal in Phase 4.
- [ ] **Step 4: Commit and push.** "Phase 3 Part 1: WebKit journeys in CI, screenshots and docs". Then watch GitHub CI to success, fixing anything it finds (never skip a test).
- [ ] **Step 5: OWNER CHECKPOINT.** Send the developer the screenshots and recording to forward to the owner. **Stop until the developer reports the owner's answer.** Changes the owner asks for go into the Part 2 plan or a small fix task, whichever fits.

---

## Final verification (after Task 8)

1. `npm run typecheck`
2. `npm run lint`
3. `npm run format:check`
4. `npm test`
5. `npm run test:integration`
6. `npm run build`
7. `npm run check:security`
8. `node scripts/check-contrast.mjs`
9. consumer 41/41, admin and livestock journeys (Chromium here)
10. GitHub CI green, including WebKit
