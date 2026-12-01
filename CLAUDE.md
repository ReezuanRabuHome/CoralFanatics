# Coral Fanatics: notes for Claude Code

Premium custom e-commerce site for **Coral Fanatics**, a marine reef aquarium shop in Singapore (`coralfanatics.com.sg`).
The developer works with Claude Code; the shop owner is the client. **Read `docs/HANDOVER.md` first** for current status, open items and next steps.

## Current stage
**Phase 5 built, awaiting the owner's sign-off: checkout takes real orders through HitPay.** The checkout places an order (server prices, corals and stock held for `HOLD_MINUTES`, default 15), the Held-for-you panel counts down the real hold and opens HitPay; only the signed webhook (`/api/webhooks/hitpay`) marks it paid; the return page (`/checkout/return`), confirmation and `/api/orders/<n>/status` show an order only to the browser holding its `cf_order` cookie; order lookup needs number + email; the worker releases expired holds and sends emails (`src/modules/checkout/`, `src/modules/payments/`, `src/modules/worker/`). Tests use the fake HitPay (`tests/fakes/hitpay-server.cjs`), never the real one. Launch gates (live HitPay key, salt and webhook URL, the shop email Q15, `EMAIL_TRANSPORT=resend` with `RESEND_API_KEY`, `SITE_INDEXABLE`) are in `docs/HANDOVER.md` item 11. Phase 5 design: `docs/superpowers/specs/2026-12-01-phase5-checkout-design.md`.
**Phase 4 built, awaiting the owner's sign-off too: the storefront reads the database.** Corals, products, bag, home, new arrivals and search are live from PostgreSQL (`src/modules/storefront/`); the shop no longer reads `src/data/sample.ts` (the seed and the prototype admin order screens still do). Phase 3 is built and awaiting sign-off too: corals (categories with coral ID codes, species, the livestock board, new-coral flow, photos, statuses with Owner-only undo) and counted products (products list, editor with sizes, brands, stock with adjust/count/receive/history, unique fish and inverts). Indexing is off until launch: `SITE_INDEXABLE` (default `false`) drives `robots.txt`, `X-Robots-Tag` and the pages' robots metadata. Phase 4 design: `docs/superpowers/specs/2026-12-01-phase4-storefront-design.md`; plan: `docs/superpowers/plans/2026-12-01-phase4-storefront.md`. Phase 3 design: `docs/superpowers/specs/2026-11-30-phase3-catalogue-design.md`. The owner signed off the Phase 1 design on 30 Nov 2026 (commit `6220c0c`, tag `Phase1-Approved`).
Design: `docs/superpowers/specs/2026-11-30-phase2-foundations-design.md`; plan: `docs/superpowers/plans/2026-11-30-phase2-foundations.md`.
The Cloudflare preview branch `claude/coral-fanatics-planning-6vlqq6` is **frozen** at the approved design until Phase 7: never push to it.

