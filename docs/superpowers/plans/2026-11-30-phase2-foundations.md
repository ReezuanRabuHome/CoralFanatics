# Phase 2 Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Coral Fanatics a real database with the approved data model and its integrity rules, invite-only staff logins with two-factor and server-enforced roles, an admin restyled to Deep sea, and CI. The approved storefront stays exactly as it is.

**Architecture:**
- **Data:** Prisma 7 (driver adapter `@prisma/adapter-pg`) over PostgreSQL. Integrity rules Prisma can't express go in a raw-SQL migration.
- **Auth:** Better Auth 1.7 handles sessions, passwords and TOTP. Our own `src/modules/` code handles roles, invites, reset links, the login limiter and the audit log. Pure permission logic lives in `src/modules/auth/permissions.ts`.
- **Service layer:** every admin mutation goes through a service function that takes an explicit `actor`. Thin `"use server"` wrappers resolve the actor from the session.
- **Pages:** every admin page calls `requirePermission`.

**Tech Stack:** Next.js 16.4.6, React 19, TypeScript 5.9 strict, Tailwind v4, shadcn/ui (Radix), Prisma 7.10.1, PostgreSQL 16+ (17 in Docker/CI), Better Auth 1.7.29, zod 4.6.7, Vitest 5.1.2, Playwright (pre-installed), ESLint 10.16.0 + eslint-config-next 16.4.6, Prettier 3.10.1, tsx 4.23.15, qrcode 1.5.4.

**Spec:** `docs/superpowers/specs/2026-11-30-phase2-foundations-design.md`. Data model: `docs/planning/08-database-architecture.md`. Roles: `docs/planning/06-admin-dashboard.md` §10. Auth and security: `docs/planning/09-technical-architecture.md` §3 and §10.

## Global Constraints

- **No pushes to `claude/coral-fanatics-planning-6vlqq6`.** All work goes on `claude/magical-mayer-s0l9n4`.
- **Storefront unchanged:** `BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs` stays 41/41 against `npm start` after every task that touches shared code.
- **Versions** are pinned exactly in `package.json`, with no `^` or `~`. Node is 22.18 or newer.
- **Money** is integer cents (SGD).
- **Secrets:** none in git, the seed, logs or client code. `.env` is gitignored. `.env.example` has placeholders only.
- **Every admin page** under `src/app/admin/(app)/` calls `requirePermission(...)`. Every exported server action calls `requireActor()`.
- **Audit log:** every role change, disable or enable, invite, invite revocation, reset link, two-factor clear and login block writes an `AuditLog` row.
- **Copy:** plain and in sentence case, no uppercase headings. Admin text uses Hanken Grotesk, page titles use Newsreader, buttons are gold and square-cornered, fields show the `field` border. Contrast passes `node scripts/check-contrast.mjs`.
- **Commits** end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_011tXvXLqJBqgGX9jCPADsfS
  ```
- **No new paid services.**

## Review Focus

1. **Self-promotion through Better Auth's own endpoint.** A signed-in Staff user POSTs `/api/auth/update-user` with `{ role: "OWNER" }`. Their role must stay unchanged. Pinned in Task 8.
2. **Disabled user with a live session.** Once an Owner disables a user, that user's very next admin request is refused and their sessions are deleted. Pinned in Task 10.
3. **Token misuse.** Reusing a used invite or reset link, using an expired or revoked one, and accepting an invite for an email that already has an account are all refused with a plain message. Pinned in Task 9.
4. **Email case and spaces.** `" Owner@Shop.COM "` and `owner@shop.com` are the same person for invites, sign-in and the login limiter. Pinned in Tasks 8 and 9.
5. **Absolute session age.** A session kept active for more than 7 days is refused even though its 12-hour idle window is fresh. Pinned in Task 8.

---

## File map

| Path | Responsibility |
|---|---|
| `src/env.ts` | zod-validated server environment (`env`, `parseEnv`) |
| `prisma/schema.prisma`, `prisma.config.ts` | Schema v1; Prisma 7 config (datasource URL, migrations path, seed command) |
| `prisma/migrations/*_init`, `*_integrity` | Generated tables; raw SQL for checks, partial uniques, indexes, `pg_trgm`, sequence rows |
| `prisma/seed.ts` | Idempotent TEST data seed from `src/data/sample.ts` |
| `src/lib/db.ts` | `prisma` singleton (adapter-pg) |
| `src/modules/auth/permissions.ts` | Role/Permission types, matrix, `can`, `canManageUser` (pure) |
| `src/modules/auth/auth.ts` | Better Auth server config |
| `src/modules/auth/auth-client.ts` | Better Auth React client (`twoFactorClient`) |
| `src/modules/auth/rate-limit.ts` | Postgres-backed login limiter |
| `src/modules/auth/session.ts` | `getActor`, `requireActor`, `requirePermission` |
| `src/modules/audit/audit.ts` | `writeAudit` |
| `src/modules/users/tokens.ts` | Invite and reset-link tokens |
| `src/modules/users/service.ts` | User management rules (actor-explicit) |
| `src/modules/users/actions.ts` | `"use server"` wrappers |
| `src/app/api/auth/[...all]/route.ts` | Better Auth handler |
| `src/app/admin/(auth)/…` | Sign-in, two-factor, invite and reset pages (no session needed) |
| `src/app/admin/(app)/…` | Session-guarded admin: shell, prototype screens, Users & roles |
| `src/components/ui/*` | shadcn/ui components themed to Deep sea |
| `scripts/admin-create-owner.ts`, `scripts/admin-reset-two-factor.ts` | One-off CLIs |
| `tests/unit/*.test.ts` | Vitest unit tests (pure) |
| `tests/integration/*.test.ts` | Vitest against real PostgreSQL |
| `tests/e2e/admin-journeys.cjs`, `tests/e2e/lib/totp.cjs`, `scripts/e2e-setup.ts` | Admin Playwright journeys and their fixtures |
| `.github/workflows/ci.yml` | CI |
| `docs/adr/000N-*.md` | Decision records |

---

### Task 1: Freeze the approved design

**Files:**
- Modify: `docs/HANDOVER.md`, `docs/planning/placeholders.md`, `CLAUDE.md` ("Current stage")

**Interfaces:** Produces the tag `phase1-approved`.

- [ ] **Step 1: Confirm the remote preview commit.** Run `git fetch origin claude/coral-fanatics-planning-6vlqq6 && git rev-parse FETCH_HEAD`. Expected: starts with `6220c0c`. If it doesn't, stop and ask the developer.
- [ ] **Step 2: Tag and push.** Run `git tag -a phase1-approved 6220c0c -m "Phase 1 design approved by the owner, 30 Nov 2026" && git push origin phase1-approved`.
- [ ] **Step 3: Update the docs.**
  - `docs/HANDOVER.md`:
    - Record the owner's sign-off (30 Nov 2026) and the tag.
    - Say the Cloudflare branch is frozen until Phase 7 and that Phase 2 runs on the work branch.
    - Say the owner may want to turn off non-production branch builds in Cloudflare.
  - `docs/planning/placeholders.md`: add a question asking where real specimen and order numbering should start in production, and whether the shop already has rack labels.
  - `CLAUDE.md` "Current stage": Phase 2 in progress.
- [ ] **Step 4: Commit.** `git commit -am "Record Phase 1 sign-off and freeze the preview at phase1-approved"`, then push.

---

### Task 2: Tooling: ESLint, Prettier, Vitest

**Files:**
- Create: `eslint.config.mjs`, `.prettierrc.json`, `.prettierignore`, `vitest.config.ts`
- Modify: `package.json`, `tests/unit/{decode,depth,hold}.test.ts` (from `node:test` to `vitest`)

**Interfaces:**
- Produces npm scripts: `lint` (`eslint .`), `format` (`prettier --write .`), `format:check`, `test` (`vitest run --config vitest.config.ts`). `test:unit` is removed.

- [ ] **Step 1: Install the pinned dev dependencies.** `eslint@10.16.0 eslint-config-next@16.4.6 eslint-config-prettier@10.1.9 prettier@3.10.1 vitest@5.1.2`, installed with `--save-exact`.
- [ ] **Step 2: Add the configs.**
  - `eslint.config.mjs`: flat config with `eslint-config-next` core-web-vitals and typescript, then `eslint-config-prettier`. Ignore `.next`, `out`, `src/generated`, `public`.
  - `.prettierrc.json`: `{ "printWidth": 160 }`, which matches the current long-line style. Prettier and Next's lint don't conflict.
  - `vitest.config.ts`: `include: ["tests/unit/**/*.test.ts"]` and the `@/` alias to `src/`.
