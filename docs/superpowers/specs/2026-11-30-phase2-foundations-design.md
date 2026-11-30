# Phase 2: Foundations

**Status:** ready for developer approval, 30 Nov 2026 (reviewed by a builder check)
**Roadmap:** Deliverable 10, Phase 2 (`docs/planning/10-roadmap.md`). Data model: Deliverable 8. Architecture, auth and security: Deliverable 9. Admin and roles: Deliverable 6.

## Why

The owner signed off the Phase 1 design on 30 Nov 2026. Phase 2 builds the foundations that every later phase stands on:
- a real database with the approved data model and its safety rules;
- staff logins with the agreed roles, enforced on the server;
- the real admin layout;
- automatic checks on every push.

Phases 3 to 6 then add features on top of this without reworking it.

## Decisions already made with the developer

1. **How progress is shown (option 1).** The Cloudflare preview keeps showing the approved storefront design. The real admin is seen on the developer's machine, with screenshots for the owner. No new running costs until the Phase 7 staging server.
2. **Preview handling (approach A).**
   - The commit the owner approved is tagged `phase1-approved`.
   - The Cloudflare branch (`claude/coral-fanatics-planning-6vlqq6`) stays at that design, and Phase 2 work no longer goes to it.
   - The static export used for Cloudflare is retired on the work branch, because the app needs a server from now on.

## Goals

1. **Freeze the approved design.**
   - Tag `phase1-approved` at `6220c0c`, the commit on the remote Cloudflare branch and the build the owner reviewed. The local copy of that branch is stale, so use the remote one.
   - Record the owner's sign-off and the freeze in `docs/HANDOVER.md`.
   - Never push Phase 2 work to the Cloudflare branch.
   - Phase 2 continues on the work branch `claude/magical-mayer-s0l9n4`. *(My call:)* `main` is created in Phase 7, when the deploy flow needs it.
   - If Cloudflare also builds non-production branches, those builds will fail once `build:preview` is gone. The live preview is unaffected. The owner can turn off non-production branch builds in Cloudflare to stop the failure emails.
2. **Tooling.**
   - ESLint using Next's flat config, and Prettier. The repo-wide reformat goes in its own commit, with no other changes.
   - Strict TypeScript, as today.
   - Environment variables validated with zod in `src/env.ts`, failing fast with a clear message.
   - Vitest for unit and integration tests. The existing `node --test` unit tests move to Vitest.
   - npm scripts: `lint`, `format`, `test`, `test:integration`, `db:*`.
3. **Retire the static export on the work branch.**
   - Remove the `STATIC_EXPORT` branch in `next.config.ts`, the custom image loader used only by the export, `build:preview`, `scripts/write-headers.mjs` and `scripts/serve-static.mjs`.
   - Security headers stay, sent by `next.config.ts` (`security-headers.mjs`).
   - Retarget `scripts/check-security.mjs` at the server build's client files (`.next/static`): no source maps, no secrets. The header checks move entirely to the journey test.
   - Journeys run against `npm start` only.
4. **Local database.**
   - `docker-compose.yml` with PostgreSQL 17 for the developer's machine (local dev, as in Deliverable 9 §8).
   - `.env.example` listing every variable, with no secrets in git.
   - This cloud session has no Docker daemon, so tests here use a locally installed PostgreSQL. Both must work with the same `DATABASE_URL`.
5. **Database schema v1 (Prisma 7.10.x, pinned).**
   - Every entity in Deliverable 8 §3, with its enums and relations.
   - The Better Auth tables (`User` extended with `role` and `status`, `Session`, `Account`, `Verification`, `TwoFactor`).
   - Plus an `Invite` table (below).
   - A raw-SQL migration adds the Deliverable 8 §4 integrity rules and the §6 indexes.
   - Single-row sequences created by the migration: `OrderSequence` at 10001, and `SpecimenSequence` rows for the prefixes in use (SPS, LPS, MUS; FSH and INV are added if fish or inverts become unique specimens, `placeholders.md` Q7) starting at 0001.
   - *(My call:)* where real numbering starts in production (for example, if the shop already has rack labels) is added to `placeholders.md` as an open question. Production data isn't loaded until Phase 7.
6. **Seed data.**
   - A seed script loads clearly labelled TEST data mirroring today's `src/data/sample.ts`: the same products, specimens, codes and prices. Phase 4 can then switch the storefront from sample data to the database with nothing visibly changing.
   - *(My call:)* the five sample orders are seeded with their numbers (CF-10038 to CF-10042), using test customers "Sample Customer A–E" at `@example.test` addresses.
   - *(My call:)* the two RESERVED specimens (CF-SPS-0139 and CF-LPS-0084) each get their own seeded test order holding them (CF-10043 and CF-10044, awaiting payment), so the reservation rule holds and the storefront still shows them as reserved.
   - *(My call:)* after seeding, the sequences are moved past the highest seeded number (orders 10045, SPS 0147, LPS 0091, MUS 0053), so new test records don't collide. The seed never runs in production, so production keeps the migration's starting values.
   - Every seeded record is identifiable as test data: names unchanged, plus `[TEST]` in an internal notes field where one exists, and a `Setting` row `seed.testData = true`.
   - The seed is idempotent.
   - It never runs automatically in production. It refuses to run when `NODE_ENV=production` unless `--force-test-data` is passed.
