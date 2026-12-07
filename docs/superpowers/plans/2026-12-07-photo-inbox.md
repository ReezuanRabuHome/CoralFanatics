# Photo inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shared admin Photo inbox (`/admin/inbox`) where people with `catalog.edit` bulk-upload photos, then turn ticked photos into a new coral/unique piece or a new product through the existing forms.

**Architecture:** Inbox photos are `PendingUpload` rows that belong to an `InboxBatch` (one per drop or pick). They reuse the one-time slot, the upload route, `processPhoto` and `attachUploads`; `takeReadyUploads` learns to take a shared inbox row as well as the actor's own form uploads, so a pre-placed inbox photo is just an upload id in the form's existing `uploadIds`. A nullable unique `inboxHash` (SHA-256 of the bytes, set only while the photo sits in the inbox) gives the duplicate rule without a partial index. Previews use the existing signed-in `/api/media` route; the public `/media` route only serves `ProductImage` rows, so inbox photos are unreachable there.

**Tech Stack:** Next.js 16 App Router (server components + server actions), Prisma 7 / PostgreSQL, Vitest (unit + integration), Playwright journeys (`.cjs`).

**Spec:** `docs/superpowers/specs/2026-12-07-photo-inbox-design.md`

## Global Constraints

- Permission: `catalog.edit` for upload, use and delete; every page calls `requirePermission`, every action `requireActor()` then a service with `requireCan` (enforced by `tests/unit/guards.test.ts`).
- Audit rows: `inbox.upload_started` (per batch), `inbox.photos_used` (per item saved with inbox photos), `inbox.photos_deleted` (per delete).
- Files as today: JPEG, PNG or WebP, ≤ 25 MB, ≥ 1,000 px long side; resize/encode only (`processPhoto` unchanged).
- Inbox photos: never purged after 24 h, not counted in the per-person 40; inbox cap **2,000** (READY + open WAITING inbox slots).
- Duplicate (same bytes as a READY inbox photo): skipped with **"Already in the inbox."**
- Order: batch start (oldest first), then file name, then id.
- Up to 8 photos per item (`MAX_PHOTOS`).
- Server processing stays one at a time with at most 4 waiting; the client runs **2** uploads at once and retries a 503 by itself.
- Nothing in the inbox is public: `/media/...` stays 404 for inbox keys; previews via `/api/media/...` (signed in, `catalog.edit`).
- Design: Deep sea tokens, Newsreader page title, gold primary button, `field` borders, plain copy, no badges; phone grid 3 across with a bottom action bar above the mobile tabs.
- Never `migrate reset`. Money untouched.

## Review Focus

1. Two people use the same inbox photo at once → exactly one item gets it; the other save is refused in words and its item is not created (transaction rolls back). Test: Task 2 race test.
2. The same file dropped twice in one batch, or uploaded by two people at once → one photo, the other "Already in the inbox." Test: Task 2 concurrent duplicate test.
3. A ticked photo deleted or used by someone else before the form opens → the form opens with the remaining ones and says how many are gone. Test: Task 3 `inboxPhotosFor` test.
4. The server busy (503) during a 300-photo upload → files wait and retry, never marked failed for being busy. Test: Task 4 unit test of `uploadOne` retry.
5. The daily purge running while inbox photos are older than 24 h → inbox photos stay; a form upload of the same age goes. Test: Task 1 purge test.

---

### Task 1: Schema, slots, receive, purge and cap

**Files:**
- Modify: `prisma/schema.prisma` (new `InboxBatch`; `PendingUpload.inboxBatchId`, `fileName`, `inboxHash @unique`, index `[inboxBatchId, status]`)
- Create: `prisma/migrations/20261207090000_photo_inbox/migration.sql`
- Create: `src/modules/media/inbox-rules.ts` (client-safe constants)
- Modify: `src/modules/media/uploads.ts`
- Test: `tests/integration/photo-inbox.test.ts`