## Commands
```bash
docker compose up -d     # local PostgreSQL 17 (coralfanatics + coralfanatics_test); cp .env.example .env first
npm run db:migrate       # apply/create migrations (dev DB); db:deploy applies only; db:seed loads TEST data
npm run dev              # local dev, http://localhost:3000
npm run build && npm start
npm run typecheck
BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs   # 56 shopper checks incl. axe, JSON-LD, sitemap, live status; needs Playwright, e2e:setup first and the server started with the checkout settings below (it starts the fake HitPay itself)
# Checkout settings for the journeys (test values only): start the server with
#   DATABASE_URL=$DATABASE_URL_TEST HITPAY_API_BASE=http://localhost:4010 HITPAY_API_KEY=e2e-hitpay-key HITPAY_WEBHOOK_SALT=e2e-hitpay-salt HOLD_MINUTES=1 EMAIL_TRANSPORT=log npm start
DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 node tests/e2e/checkout-journeys.cjs   # 16 checkout checks (pay, fail + Try again, hold expiry, late payment, lookup, cookie, phone); starts the fake HitPay (port 4010) and a worker itself (BROWSER=webkit for Safari's engine)
FAKE_HITPAY_PORT=4010 APP_WEBHOOK_URL=http://localhost:3000/api/webhooks/hitpay HITPAY_WEBHOOK_SALT=<salt> HITPAY_API_KEY=<key> node tests/fakes/hitpay-server.cjs   # fake HitPay for local checkout (Pay, Fail, Cancel buttons); start the app with HITPAY_API_BASE=http://localhost:4010 and the same key and salt
npm test                 # unit tests (Vitest): permission matrix, guards, env, motion helpers
npm run worker           # background worker: releases expired holds, sends the email outbox, prunes old junk webhook rows (WORKER_INTERVAL_SECONDS, default 30; EMAIL_TRANSPORT=log writes .emails/); SIGTERM finishes the run then stops
npm run test:integration # real PostgreSQL (DATABASE_URL_TEST, name must end in _test): constraints, seed, auth, limiter, users
npm run lint && npm run format:check
node scripts/check-contrast.mjs   # WCAG contrast of the storefront colour tokens
npm run check:security   # after npm run build: no source maps or secrets in .next/static, no tracked .env
DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup   # test DB + test users for the admin journeys (re-run before each run)
BASE_URL=http://localhost:3000 node tests/e2e/admin-journeys.cjs   # admin checks (server started with DATABASE_URL=$DATABASE_URL_TEST)
BASE_URL=http://localhost:3000 node tests/e2e/livestock-journeys.cjs   # coral checks on iPad + phone (BROWSER=webkit for Safari's engine)
BASE_URL=http://localhost:3000 node tests/e2e/products-journeys.cjs   # product editor, brands, products list, stock, receive, history on iPad + phone (BROWSER=webkit for Safari's engine)
DATABASE_URL=$DATABASE_URL_TEST BASE_URL=http://localhost:3000 node tests/e2e/orders-journeys.cjs   # order list, tabs, export, advance, cancel, refund, review, packing slip, customers and the PDPA tools (export data, anonymise) on iPad + phone; re-run e2e:setup first, server started with DATABASE_URL=$DATABASE_URL_TEST; adds its own paid orders (e2e:setup --paid-orders, no HitPay) and reads the outbox (BROWSER=webkit for Safari's engine)
MODE=compare BASE_URL=http://localhost:3000 node tests/e2e/visual-baseline.cjs   # look check: shop pages against docs/design/phase4-baseline/ (MODE=baseline retakes it); local only, fonts differ in CI
BASE_URL=http://localhost:3000 OUT=docs/design/phase3 node tests/e2e/phase3-screenshots.cjs   # Phase 3 Part 1 screens (desktop, iPad, phone) + iPad recording
BASE_URL=http://localhost:3000 OUT=docs/design/phase3-part2 node tests/e2e/phase3-part2-screenshots.cjs   # Part 2 screens + iPad recording (receive a delivery, count a size); re-run e2e:setup first
BASE_URL=http://localhost:3000 OUT=docs/design/admin-rev4 node tests/e2e/admin-screenshots.cjs   # admin screens, desktop + phone
BASE_URL=http://localhost:3000 OUT=docs/design/rev4 node tests/e2e/screenshots.cjs   # key pages, desktop + phone
BASE_URL=http://localhost:3000 OUT=docs/design/phase5 node tests/e2e/phase5-screenshots.cjs   # checkout steps, desktop + phone (server with the checkout settings, 15-minute hold reads best; re-run e2e:setup first)
npm run admin:create-owner -- --email <email>   # one-time first Owner invite link
npm run admin:reset-two-factor -- --email <email>   # server-only recovery for a lost two-factor device (audited)
```
Run the journey checks after any storefront change, against `npm start`. CI (`.github/workflows/ci.yml`) runs all of the above except the look check on every push.
Prisma refuses `migrate reset` from an AI agent without the user's explicit consent: don't work around it; tests use `migrate deploy` plus table truncation on `*_test` databases only.