7. **Logins (Better Auth 1.7.x), following Deliverable 9 §3.**
   - Email and password. No public sign-up: users join only through an invite.
   - TOTP two-factor login. It's required for Owner and Developer, who are sent to set it up before they can use the admin, and optional for Staff.
   - Sessions in httpOnly, SameSite=Lax cookies, expiring after 12 hours idle and 7 days at most.
   - **Login rate limit** *(my call on the details)*:
     - 5 failed attempts per 15 minutes for each IP-and-email pair blocks that pair until the window passes.
     - Separately, 20 failed attempts per 15 minutes from one IP blocks that IP.
     - Failed two-factor codes count as failed attempts.
     - There is no account-wide lockout, so someone can't lock the Owner out from elsewhere.
     - Every block is written to the audit log. The email notification comes in Phase 6 with email sending.
     - The limiter is in-app and Postgres-backed (Deliverable 9 §10).
   - Password reset via a link that the Owner generates for a user in the admin. There's no self-service email until Phase 6. A reset link never clears two-factor login.
   - **Lost two-factor device** *(my call)*:
     - At setup, each user gets 10 one-time backup codes, shown once.
     - An Owner can clear two-factor for a Staff member or Developer, which is audited; the user sets it up again at next sign-in.
     - Nobody can clear an Owner's two-factor from the admin. If an Owner has lost both the device and the backup codes, someone with server access runs `npm run admin:reset-two-factor -- --email <email>`, which is audited and prints a warning.
   - **Invites:**
     - The Owner (or a user granted it) creates an invite for an email address and role, and gets a one-time link valid for 72 hours to share.
     - Accepting it sets the name and password, then two-factor login where required.
     - Invites can be revoked.
     - In development the link is also printed to the server log.
   - **First account:** a one-time command, `npm run admin:create-owner -- --email <email>`, creates the Owner invite and prints its link. It refuses if an active Owner already exists.
8. **Permissions, following Deliverable 6 §10.**
   - `src/modules/auth/permissions.ts` maps Role → Permission[] from the §10 table.
   - Staff "configurable" items are stored in `Setting['staffPermissions']`. *(My call, reading the table:)* cells marked "✓ (configurable)" (publish / unpublish) are on by default, and cells marked just "configurable" (revenue on the dashboard, changing prices) are off by default. The Owner screen to change them comes in Phase 6. Phase 2 only reads the setting.
   - *(My call:)* Staff see the prototype Overview with the revenue figures removed on the server, not just hidden.
   - **Who manages whom** *(my call, the strictest reading of Deliverable 6 §10)*:
     - Only an Owner can invite, promote to or demote from Owner or Developer, disable an Owner or Developer, generate their reset links, or clear their two-factor login.
     - The Owner can grant a Developer "Users & roles". That grant covers Staff accounts only. It's stored per user (`User.grantedPermissions`), and only an Owner can give or remove it.
     - One Owner may demote or disable another, as long as one active Owner remains.
   - `requirePermission(permission)` runs on the server in every admin server action, route handler and page. Hiding items in the menu is cosmetic only.
   - Ownership rules are enforced on the server:
     - a Developer can't remove, demote or disable the Owner;
     - the Owner can disable the Developer at any time;
     - there must always be at least one active Owner;
     - nobody can change their own role.
   - Every role change, disable, invite and reset is written to `AuditLog`.
9. **Admin shell.**
   - A real `/admin` behind the login: a sign-in page, two-factor setup and verify pages, and the invite acceptance page.
   - The layout has navigation that shows only the items the user's role allows, and the user's name with sign-out.
   - **Users & roles** is a working page. It lists users, and lets the Owner invite, revoke invites, change roles, disable or re-enable users, require two-factor login, and generate a password-reset link.
   - The other admin sections (Overview, Livestock, Orders, Products and the rest) stay as today's Phase 1 prototype screens with sample data, behind the login. Each carries a visible "Prototype screen: built in Phase N" marker until its phase replaces it.
   - **Look:** the admin uses the storefront's Deep sea colours and fonts, built with shadcn/ui components themed to the same tokens: Hanken Grotesk for the interface, Newsreader for page titles, gold buttons, visible field borders. It's denser than the storefront and works on a shop phone. This replaces the rev 2 admin look, so the admin pixel test (`tests/e2e/admin-unchanged.cjs`) is retired.
   - **Scope (chosen by the developer, option A):** every admin screen is restyled in Phase 2, including the existing prototype screens (Overview, Livestock board, Orders list and detail, and the generic section pages). They keep their sample data and their "Prototype screen" markers. Option B, restyling only the new pages, was rejected because it looks broken in screenshots.
   - **Owner checkpoint** *(my recommendation)*: once the shell and the sign-in pages are built, send the owner desktop and phone screenshots. Wait for their approval of the look before restyling the remaining screens and building Users & roles.
   - The admin rules in `CLAUDE.md` ("the admin keeps its rev 2 look until Phase 2") are updated to describe the new look.