**Interfaces:**
- Produces (`inbox-rules.ts`): `MAX_INBOX = 2000`, `ALREADY_IN_INBOX = "Already in the inbox."`, `INBOX_FULL = "The inbox is full (2,000 photos). Turn some into items or delete some first."`, `INBOX_TAKEN = "Someone has just used or deleted one of these photos. Go back to the photo inbox and tick them again."`
- Produces (`uploads.ts`): `createUploadSlot(actor, { contentType, size, inbox?: { batchId: string; fileName: string; sha256?: string } })` — inbox slots skip the 40 cap, check the 2,000 cap under `pg_advisory_xact_lock`, refuse a known `sha256` with `ALREADY_IN_INBOX`, and refuse a batch that isn't the actor's. `receiveUpload` hashes inbox bodies, refuses a known hash, and claims with `inboxHash` (a P2002 on the claim → slot deleted, `ALREADY_IN_INBOX`). `purgeStaleUploads` keeps READY inbox rows.

- [ ] **Step 1: Write failing integration tests** in `tests/integration/photo-inbox.test.ts` (same setup as `media.test.ts`: temp `MEDIA_DIR`, `resetData`, owner + staff):
  - `inbox uploads don't count toward the 40` — 40 form slots for staff, then an inbox slot is `ok`.
  - `the inbox holds up to 2,000` — insert 2,000 READY inbox rows by SQL (`createMany`), next inbox slot → `{ ok:false, error: INBOX_FULL }`.
  - `the same bytes are skipped: at slot time with sha256 and on receipt` — upload LIME to inbox; second slot with the right sha256 → `ALREADY_IN_INBOX`; second slot without sha256, receive → `ALREADY_IN_INBOX` and its row is gone.
  - `two identical uploads at once give one photo` — two slots, `Promise.all` receive → one ok, one `ALREADY_IN_INBOX`; one READY row.
  - `a batch that isn't yours is refused` — owner's batch id in staff's slot → `"That upload batch isn't yours."`
  - `inbox photos survive the 24-hour clean-up` — inbox READY row + form READY row both 25 h old; `purgeStaleUploads()` → 1; inbox row and files remain.
  - `no permission, no slot` — an inbox slot for a DISABLED actor (every role holds `catalog.edit`, so a disabled user is the refusal case) → `ok:false`.
- [ ] **Step 2: Run** `npm run test:integration -- photo-inbox` → FAIL (module/columns missing).
- [ ] **Step 3: Schema + migration.** `InboxBatch { id String @id @default(cuid(2)); userId String; fileCount Int; createdAt DateTime @default(now()); photos PendingUpload[]; @@index([createdAt]) }`. Migration SQL from `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script` (shadow DB as configured), then `npm run db:deploy` on dev and test DBs.
- [ ] **Step 4: Implement** the `uploads.ts` changes above (slot: `inbox` schema `z.object({ batchId: z.string().min(1).max(40), fileName: z.string().trim().min(1).max(200), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional() })`).
- [ ] **Step 5: Run** the tests → PASS; also `npm run test:integration -- media` still PASS.
- [ ] **Step 6: Commit** `Photo inbox: inbox batches, slots, duplicates, cap, no purge`.

### Task 2: Inbox service (batch, list, use, delete) and the race

**Files:**
- Create: `src/modules/media/inbox.ts`, `src/modules/media/actions.ts` ("use server")
- Modify: `src/modules/media/uploads.ts` (`takeReadyUploads`), `src/modules/media/attach.ts` (audit `inbox.photos_used`)
- Test: `tests/integration/photo-inbox.test.ts`