## Where things live
- `docs/planning/`: the 10 approved planning deliverables, plus `placeholders.md` (open business questions), `domain-and-dns.md`, `preview-deploy.md`, `photography-spec.md`
- `src/app/(store)/`: storefront. `src/app/admin/(auth)/`: sign-in, two-factor, invite, reset. `src/app/admin/(app)/`: signed-in admin (every page calls `requirePermission`; prototype screens show their build phase)
- `src/modules/auth/`: Better Auth config, `permissions.ts` (role matrix, ownership rules), `rate-limit.ts`, `session.ts` (`getActor`/`requireActor`/`requirePermission`). `src/modules/users/`: tokens (invites, resets), service (rules + audit), actions. `src/modules/audit/`
- `prisma/`: schema v1, migrations (the `*_integrity` one is hand-written SQL), TEST seed. `src/lib/db.ts`: Prisma client (server-only). `src/env.ts`: validated env
- `src/modules/customers/` (Phase 6: list with paid-order totals, detail, notes, the Owner's PDPA data export and anonymise; `anonymise.ts` is the field list); pages in `src/app/admin/(app)/customers/`
- `src/modules/catalog/` (categories, species, safe descriptions), `src/modules/livestock/` (coral IDs, status rules, service, list filters `list-query.ts`, Excel `export.ts`), `src/modules/media/` (storage, sharp processing, uploads); `src/modules/catalog/products*.ts`, `brands.ts`, `sku.ts` (counted products, brands, SKUs), `src/modules/inventory/` (stock service, adjust/count/receive, history, exports); pages in `src/app/admin/(app)/{products,brands,inventory}`; `tests/e2e/lib/noise.cjs` (browser-noise filters shared by the journeys); photos in `MEDIA_DIR` (`.media/`, gitignored) until R2 in Phase 7
- Admin tables with Excel-style filters: address parsing `src/modules/shared/table-query.ts` (ranges `from~to`, lists `a,b`, Singapore days), components `src/components/admin/table/`, Excel writer `src/lib/xlsx.ts` (exceljs, server only; text is never written as a formula)
- `docs/adr/`: decision records (Prisma 7, Better Auth invite-only, preview freeze, admin look + permissions, photo storage)
- `src/config/placeholders.ts`: **every unconfirmed business fact lives here only** (address, hours, fees, policies, siteUrl)
- `src/data/sample.ts`: SAMPLE products/specimens/orders the seed mirrors and the prototype admin order screens read (the shop reads the database since Phase 4)
- `src/lib/motion.ts`, `src/lib/{decode,depth,hold}.ts` + `src/components/motion/`, `src/components/home/`, `src/components/story/`: the eight rev 4 motions
- `src/app/globals.css`: design tokens. Storefront uses rev 4 "Actinic" semantic tokens (`surface`, `fg`, `accent`…) inside `.surface-actinic` / `.surface-reading`; the admin uses the same tokens (rev 2 literal tokens remain only for legacy classes)
- Design rev 4 spec: `docs/superpowers/specs/2026-11-30-actinic-restyle-design.md`; rev 3 reference screenshots in `docs/design/rev3-reference/`
- `public/photos/`: web copies of real shop photos. Originals in `assets/photography/`, logo in `assets/brand/`

## Rules that matter
- **Real photography only** for stock and shop. Never AI-generated or stock images for corals/livestock. Missing photos use `PhotoPlaceholder`. Never alter photo colour (resize/encode only).
- **Money is integer cents (SGD).** Prices are server-authoritative in production.
- **Unique specimens** (`CF-SPS-0142` etc.) must never be sold twice. See Deliverable 8 for the reservation/transaction design. Coral IDs come from the coral category's three-letter code (SPS, LPS, SFT) and a per-code counter taken inside the create transaction; an ID is never reused or changed, and a category's code locks once a coral uses it. Status changes are single conditional updates that write an `InventoryMovement` and an `AuditLog` row; only an Owner can undo an in-store sale or a loss.
- **Payments:** HitPay hosted checkout. Only the verified webhook marks an order paid.
- **Security:** security headers (CSP, no framing, HSTS, nosniff, Referrer/Permissions-Policy, noindex) are defined once in `security-headers.mjs`: `next.config.ts` sends them on production builds; the journeys check them on live responses. Never put secrets, keys or private data in client code (anything sent to the browser is readable via Inspect); no source maps in production; no anti-inspect tricks (they don't protect anything and hurt accessibility). Server-side protections for Phase 2 are in Deliverable 9 §10.
- **Admin access:** every admin page calls `requirePermission(...)` and every server action calls `requireActor()` then a service that re-checks `canManageUser`/`can` and writes `AuditLog` (`tests/unit/guards.test.ts` enforces the pattern). Never rely on hiding menu items. Role/status/grant fields are `input: false` in Better Auth; never make them client-settable. No secrets in seeds, logs or the browser (`check:security` searches browser files for the real secret values).
- **Design (rev 4, "Actinic", colours rev 4.3 "Deep sea"):** the shop looks like a reef tank under blue LEDs, and must not read as Apple. Per the client (30 Nov): dark navy background (`#0A1733`) on **every** page, checkout included (`.surface-reading` now carries the same dark values), gold buttons (`#EBC455`, navy text), and form fields with a visible `field` border (3:1+). Type (rev 4.1, "field guide"): Newsreader (`font-heading`) for headlines in sentence case and for Latin species names in italic (`.latin`); Hanken Grotesk (`--font-store`) for body text, labels and prices; IBM Plex Mono for specimen IDs only. No uppercase section headings, no mono labels. No lime. Gold is used for: the logo, the buttons, the dot next to "New", and the five top-menu words (`text-gold-text`). All other text, including page titles and the footer, stays white. Left-aligned layouts, square-cornered buttons, no centred-headline-over-black-tile pattern, no two-word headlines with full stops. No badges or decoration for its own sake, plain concrete copy (avoid AI-sounding triplets). Text contrast must pass `scripts/check-contrast.mjs`. The admin uses the same Deep sea tokens (owner-approved 30 Nov): Hanken body, Newsreader page titles, gold primary buttons, `field` borders, components in `src/components/ui/`; prototype admin screens carry a "Prototype screen: built in Phase N" marker.
- **Motion:** eight named motions, each in one place: Lights on (homepage hero), Depth dive (homepage scroll), Fluorescent hover + ID decode (product cards), Held for you (checkout hold panel), Status flip (specimen status), Dive torch (Our Story only, never on product photos), Current rail ("Just landed"), Logo bubbles (footer, 404). Animate only transform/opacity/clip-path, pause loops off screen, and give every motion its reduced-motion fallback. Never add filters, blends or overlays that change a product photo's colours.
- **Placeholders** must stay identifiable (prototype badge, "to be confirmed" copy, `placeholders.md`).
- **Low running cost:** no new paid services without explaining the recurring cost (target about S$20–25/month infra).
- **Shop ownership:** all accounts (domain, Cloudflare, hosting, HitPay) belong to the shop, not the developer.
- The stack is agreed (Next.js App Router, TypeScript, Tailwind v4, shadcn/ui from Phase 2, PostgreSQL, Prisma, Better Auth, Cloudflare R2, HitPay, Docker Compose, Caddy, DigitalOcean SGP1). Don't change it silently.