- [ ] **Step 3: Port the unit tests to Vitest.** Change `import { test } from "node:test"` and `assert` to `import { test, expect } from "vitest"`. Keep the same 13 test names and assertions.
- [ ] **Step 4: Run the unit tests.** `npm test`. Expected: 13 passed.
- [ ] **Step 5: Run the linter.** `npm run lint`. Fix any errors in the source. Expected: 0 errors. Warnings are allowed only for `@next/next/no-img-element`, if present.
- [ ] **Step 6: Commit the tooling.** "Add ESLint, Prettier and Vitest".
- [ ] **Step 7: Reformat the repo on its own.** Run `npm run format`, then `npm run typecheck && npm test && npm run lint`. Commit with only the reformat: "Format the repository with Prettier (no code changes)".
- [ ] **Step 8: Check the storefront.** `npm run build && npm start &`, then the consumer journeys. Expected: 41/41. Push.

---

### Task 3: Retire the static export

**Files:**
- Delete: `scripts/serve-static.mjs`, `scripts/write-headers.mjs`, `scripts/build-image-variants.mjs`, `src/lib/image-loader.ts`
- Modify:
  - `next.config.ts`: remove `staticExport` and its branch. Keep `poweredByHeader:false` and the production `headers()`.
  - `package.json`: remove `build:preview`. Move `sharp` to `dependencies`, because Next's server image optimiser uses it.
  - `.gitignore`: remove the `public/_img/` and `public/_headers` lines.
  - `scripts/check-security.mjs`, `CLAUDE.md` commands, `docs/planning/preview-deploy.md` (note that it's frozen).

**Interfaces:** `npm run check:security` now runs after `npm run build`.

- [ ] **Step 1: Make the check fail first.** Change `check-security.mjs` to scan `.next/static` instead of `out/`:
  - no `.map` files;
  - the same secret patterns, across `.js`, `.css` and `.json`;
  - no tracked `.env` files.
  - Delete the `_headers` section. The headers are covered by the journey check "Security headers are sent on pages".
  - Run `rm -rf .next && npm run check:security`. Expected: FAIL with ".next/static not found: run npm run build first".
- [ ] **Step 2: Remove the export code and files listed above.**
- [ ] **Step 3: Rebuild and re-run the check.** `npm run build && npm run check:security`. Expected: all checks pass.
- [ ] **Step 4: Check the storefront.** `npm start &`, then the consumer journeys. Expected: 41/41. Photos load through `/_next/image`.
- [ ] **Step 5: Update the docs.** In `CLAUDE.md`, remove the `build:preview`, `serve-static` and "both builds" lines, and say journeys run against `npm start`. In `preview-deploy.md`, add a top note that the preview is frozen at `phase1-approved`.
- [ ] **Step 6: Commit and push.** "Retire the static export on the work branch".

---

### Task 4: Environment validation and local database

**Files:**
- Create: `src/env.ts`, `.env.example`, `docker-compose.yml`, `tests/unit/env.test.ts`
- Local only: `.env` (gitignored)

**Interfaces:**
- Produces `parseEnv(raw: Record<string, string | undefined>): Env`. It throws an `Error` that names every invalid variable.
- Produces `env: Env`, parsed lazily on first access via a getter, so `next build` of storefront-only code never needs a database.
- `Env = { DATABASE_URL: string; BETTER_AUTH_SECRET: string; BETTER_AUTH_URL: string; NODE_ENV: "development" | "test" | "production" }`.

- [ ] **Step 1: Write the failing tests** in `tests/unit/env.test.ts`:
  - `parseEnv` with a valid set returns the values.
  - A missing `DATABASE_URL` throws a message containing `DATABASE_URL`.
  - A `BETTER_AUTH_SECRET` shorter than 32 characters throws a message containing `BETTER_AUTH_SECRET`.
  - A non-URL `BETTER_AUTH_URL` throws.
  - Two bad variables give one error naming both.
- [ ] **Step 2: Run the tests.** `npm test`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/env.ts`** with zod 4 (`npm i -E zod@4.6.7`):
  - `DATABASE_URL` must start with `postgres`.
  - `NODE_ENV` defaults to `development`.
- [ ] **Step 4: Re-run the tests.** `npm test`. Expected: PASS.
- [ ] **Step 5: Add the local database setup.**
  - `docker-compose.yml`: service `db`, `postgres:17`, user/password/db `coralfanatics`, port `5432:5432`, named volume, healthcheck `pg_isready`.
  - `.env.example`:
    - `DATABASE_URL=postgresql://coralfanatics:coralfanatics@localhost:5432/coralfanatics`
    - `DATABASE_URL_TEST=…/coralfanatics_test`
    - `BETTER_AUTH_SECRET=change-me-to-32-plus-random-characters`
    - `BETTER_AUTH_URL=http://localhost:3000`
  - **Session setup, not committed:** this container has PostgreSQL 16 binaries (`/usr/lib/postgresql/16/bin`).
    - Init a cluster in the scratchpad and start it on 5432.
    - Create the role and both databases matching `.env.example`.
    - Copy `.env.example` to `.env` with a random 48-character secret.
- [ ] **Step 6: Commit and push.** "Add env validation and local PostgreSQL setup".

---

### Task 5: Schema v1 and integrity migration

**Files:**
- Create: `prisma.config.ts`, `prisma/schema.prisma`, `prisma/migrations/<ts>_init/`, `prisma/migrations/<ts>_integrity/migration.sql`, `src/lib/db.ts`, `vitest.integration.config.ts`, `tests/integration/setup.ts`, `tests/integration/constraints.test.ts`
- Modify: `package.json`, `.gitignore` (`src/generated/`)

**Interfaces:**
- Produces `prisma: PrismaClient` from `@/lib/db`, generated to `src/generated/prisma`. The generator is `prisma-client`.
- Produces scripts:
  - `db:migrate` (`prisma migrate dev`)
  - `db:deploy` (`prisma migrate deploy`)
  - `db:reset` (`prisma migrate reset --force`)
  - `db:seed` (`prisma db seed`)
  - `db:generate`
  - `test:integration` (`vitest run --config vitest.integration.config.ts`)
- Integration setup: `globalSetup` sets `DATABASE_URL = DATABASE_URL_TEST` and runs `prisma migrate reset --force` once. Each file truncates the tables it touches in `beforeEach`.
- Enum and model names follow Deliverable 8 §3 and §7 exactly:
  - Enums: `Role`, `UserStatus`, `InventoryModel`, `ProductStatus`, `SpecimenStatus`, `UnavailableReason`, `SaleChannel`, `MovementType`, `ReservationStatus`, `OrderStatus`, `PaymentStatus`, `FulfilmentStatus`, `FulfilmentMethod`, `PaymentRecordStatus`, `HistoryField`, `ActorType`, `EmailStatus`.
  - Sequences: `SpecimenSequence(prefix String @id, nextValue Int)` and `OrderSequence(id Int @id @default(1), nextValue Int)`.
- `User` follows Better Auth core fields: `id`, `name`, `email @unique`, `emailVerified`, `image?`, `createdAt`, `updatedAt`, `twoFactorEnabled @default(false)`. It adds:
  - `role Role @default(STAFF)`
  - `status UserStatus @default(ACTIVE)`
  - `twoFactorRequired Boolean @default(false)`
  - `grantedPermissions String[] @default([])`
  - `lastLoginAt DateTime?`
- `Session`, `Account`, `Verification` and `TwoFactor` follow Better Auth 1.7's Prisma schema. Generate it with `npx @better-auth/cli@1.7.29 generate` in Task 8 if field names differ, and add a migration then.
- Also add these tables (used by Tasks 8 and 9):
  - `LoginFailure(id, key String, createdAt)` with `@@index([key, createdAt])`.
  - `UserToken(id, kind UserTokenKind (INVITE|PASSWORD_RESET), tokenHash String @unique, email String, role Role?, userId String?, createdById String, expiresAt, usedAt?, revokedAt?, createdAt)`.

- [ ] **Step 1: Install the database packages.** `npm i -E @prisma/client@7.10.1 @prisma/adapter-pg@7.10.1 pg@8.23.1` and `npm i -DE prisma@7.10.1 @types/pg@8.23.1 tsx@4.23.15`.
- [ ] **Step 2: Write the schema and generate the init migration.** Write `schema.prisma` covering every entity in Deliverable 8 §3. Run `npm run db:migrate -- --name init`. Expected: the migration is created and applied.
- [ ] **Step 3: Write the failing integrity tests** in `tests/integration/constraints.test.ts`. Each one does a raw insert or update and expects a rejection (`rejects.toThrow()`), or a success where stated:
  - `inventory onHand cannot go negative`: update `onHand = -1`.
  - `inventory cannot reserve more than on hand`: `onHand 2, reserved 3`.
  - `cart item needs exactly one target`: both null, then both set.
  - `order item needs exactly one target`.
  - `product image needs exactly one owner`.
  - `order item price cannot be negative` (`unitPriceCents -1`) and `quantity must be positive` (`0`).
  - `a specimen cannot be sold twice`: two specimens with the same `soldOrderItemId`.
  - `RESERVED requires a reserving order`, and `a reserving order requires RESERVED`.
  - `specimen codes are unique`.
  - `order numbers are unique`.
  - `sequences start at 10001 and 1`: read `OrderSequence.nextValue === 10001`, and `SpecimenSequence` rows SPS, LPS and MUS with `nextValue === 1`.
- [ ] **Step 4: Run the tests.** `npm run test:integration`. Expected: the checks FAIL (inserts succeed), except the uniques.
- [ ] **Step 5: Write the integrity migration.** Run `npx prisma migrate dev --create-only --name integrity`, then write the SQL:
  - the Deliverable 8 §4 statements, verbatim;
  - `CREATE EXTENSION IF NOT EXISTS pg_trgm`;
  - the §6 indexes, including the GIN trigram indexes on `Product.name`, `Product.scientificName` and `Specimen.code`, and `Specimen(reservedUntil) WHERE status='RESERVED'`. `searchVector` is `Unsupported("tsvector")?` with a GIN index;
  - `INSERT` of the `OrderSequence` row (10001) and the SPS, LPS and MUS rows (1).

  Apply it with `npm run db:migrate`.
- [ ] **Step 6: Re-run the tests.** `npm run test:integration`. Expected: all pass.
- [ ] **Step 7: Check the build.** `npm run typecheck && npm run lint && npm run build`. Expected: clean.
- [ ] **Step 8: Commit and push.** "Add Prisma schema v1 with database integrity rules".

---

### Task 6: TEST data seed

**Files:**
- Create: `prisma/seed.ts`, `tests/integration/seed.test.ts`
- Modify: `prisma.config.ts` (`migrations.seed: "tsx prisma/seed.ts"`)

**Interfaces:**
- Produces `seed(prisma: PrismaClient, opts?: { forceTestData?: boolean }): Promise<void>`. It's exported, so tests call it directly. The CLI entry runs it when executed.
- It refuses when `NODE_ENV === "production"` unless `forceTestData` or `--force-test-data` is given. The error is `"Refusing to load TEST data in production"`.
- **Categories:**
  - Corals → SPS, LPS, Mushrooms
  - Marine life → Fish, Invertebrates
  - Equipment → each `subCategory` used by equipment products
  - Additives
- **Specimen products:** one `SPECIMEN` product per `speciesSlug`, holding the species name, `scientificName` and `careProfile`, with status PUBLISHED. Each sample specimen becomes a `Specimen` with its code, price, status and notes (`specimenNotes`), `sizeNote` = `"{sizeCm} cm"` and `tankLocation`. `SOLD` sample specimens get `soldChannel IN_STORE` and a `soldAt`.
- **Quantity products:** each becomes a `QUANTITY` product. Each variant becomes a `ProductVariant` with `sku` = `${slug}-${variant.id}` and an `InventoryItem` with `onHand = stock` and `lowStockThreshold`.
- **Customers:** "Sample Customer A"–"E", with emails `sample-a@example.test`…`sample-e@example.test` and `notes: "[TEST] Seeded sample customer"`.
- **Orders:**
  - CF-10038 to CF-10042, with method, payment and fulfilment from `sampleOrders`.
  - Payment maps to status: PAID → CONFIRMED, PENDING → PENDING_PAYMENT, EXPIRED → EXPIRED.
  - Line items use quantity products, chosen deterministically, with the count equal to `items`. Totals are computed from the lines.
  - CF-10043 holds CF-SPS-0139 and CF-10044 holds CF-LPS-0084. Both are PENDING_PAYMENT, each with one specimen line and `reservedUntil` set to 2099-12-31.
- **Settings:** `seed.testData = true` and `staffPermissions = { viewRevenue: false, publish: true, changePrices: false }`.
- **Sequences after seeding:** `OrderSequence.nextValue = 10045`, SPS 147, LPS 91, MUS 53.
- **Idempotent:** upserts on natural keys (slug, code, sku, number, email).

- [ ] **Step 1: Write the failing tests** in `tests/integration/seed.test.ts`:
  - `seeds every sample specimen`: count equals `specimens.length` from `@/data/sample`, and the codes match.
  - `reserved specimens are held by their test orders`: CF-SPS-0139 is reserved by order `CF-10043`, and CF-LPS-0084 by `CF-10044`.
  - `prices match sample data`: every specimen's `priceCents` equals the sample's.
  - `running twice creates no duplicates`: product, specimen, order and customer counts are equal after a second run.
  - `moves sequences past seeded numbers`: 10045, 147, 91, 53.
  - `marks the data as test data`: `Setting seed.testData` is `true`, and every customer note starts with `[TEST]`.
  - `refuses in production without the flag`: stub `NODE_ENV=production` and expect a rejection with the message above.
- [ ] **Step 2: Run the tests.** `npm run test:integration -- seed`. Expected: FAIL.
- [ ] **Step 3: Implement `prisma/seed.ts`.**
- [ ] **Step 4: Re-run the tests.** `npm run test:integration`. Expected: all pass.
- [ ] **Step 5: Seed the dev database.** `npm run db:seed` twice. Expected: no errors.
- [ ] **Step 6: Commit and push.** "Seed clearly labelled TEST data from the sample catalogue".

---

### Task 7: Permission matrix and ownership rules (pure)

**Files:**
- Create: `src/modules/auth/permissions.ts`, `tests/unit/permissions.test.ts`

**Interfaces (produced, used by Tasks 8–13):**

```ts
export type Role = "DEVELOPER" | "OWNER" | "STAFF";
export type Permission =
  | "dashboard.view" | "dashboard.revenue" | "catalog.edit" | "catalog.publish" | "catalog.price"
  | "catalog.archive" | "inventory.adjust" | "livestock.status" | "orders.view" | "orders.fulfil"
  | "orders.refund" | "customers.view" | "customers.viewFull" | "customers.export" | "reports.view"
  | "settings.manage" | "users.manage" | "audit.view" | "system.view" | "system.manage";
export type StaffToggles = { viewRevenue: boolean; publish: boolean; changePrices: boolean };
export const DEFAULT_STAFF_TOGGLES: StaffToggles; // { viewRevenue:false, publish:true, changePrices:false }
export type Subject = { id: string; role: Role; status: "ACTIVE" | "DISABLED"; grantedPermissions: string[] };
export function can(user: Subject, p: Permission, staff?: StaffToggles): boolean;
export type UserAction = "invite" | "changeRole" | "disable" | "enable" | "resetLink" | "clearTwoFactor" | "requireTwoFactor" | "revokeInvite";
export function canManageUser(
  actor: Subject,
  action: UserAction,
  target: { id?: string; role: Role },   // for invite: the invited role
  ctx: { newRole?: Role; activeOwnerCount: number },
): { ok: true } | { ok: false; reason: string };
```

- **Matrix:** follow Deliverable 6 §10.
  - "view" counts as `system.view`.
  - `customers.view` = name and phone only; Staff get it. `customers.viewFull` = Owner and Developer.
  - A Developer gets `users.manage` only when `"users.manage"` is in `grantedPermissions`.
  - A disabled user gets nothing.
- **`canManageUser` rules, checked in this order:**
  1. The actor needs `users.manage`.
  2. Nobody changes their own role, disables themselves or clears their own two-factor.
  3. If the target role or `newRole` is OWNER or DEVELOPER, the actor must be OWNER.
  4. Demoting or disabling an OWNER requires `activeOwnerCount >= 2`.

  `reason` is plain English, for example "Only an Owner can manage Owner or Developer accounts."

- [ ] **Step 1: Write the failing tests** in `tests/unit/permissions.test.ts`:
  - A table-driven test over every role × every permission, from a literal expected table copied from §10 with the toggle defaults applied: Staff `catalog.publish` true, `dashboard.revenue` false, `catalog.price` false.
  - A test that the toggles flip the Staff cells.
  - A test that a disabled Owner has no permissions.
  - A test that a Developer gets `users.manage` only when granted.
  - `canManageUser` cases:
    - a Developer with the grant can invite STAFF;
    - a Developer with the grant can't invite DEVELOPER or OWNER;
    - a Developer can't demote, disable, reset or clear two-factor for an OWNER;
    - the Owner can disable the DEVELOPER;
    - the Owner can't disable the last Owner (`activeOwnerCount 1`), but can with 2;
    - nobody can change their own role;
    - STAFF can't manage anyone.
- [ ] **Step 2: Run the tests.** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement `permissions.ts`.**
- [ ] **Step 4: Re-run the tests.** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit and push.** "Add the role permission matrix and ownership rules".

---

### Task 8: Better Auth, login limiter and session guards

**Files:**
- Create: `src/modules/auth/auth.ts`, `src/modules/auth/auth-client.ts`, `src/modules/auth/rate-limit.ts`, `src/modules/auth/session.ts`, `src/modules/audit/audit.ts`, `src/app/api/auth/[...all]/route.ts`, `tests/integration/auth.test.ts`, `tests/integration/rate-limit.test.ts`, `tests/integration/helpers.ts`
- Modify: `prisma/schema.prisma` and a new migration, if the Better Auth CLI output differs from Task 5.

**Interfaces:**
- **`auth`** (Better Auth instance). Check the current API with Context7 (`better-auth`) before writing.
  - `prismaAdapter(prisma, { provider: "postgresql" })`.
  - `emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 }`.
  - `session: { expiresIn: 60*60*12, updateAge: 60*60 }`, so 12 hours idle, refreshed hourly.
  - `user.additionalFields`: `role`, `status`, `twoFactorRequired`, `grantedPermissions`, `lastLoginAt`, **all with `input: false`**.
  - `plugins: [twoFactor({ issuer: "Coral Fanatics", backupCodeOptions: { amount: 10 } }), nextCookies()]`.
  - Built-in `rateLimit: { enabled: true, storage: "database" }`, as an extra layer.
  - `hooks.before`: on `/sign-in/email`, `/two-factor/verify-totp` and `/two-factor/verify-backup-code`:
    - normalise the email;
    - call `checkLogin`;
    - refuse with 429 "Too many attempts. Try again in 15 minutes." when blocked;
    - refuse a DISABLED user with 403 "This account is disabled.".
  - `hooks.after`: on those paths, call `recordFailure` on a non-2xx response, and on success set `lastLoginAt` and call `clearFailures(key)`.
- **`rate-limit.ts`:**
  - `loginKeys(ip: string, email?: string): { pair?: string; ip: string }`.
  - `checkLogin(ip, email?): Promise<{ blocked: false } | { blocked: true; scope: "pair" | "ip" }>`.
  - `recordFailure(ip, email?): Promise<void>`. It inserts `LoginFailure` rows for both keys, and writes `AuditLog` action `auth.login_blocked` the moment a key reaches its limit.
  - `clearFailures(ip, email?)`.
  - Limits: pair 5 per 15 minutes, IP 20 per 15 minutes, counted over a rolling window.
  - Email is `trim().toLowerCase()`. A two-factor attempt without an email uses the pending user's email from the two-factor cookie if available; otherwise it counts against the IP only.
- **`audit.ts`:** `writeAudit(entry: { actorUserId?: string; actorType: "USER" | "SYSTEM"; action: string; entityType: string; entityId: string; before?: unknown; after?: unknown; ip?: string; userAgent?: string }): Promise<void>`.
- **`session.ts`:**
  - `type Actor = Subject & { email: string; name: string; twoFactorEnabled: boolean; twoFactorRequired: boolean; sessionId: string }`.
  - `getActor(h?: Headers): Promise<Actor | null>` reads `auth.api.getSession({ headers: h ?? await headers() })`. Tests pass `h`. It returns null, and deletes the session, when:
    - the user is DISABLED;
    - the session's `createdAt` is more than 7 days ago.
  - `requireActor(): Promise<Actor>`:
    - no actor → `redirect("/admin/sign-in")`;
    - the actor needs two-factor (role OWNER or DEVELOPER, or `twoFactorRequired`) and hasn't enabled it → `redirect("/admin/two-factor/setup")`.
  - `requirePermission(p: Permission): Promise<Actor>`: `requireActor`, then `can` with the `staffPermissions` setting. If it fails, `notFound()`, so refused admin URLs look the same as missing ones.
  - `isActorAllowed(actor, p)` for the menu.

- [ ] **Step 1: Write the failing tests.** These go through `auth.handler(new Request("http://localhost:3000/api/auth/…", …))`. Helpers in `tests/integration/helpers.ts` create users with a credential account via `auth.$context` password hashing.
  - `sign-up is disabled`: POST `/sign-up/email` is not 200, and no user is created.
  - `user cannot change own role via update-user`: sign in as STAFF, POST `/update-user` with `{ role: "OWNER", status: "ACTIVE", grantedPermissions: ["users.manage"] }`. The database row is unchanged.
  - `disabled user cannot sign in`: 403.
  - `email is case-insensitive at sign-in`: `" Staff@Example.TEST "` works.
  - `absolute session age`: set the session's `createdAt` to 8 days ago and `expiresAt` to the future. `getActor` returns null and the session row is deleted. `getActor` is called with the session cookie as `h`.
  - `rate-limit.test.ts`:
    - five wrong passwords for a@x.test from 1.1.1.1, then the sixth attempt with the correct password is 429;
    - the same email from 2.2.2.2 signs in fine;
    - twenty failures across different emails from one IP block that IP;
    - a failed two-factor code counts;
    - the block writes exactly one `auth.login_blocked` audit row;
    - rows older than 15 minutes no longer count.
- [ ] **Step 2: Run the tests.** `npm run test:integration`. Expected: FAIL.
- [ ] **Step 3: Implement the modules, the route handler and `auth-client.ts`** (`createAuthClient({ plugins: [twoFactorClient()] })`). Install with `npm i -E better-auth@1.7.29`. Run `npx @better-auth/cli@1.7.29 generate --output /tmp/…` and reconcile its fields with `schema.prisma`; add a migration if they differ.
- [ ] **Step 4: Re-run the tests.** `npm run test:integration`. Expected: all pass.
- [ ] **Step 5: Check the build and storefront.** `npm run typecheck && npm run lint && npm run build`, then the consumer journeys. Expected: 41/41.
- [ ] **Step 6: Commit and push.** "Add Better Auth with invite-only sign-in, two-factor, login limits and session guards".

---

### Task 9: Invites, reset links and server CLIs

**Files:**
- Create: `src/modules/users/tokens.ts`, `scripts/admin-create-owner.ts`, `scripts/admin-reset-two-factor.ts`, `tests/integration/tokens.test.ts`
- Modify: `package.json` scripts `admin:create-owner` (`tsx scripts/admin-create-owner.ts`) and `admin:reset-two-factor`.

**Interfaces:**
- **Tokens:** 32 random bytes, base64url. Only `sha256(token)` is stored.
  - Links are `${BETTER_AUTH_URL}/admin/invite/${token}` and `/admin/reset/${token}`.
  - Expiry: invite 72 hours, reset 2 hours.
- `createInvite(input: { email: string; role: Role; createdById: string }): Promise<{ url: string; expiresAt: Date }>`. It's used by the service (Task 10) and the CLI. Permission checks happen in the caller.
  - Refuses with "An account with this email already exists." if a user has that email.
  - Revokes any earlier open invite for the same email.
  - In development, it logs the URL with `console.info`.
- `acceptInvite(input: { token: string; name: string; password: string }): Promise<{ userId: string }>`.
  - Creates the `User` with the invite's role, and an `Account` with providerId `credential` and the password hashed with Better Auth's hasher.
  - Marks the token used. All in one transaction.
  - Errors: "This link has expired.", "This link has already been used.", "This link was revoked.", "This link isn't valid.".
- `revokeInvite(id: string): Promise<void>`.
- `createResetLink(input: { userId: string; createdById: string }): Promise<{ url: string; expiresAt: Date }>`.
- `consumeResetLink(input: { token: string; password: string }): Promise<void>`. It sets the new password, deletes all of that user's sessions, and leaves two-factor untouched.
- `peekToken(token, kind): Promise<{ email: string; role?: Role } | null>`, so a page can show who the link is for.
- **`admin:create-owner -- --email <e>`:**
  - refuses if an ACTIVE OWNER exists: "An active Owner already exists. Ask them to invite you.";
  - otherwise creates an OWNER invite, prints the URL, and writes audit `user.owner_bootstrap_invite` (actorType SYSTEM).
- **`admin:reset-two-factor -- --email <e>`:**
  - sets `twoFactorEnabled=false`, deletes the `TwoFactor` row and all sessions;
  - writes audit `user.two_factor_reset_cli` (SYSTEM);
  - prints "Two-factor login cleared for <email>. They must set it up again at next sign-in."

- [ ] **Step 1: Write the failing tests** in `tests/integration/tokens.test.ts`:
  - `invite link works once`: accept creates a user with the role; a second accept throws "already been used".
  - `expired invite is refused`: shift `expiresAt` into the past.
  - `revoked invite is refused`.
  - `new invite revokes the previous one for the same email`.
  - `invite for an existing account is refused`.
  - `email is normalised`: an invite for `" New@Shop.TEST "` is stored as `new@shop.test`.
  - `only the hash is stored`: the raw token isn't found anywhere in the `UserToken` row.
  - `reset link changes the password, ends sessions and keeps two-factor`.
  - `create-owner refuses when an active owner exists`: call the script's exported `main(argv)`.
  - `reset-two-factor clears two-factor and sessions and writes an audit row`.
- [ ] **Step 2: Run the tests.** `npm run test:integration -- tokens`. Expected: FAIL.
- [ ] **Step 3: Implement `tokens.ts` and the two scripts.** Each script exports `main(argv: string[]): Promise<number>` and calls it when run directly.
- [ ] **Step 4: Re-run the tests.** `npm run test:integration`. Expected: all pass.
- [ ] **Step 5: Commit and push.** "Add invite and reset links, and the owner bootstrap and two-factor reset commands".

---

### Task 10: User management service and server actions

**Files:**
- Create: `src/modules/users/service.ts`, `src/modules/users/actions.ts`, `tests/integration/users-service.test.ts`, `tests/unit/guards.test.ts`

**Interfaces:**
- Service functions take `(actor: Actor, input)`. Each one:
  - validates the input with zod;
  - checks `can(actor, "users.manage")` and `canManageUser(...)`, reading `activeOwnerCount` from the database inside the same transaction;
  - performs the change;
  - writes audit (`user.invited`, `user.invite_revoked`, `user.role_changed`, `user.disabled`, `user.enabled`, `user.reset_link_created`, `user.two_factor_cleared`, `user.two_factor_required_changed`, `user.grant_changed`);
  - returns `{ ok: true, ... } | { ok: false, error: string }`. It never throws for rule refusals.
- The functions:
  - `inviteUser(actor, { email, role })` returns `{ ok: true; url; expiresAt }`.
  - `revokeInvite(actor, { inviteId })`.
  - `changeRole(actor, { userId, role })`.
  - `setUserStatus(actor, { userId, status })`. DISABLED also deletes all the target's sessions.
  - `setTwoFactorRequired(actor, { userId, required })`.
  - `generateResetLink(actor, { userId })` returns `{ ok: true; url; expiresAt }`.
  - `clearTwoFactor(actor, { userId })`.
  - `setUsersGrant(actor, { userId, granted })`. Only an OWNER may call it, and only for a DEVELOPER target.
  - `listUsers(actor)` returns users plus open invites. It needs `users.manage`.
- `actions.ts` (`"use server"`): one wrapper per mutation, `export async function changeRoleAction(input: unknown) { const actor = await requireActor(); const r = await changeRole(actor, input); revalidatePath("/admin/users"); return r; }`. The others follow the same shape.

- [ ] **Step 1: Write the failing tests.**
  - `tests/integration/users-service.test.ts`, with actors built from seeded users:
    - Owner invites Staff, which writes audit `user.invited`.
    - Staff calling `inviteUser` gets `{ ok:false }`.
    - A Developer without the grant is refused. With the grant, they can invite Staff but not an Owner.
    - A Developer can't `changeRole` the Owner, `setUserStatus` the Owner to DISABLED, `generateResetLink` for the Owner, or `clearTwoFactor` the Owner.
    - Owner disables the Developer, which works and deletes the Developer's sessions. Afterwards `getActor` for the Developer's old session cookie returns null (Review Focus 2).
    - The last Owner can't be disabled or demoted. With two Owners, one can demote the other.
    - Nobody can change their own role.
    - `setUsersGrant` by a Developer is refused.
    - Every success writes exactly one audit row with before and after values.
  - `tests/unit/guards.test.ts`:
    - reads every `page.tsx` under `src/app/admin/(app)/` and asserts it contains `requirePermission(`;
    - reads `src/modules/users/actions.ts` and asserts every `export async function` body contains `await requireActor()`.
- [ ] **Step 2: Run the tests.** `npm run test:integration -- users-service && npm test`. Expected: FAIL. The guard test fails until Task 11 moves the pages; mark it `it.todo` for the page half and enable it in Task 11.
- [ ] **Step 3: Implement `service.ts` and `actions.ts`.**
- [ ] **Step 4: Re-run the tests.** Expected: PASS.
- [ ] **Step 5: Commit and push.** "Add user management rules enforced on the server, with audit logging".

---

### Task 11: Admin shell and sign-in pages in Deep sea (owner checkpoint)

**Files:**
- Create:
  - `components.json`
  - `src/components/ui/{button,input,label,card,table,dialog,dropdown-menu,select,alert}.tsx`
  - `src/app/admin/(auth)/layout.tsx`
  - `src/app/admin/(auth)/sign-in/page.tsx`
  - `src/app/admin/(auth)/two-factor/page.tsx` (verify a TOTP or backup code)
  - `src/app/admin/(auth)/two-factor/setup/page.tsx` (QR, manual secret, confirm code, show the 10 backup codes once)
  - `src/app/admin/(auth)/invite/[token]/page.tsx`
  - `src/app/admin/(auth)/reset/[token]/page.tsx`
  - `src/app/admin/(app)/layout.tsx`
  - `src/components/admin/AdminShell.tsx`
  - `tests/e2e/lib/totp.cjs`
  - `tests/e2e/admin-journeys.cjs`
  - `scripts/e2e-setup.ts`
- Move: `src/app/admin/{page.tsx,pills.tsx,livestock,orders,[section]}` into `src/app/admin/(app)/`. Delete `src/app/admin/shell.tsx` once the new shell replaces it.
- Modify: `src/app/admin/layout.tsx` (metadata only, wrapped in `.surface-actinic`), `src/app/globals.css` (shadcn CSS variables mapped to the Deep sea tokens)

**Interfaces:**
- **shadcn:**
  - Try `npx shadcn@4.23.1 init` and `add`. If the registry host is blocked by the network, write the components by hand from the shadcn source on Radix (`npm i -E radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge`).
  - Map `--primary` to `accent` (gold), `--primary-foreground` to `accent-fg`, `--background` to `surface`, `--card` to `surface-2`, `--border` to `line`, `--input` to `field` and `--ring` to `focus`.
  - `--radius: 0` for buttons, as on the storefront.
- **`AdminShell({ actor, allowed })`:** server-rendered nav from `isActorAllowed`.
  - **Nav:** Overview `dashboard.view`, Orders `orders.view`, Livestock `livestock.status`, Products `catalog.edit`, Inventory `inventory.adjust`, Customers `customers.view`, Reports `reports.view`, Users & roles `users.manage`, Settings `settings.manage`, System `system.view`, plus "View store".
  - **Footer:** the actor's name and role, and a "Sign out" button that calls `authClient.signOut()` and then `router.replace("/admin/sign-in")`.
  - Mobile bottom tabs keep today's pattern.
- **`(app)/layout.tsx`:** `const actor = await requireActor();` renders the shell. Pages still each call `requirePermission`.
- **Auth pages:** Better Auth client calls. After sign-in, `twoFactorRedirect` goes to `/admin/two-factor`; otherwise go to `/admin`. Errors show the server's plain message in an `alert` with `role="alert"`. The QR code is a server-generated SVG data URI via `qrcode` (`npm i -E qrcode@1.5.4 && npm i -DE @types/qrcode@1.5.6`).
- **`scripts/e2e-setup.ts`:** refuses unless `DATABASE_URL` contains `_test` or `E2E=1`. It resets and seeds the database, then creates these users with password `correct-horse-battery-1`:
  - `owner@e2e.test` (OWNER, two-factor enabled with a fixed base32 secret `JBSWY3DPEHPK3PXP`);
  - `dev@e2e.test` (DEVELOPER, two-factor enabled with the same secret);
  - `staff@e2e.test` (STAFF, no two-factor).
  - It prints nothing secret beyond these fixed test values.
- **`tests/e2e/lib/totp.cjs`:** `totp(secretBase32: string, at = Date.now()): string`, RFC 6238 with SHA-1, 6 digits, 30 s, using `node:crypto`.

- [ ] **Step 1: Write the failing journeys** in `tests/e2e/admin-journeys.cjs`, in the same harness style as `consumer-journeys.cjs`:
  - `signed-out visitor to /admin is sent to sign-in`;
  - `staff signs in and lands on the admin`;
  - `owner signs in with a two-factor code`;
  - `owner without two-factor is sent to setup`: create the user in setup with two-factor disabled; the setup page shows 10 backup codes after a valid code;
  - `sign-out ends the session`: after sign-out, `/admin` redirects to sign-in;
  - `admin pages send the security headers`;
  - `auth pages pass axe-free basics`: one `h1`, labelled fields, visible focus;
  - `security headers still pass on /admin/sign-in`.
- [ ] **Step 2: Run the journeys.** `DATABASE_URL=$DATABASE_URL_TEST npx tsx scripts/e2e-setup.ts && npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start &`, then `BASE_URL=http://localhost:3000 node tests/e2e/admin-journeys.cjs`. Expected: FAIL.
- [ ] **Step 3: Implement the shadcn setup, the shell, the layouts and the auth pages.** Move the prototype pages and add `await requirePermission(...)` to each:
  - Overview: `dashboard.view`
  - Livestock: `livestock.status`
  - Orders and order detail: `orders.view`
  - `[section]`: map each slug to its permission, and `notFound()` for unknown slugs
  - Enable the page half of `tests/unit/guards.test.ts`.
- [ ] **Step 4: Run all checks.** Admin journeys, consumer journeys (41/41), `npm test` and `node scripts/check-contrast.mjs` should all pass.
- [ ] **Step 5: Take screenshots.** Extend `tests/e2e/screenshots.cjs` with the admin sign-in, two-factor setup and Overview frame, on desktop and phone. Save them to `docs/design/admin-rev4/`.
- [ ] **Step 6: Commit and push.** "Admin shell and sign-in pages in Deep sea, behind real logins".
- [ ] **Step 7: OWNER CHECKPOINT.** Send the developer the screenshots to forward to the owner. **Stop here until the developer reports the owner's approval.** Make any requested changes, re-run Step 4, and commit.

---

### Task 12: Restyle the prototype admin screens

**Files:**
- Modify: `src/app/admin/(app)/page.tsx`, `pills.tsx`, `livestock/page.tsx`, `orders/page.tsx`, `orders/[number]/page.tsx`, `[section]/page.tsx`
- Create: `src/components/admin/PrototypeMarker.tsx`
- Delete: `tests/e2e/admin-unchanged.cjs`
- Modify: `CLAUDE.md` (admin design rule, commands), `scripts/check-contrast.mjs` (add any new admin token pairs)

**Interfaces:**
- `PrototypeMarker({ phase }: { phase: 3 | 6 })` renders "Prototype screen with sample data: built in Phase {phase}." as a visible note at the top of the page.
- Phase per screen: Overview 6, Orders 6, Order detail 6, Livestock 3, Products 3, Inventory 3, Customers 6, Reports 6, Settings 6, System 7.
- Overview passes `showRevenue = await isActorAllowed(actor, "dashboard.revenue")`. When it's false, the revenue figures are left out of the rendered HTML entirely.

- [ ] **Step 1: Write the failing journeys:**
  - `staff overview has no revenue figures`: the HTML doesn't contain "S$" inside the revenue tiles, checked by their `data-revenue` attribute, which is absent;
  - `owner overview shows revenue`;
  - `every prototype screen shows its phase marker`;
  - `staff are refused Reports at the URL` (404);
  - `staff don't see Reports or Users & roles in the menu`;
  - `admin screens use the Deep sea background`: `/admin`, `/admin/livestock` and `/admin/orders/CF-10042` have a body background of rgb(10,23,51).
- [ ] **Step 2: Run the admin journeys.** Expected: FAIL.
- [ ] **Step 3: Restyle each screen.** Replace the rev 2 literal classes (`pearl-*`, `ink-*`, `ocean-*`, `orange-500`) with the semantic tokens and shadcn components. Keep the content and the sample data.
- [ ] **Step 4: Run all checks.** Admin journeys, consumer journeys (41/41), contrast, `npm run lint` and `npm run typecheck`.
- [ ] **Step 5: Update the docs and screenshots.** In `CLAUDE.md`, the admin now uses the Deep sea tokens; remove the `admin-unchanged` command and the rev 2 sentence. Refresh `docs/design/admin-rev4/`.
- [ ] **Step 6: Commit and push.** "Restyle the prototype admin screens to Deep sea with phase markers".

---

### Task 13: Users & roles page

**Files:**
- Create: `src/app/admin/(app)/users/page.tsx`, `src/app/admin/(app)/users/UsersTable.tsx` (client), `src/app/admin/(app)/users/InviteDialog.tsx` (client)

**Interfaces:**
- The page calls `requirePermission("users.manage")` and `listUsers(actor)`.
- **Users table:** name, email, role, status, two-factor (on / required / off), last sign-in, and per-row actions. Actions the actor isn't allowed to take are left out, decided by `canManageUser` on the server and passed down.
- **Open invites:** a list with a "Revoke" action.
- **Developer rows (Owner only):** a "Can manage Staff accounts" switch that calls `setUsersGrant`.
- **Staff rows:** a "Require two-factor login" switch that calls `setTwoFactorRequired`, and "Clear two-factor" for an Owner actor.
- **Invite and reset links:** shown once in a dialog with a "Copy link" button and the expiry time. They aren't shown again.
- Every action calls the Task 10 wrappers and shows `error` in an alert.

- [ ] **Step 1: Write the failing journeys:**
  - `owner invites staff, the invitee accepts and signs in`: copy the link, open it in a new context, set the name and password, and land on the admin;
  - `invite for owner role leads to two-factor setup before the admin`;
  - `five wrong passwords lock that email from this browser, and the right password then says try again in 15 minutes`;
  - `owner changes a staff member's role and the audit log records it`: check `AuditLog` with `npx tsx scripts/e2e-setup.ts --print-audit`, which prints the latest 10 audit rows as JSON (test databases only) and is added in this task. The journey expects a `user.role_changed` row naming the staff user.
  - `developer cannot see role or disable controls on the owner row`;
  - `disabled staff member is signed out on their next click`.
- [ ] **Step 2: Run the admin journeys.** Expected: FAIL.
- [ ] **Step 3: Implement the page.**
- [ ] **Step 4: Run every check:** `npm run typecheck && npm run lint && npm test && npm run test:integration`, then build, then the admin journeys and consumer journeys (41/41), `npm run check:security` and contrast.
- [ ] **Step 5: Commit and push.** "Add the Users & roles page".

---

### Task 14: CI, decision records and handover

**Files:**
- Create: `.github/workflows/ci.yml`, `docs/adr/0001-prisma-7-driver-adapter.md`, `0002-better-auth-invite-only.md`, `0003-preview-freeze.md`, `0004-admin-look-and-permissions-in-code.md`
- Modify: `README.md`, `CLAUDE.md` (commands: `db:*`, `test`, `test:integration`, `admin:*`, admin journeys), `docs/HANDOVER.md`

**Interfaces:** `ci.yml` runs on `push` and `pull_request`. It's a single job on `ubuntu-latest`, Node from `.node-version`, with a service `postgres:17` (health-checked).

- **Env:** `DATABASE_URL` and `DATABASE_URL_TEST` pointing at the service, `BETTER_AUTH_SECRET` set to a fixed CI-only value of 48 characters, and `BETTER_AUTH_URL=http://localhost:3000`.
- **Steps:**
  1. `npm ci`
  2. `npm run db:generate`
  3. `npm run typecheck`
  4. `npm run lint`
  5. `npm run format:check`
  6. `npm test`
  7. `npm run test:integration`
  8. `npx playwright install --with-deps chromium`
  9. `E2E=1 npx tsx scripts/e2e-setup.ts`
  10. `npm run build`
  11. `npm run check:security`
  12. start the server and wait for `:3000`
  13. consumer journeys
  14. admin journeys
- **On failure:** upload `test-results/` and the server log.

- [ ] **Step 1: Write the workflow and lint it locally.** Write `ci.yml` and validate it with `npx --yes action-validator@latest .github/workflows/ci.yml`. If that's unavailable, run the workflow commands locally in order as a dry run. Expected: every command succeeds locally.
- [ ] **Step 2: Write the four ADRs** (Context, Decision, Consequences; under 40 lines each), and update the README, CLAUDE.md and HANDOVER. The handover covers:
  - what Phase 2 delivered;
  - how to start locally: `docker compose up -d`, `cp .env.example .env`, `npm run db:migrate`, `npm run db:seed`, `npm run admin:create-owner -- --email …`;
  - what's next (Phase 3).
- [ ] **Step 3: Commit and push.** "Add CI, decision records and Phase 2 handover".
- [ ] **Step 4: Watch the CI run.** Run `gh api repos/ReezuanRabuHome/CoralFanatics/commits/$(git rev-parse HEAD)/check-runs`. Expected: `conclusion: success`. Fix anything that fails and push again. Never skip a test to get green.

---

## Final verification (after Task 14)

Run, in order, and report every result:
1. `npm run typecheck`
2. `npm run lint`
3. `npm run format:check`
4. `npm test`
5. `npm run test:integration`
6. `npm run build`
7. `npm run check:security`
8. `node scripts/check-contrast.mjs`
9. Consumer journeys (41/41) and admin journeys against `npm start`
10. CI green on the pushed head