10. **CI (GitHub Actions, free tier).**
    - A workflow on every push and pull request: install, typecheck, lint, unit tests, and integration tests against a PostgreSQL service container (migrate, then test).
    - Then build, start the app with a seeded database, and run the shopper journeys and the admin journeys.
    - It uploads Playwright traces only when a run fails.
11. **Architecture decision records** in `docs/adr/`: Prisma 7 with the pg driver adapter, Better Auth with invite-only access, the preview freeze, the admin look and permissions in code.

## Tests that prove it

- **Integration (real PostgreSQL), one test per §4 rule:**
  - stock can't go negative or over-reserve;
  - a polymorphic row needs exactly one target;
  - order-item money can't be negative;
  - a specimen can't be sold twice;
  - RESERVED status requires a reserving order;
  - specimen codes are unique.
  - Also: the seed runs twice without duplicates, and the sequences start at the right values.
- **Unit:** the full permission matrix, with each role × each permission matching the §10 table. The ownership rules. Env validation errors.
- **Server-side enforcement:**
  - for each protected server action, calling it as a role without permission is refused, and so is calling it signed out, even when the request bypasses the UI;
  - the Developer can't demote the Owner, and the last Owner can't be disabled;
  - a Developer with the Users & roles grant can't invite or promote an Owner or Developer, reset an Owner's password, or clear an Owner's two-factor login;
  - a reset link doesn't clear two-factor login, and a used backup code can't be used again;
  - the rate limit blocks the IP-and-email pair, while the same email still signs in from another IP.
- **Admin journeys (Playwright):**
  - signed-out visitors to `/admin` are sent to sign-in;
  - invite → accept → set password → two-factor setup → land on the admin;
  - wrong password five times is locked out;
  - Staff don't see Reports or Users and get refused at the URL;
  - the Owner changes a Staff member's role and the audit log records it;
  - sign-out ends the session.
- **Existing checks** keep passing on the server build: shopper journeys, contrast and security headers.

## Non-goals (later phases)

- Managing products, livestock and photos in the admin (Phase 3).
- The storefront reading from the database (Phase 4). It keeps sample data.
- Cart, checkout, HitPay and reservations (Phase 5).
- Emails, order handling and reports (Phase 6).
- Production and staging servers, backups and monitoring (Phase 7).
- Photo storage on R2.
- Customer accounts (v1.1).

## Anti-goals (a failure even if it works)

- Any way for a user to do more than their role allows by calling the server directly.
- Secrets, real customer data or passwords in git, the seed, logs or the browser.
- Changing the approved storefront's look or behaviour.
- Pushing Phase 2 work to the Cloudflare preview branch.
- Any new paid service.

## Constraints

- **Stack as agreed:** Next.js 16 App Router, TypeScript, Tailwind v4, shadcn/ui from Phase 2, PostgreSQL, Prisma, Better Auth.
- **Node:** 22.18 or newer, which Prisma 7 requires.
- **Versions:** pinned exactly in `package.json`, as the repo does today.
- **Money** is integer cents. The storefront stays visually identical.

## Approaches considered

| Question | Options | Decision |
|---|---|---|
| How the owner sees progress | (1) Cloudflare keeps the approved design, admin shown locally; (2) start the DigitalOcean staging server now (~S$20–25/month earlier) | **(1)**, chosen by the developer |
| How far the admin restyle goes | (A) restyle every admin screen, prototype screens included; (B) restyle only the new shell, auth and Users pages | **(A)**, chosen by the developer: a consistent admin for the owner's screenshots |
| Preview vs server app | (A) freeze the preview at the approved design and retire the static export; (B) keep a stripped static preview building alongside the server app | **(A)**, chosen by the developer: simpler, keeps exactly what was approved, nothing to undo at Phase 7 |

## What's left to the builder

- Exact Prisma field types and relation names, within Deliverable 8.
- The Better Auth configuration details: whether to use its admin plugin or a small custom invite flow, as long as there's no public sign-up and the rules above hold.
- Folder layout under `src/modules/`, following Deliverable 9 §1.
- shadcn component choice and admin layout details within the Deep sea tokens.
- How the PostgreSQL service and seed are wired in CI.
- Copy for the auth pages: plain, as elsewhere.