**Interfaces:**
- Produces: `startInboxBatch(actor, { files: number /* 1..2000 */ }): Promise<Result<{ batchId: string }>>` (audit `inbox.upload_started`, entityType `photo-inbox`, entityId batch id, after `{ files }`).
- `listInbox(actor): Promise<Result<{ photos: InboxPhoto[] }>>` with `InboxPhoto = { id; keyBase; fileName; addedBy: string; addedAt: Date; warning: string | null }`, READY + processed only, ordered batch `createdAt`, `fileName`, `id`.
- `inboxPhotosFor(actor, ids: string[]): Promise<Result<{ photos: { id; keyBase }[]; missing: number }>>` — in the order given, at most 8 ids honoured.
- `deleteInboxPhotos(actor, { ids: string[] }): Promise<Result<{ deleted: number }>>` — one `DELETE … RETURNING "keyBase"` (inbox, READY only) + audit `inbox.photos_deleted` in one transaction, then `deleteQuietly` each.
- Actions: `startInboxBatchAction`, `deleteInboxPhotosAction` (revalidate `/admin/inbox`).
- `takeReadyUploads(tx, userId, ids)` now takes rows where `status READY, width not null` and (`userId` matches and not inbox) **or** inbox; sets `status ATTACHED, inboxHash null`; when short and any requested id is an inbox row → `INBOX_TAKEN`.
- `attachUploads` writes `inbox.photos_used` (entityType `photo-inbox`, entityId `inbox`, after `{ photos, specimenId | productId }`) when any taken row came from the inbox.

- [ ] **Step 1: Failing tests:**
  - `listInbox is shared and ordered by batch then file name` — staff batch A (files `b.jpg`, `a.jpg`), owner batch B later (`0.jpg`) → order `a.jpg, b.jpg, 0.jpg`, `addedBy` names.
  - `a coral made from inbox photos takes them in tick order and empties the inbox` — `createCoral(owner, { …, uploadIds: [p2, p1] })` → images sortOrder 0 = p2 (primary), rows ATTACHED, `listInbox` empty, one `inbox.photos_used` audit.
  - `another person's inbox photo can be used (shared)` — staff uploads, owner creates a product with it → ok.
  - `two people using one inbox photo at once: exactly one item gets it` — `Promise.all([createCoral(owner,…[p]), createProduct(staff,…[p])])` → one ok, other `{ ok:false, error: INBOX_TAKEN }`; `productImage.count({ where: { r2KeyBase } }) === 1`; no orphan specimen/product from the refused one.
  - `delete removes rows and files, with an audit row; a used photo can't be deleted` — delete [p1, used p2] → `deleted: 1`, file gone, p2 untouched.
  - `delete carries on when storage can't delete` — spy `LocalStorage.prototype.delete` to throw → still `ok`, row gone, error logged.
  - `inboxPhotosFor keeps the tick order and counts the missing` — [p3, gone, p1] → photos [p3, p1], missing 1.
  - `no catalog.edit → refused` for list/delete/start (use an actor with `status: "DISABLED"`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** → PASS, plus `media`, `livestock`, `products` integration files.
- [ ] **Step 5: Commit** `Photo inbox: shared list, use from forms, delete, race-safe claim`.

### Task 3: Preview and public route checks

**Files:**
- Test: `tests/integration/photo-inbox.test.ts` (route section)

- [ ] **Step 1: Tests (no code change expected):** `GET /api/media/uploads/<id>/400.webp` → 404 signed out, 200 for staff session; `GET /media/uploads/<id>/400.webp` (public route) → 404 while the photo is in the inbox.
- [ ] **Step 2: Run** → PASS (if not, fix the route). **Commit** with Task 2 or alone.

### Task 4: Client upload queue (pure helpers, unit-tested)

**Files:**
- Create: `src/components/admin/inbox/upload-queue.ts`
- Test: `tests/unit/inbox-upload.test.ts`

**Interfaces:**
- `uploadOne(file: { type: string; size: number; name: string; body: Blob }, opts: { batchId: string; sha256?: string }, deps: { fetch: typeof fetch; wait: (ms: number) => Promise<void> }): Promise<{ state: "ready"; warning?: string } | { state: "duplicate" } | { state: "error"; error: string }>` — POST `/api/uploads` with `inbox`, PUT; on PUT 503 wait (`retry-after` seconds, default 5) and PUT again to the same address (up to 120 tries); a slot `error === ALREADY_IN_INBOX` → `duplicate`.
- `isPhotoFile(name, type): boolean` (jpeg/png/webp by type or extension) and `filesFromDataTransfer(dt: DataTransfer): Promise<File[]>` (folder walk via `webkitGetAsEntry`, `readEntries` until empty; falls back to `dt.files`).
- `UPLOADS_AT_ONCE = 2`.

- [ ] **Step 1: Failing unit tests:** 503 twice then 200 → `ready`, `wait` called with 5000 twice, slot asked once; slot refused with `ALREADY_IN_INBOX` → `duplicate`, no PUT; PUT 400 error → `error` with its message; `isPhotoFile("IMG_1.HEIC","")` false, `("a.JPG","")` true.
- [ ] **Step 2: Run** `npm test -- inbox-upload` → FAIL. **Step 3: Implement.** **Step 4: PASS.** **Step 5: Commit.**

### Task 5: Inbox page, menu, forms with pre-placed photos, Save and next

**Files:**
- Create: `src/app/admin/(app)/inbox/page.tsx` (server; `requirePermission("catalog.edit")`, `listInbox`), `InboxView.tsx` (client: uploader + grid + action bar + delete dialog)
- Modify: `src/components/admin/AdminShell.tsx` (Photo inbox after Products), `AdminNav.tsx` (icon `inbox: Inbox`)
- Modify: `src/components/admin/PhotoPicker.tsx` (`initial?: { uploadId: string; keyBase: string }[]` shown as ready, reorderable, removable)
- Modify: `src/app/admin/(app)/livestock/new/page.tsx` + `NewCoralFlow.tsx`, `src/app/admin/(app)/products/new/page.tsx` + `ProductForm.tsx` (`searchParams.inbox` = comma-separated ids → `inboxPhotosFor`; `fromInbox` shows "Photo inbox" back link, a missing-photos note and **Save and next**)

Decisions: tiles are `<button aria-pressed>` with a checkbox look and the tick number (order matters); `Added by {name}, {d MMM, HH:mm}` under each; action bar fixed `bottom-16 lg:bottom-0`; item buttons disabled above 8 ticked ("Up to 8 photos per item."); router.refresh() at most every 2 s while uploads land; `beforeunload` prompt while any file is waiting or uploading, plus the line "Keep this page open until the uploads finish. Leaving stops the ones that haven't started." Coral **Save and next** saves a draft; product **Save and next** creates the (draft) product; both then go to `/admin/inbox`.

- [ ] **Step 1:** Build page + components; `npm run typecheck && npm run lint`.
- [ ] **Step 2:** `npm test` (guards pass: page calls `requirePermission`, actions call `requireActor`).
- [ ] **Step 3: Commit** `Photo inbox: page, menu, forms open with the ticked photos`.

### Task 6: Journeys, docs, verification

**Files:**
- Modify: `tests/e2e/products-journeys.cjs` (iPad: upload 3 photos, tick two, New coral, photos pre-placed in order, species + price, Save and next, back on inbox with one fewer pair; phone: tick one, Delete, confirm, count drops; no sideways scroll)
- Modify: `docs/guide/daily.md` (section "Photo inbox", Help subset), `docs/adding-items/products.md`, `docs/adding-items/corals.md`, `CLAUDE.md`, `docs/HANDOVER.md`, `docs/design-issues-for-review.md`

- [ ] **Step 1:** Write the journey checks; run full verification (typecheck, lint, format:check, test, test:integration, build, check:security; products, livestock, admin journeys against `npm start` with the test DB).
- [ ] **Step 2:** Docs; update journey counts in CLAUDE.md.
- [ ] **Step 3: Commit**; then the final whole-branch review.
