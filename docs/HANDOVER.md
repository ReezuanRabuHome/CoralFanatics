# Handover: project status (30 Nov 2026, updated after Phase 2 foundations)

The owner's Cloudflare preview builds from **`claude/coral-fanatics-planning-6vlqq6`**, frozen at the owner-approved Phase 1 design (`6220c0c`, release `Phase1-Approved`) until the Phase 7 staging server. All Phase 2 work is on **`claude/magical-mayer-s0l9n4`**. There is no `main` yet (created in Phase 7 for the deploy flow).

## Done so far
1. **Planning (Deliverables 1–10)**, approved by the developer: `docs/planning/README.md`.
2. **Brand audit** from the real logo: gold `#EBC455`, clownfish orange `#E2762E`. Interim transparent logo and clownfish mark in `assets/brand/`; a vector redraw is recommended before print/launch.
3. **Phase 1 prototype** (Next.js 16, React 19, Tailwind 4), iterated on owner feedback:
   - Rev 1 looked "AI-generated". Rev 2 redesigned to restrained, type-led, white/mist surfaces.
   - "Too dull". Rev 3 added scroll-driven motion: expanding hero, word-fill statement, sideways gallery, word-rise headlines, parallax, card cascades.
   - A shopper walkthrough fixed: phone validation, Pay feedback, simulated payment → confirmation, stock caps, dead links (search, order lookup, Our Story, policies, 404), shelf arrows, working sub-category filters.
   - 10 real shop photos in use (6 corals, 2 fish, 1 invert, 1 skimmer); names accepted by the owner for now (`placeholders.md`).
   - `tests/e2e/consumer-journeys.cjs`: 18/18 pass on the server build and the static preview build.
4. **Cost estimate:** about S$20–25/month infrastructure (DigitalOcean 2 GB SGP1 + optional backups + GST; Cloudflare/R2/Resend free tiers) plus HitPay per-transaction fees. The shop's existing Vodien hosting (for email) is a separate existing cost.
5. **Client deliverables sent:** UI screenshot set and walkthrough videos. These were not committed; regenerate from the running site if needed.
6. **Rev 4 "Actinic" restyle (30 Nov):** a shopper said rev 3 looked too much like Apple. The developer chose direction A, "Actinic" (dark reef-tank-under-blue-LEDs look, Archivo wide + Inter + Plex Mono), and all eight motion studies. Spec: `docs/superpowers/specs/2026-11-30-actinic-restyle-design.md`; plan: `docs/superpowers/plans/2026-11-30-actinic-restyle.md`. Rev 3 screenshots for comparison: `docs/design/rev3-reference/`; rev 4: `docs/design/rev4/`. The admin pages are pixel-identical to rev 3 (`tests/e2e/admin-unchanged.cjs`, five routes, full page); the only visible change there is the shared "Prototype · sample data" marker, which is now dark on every page. Checkout now shows a prototype HitPay hand-off with the 15-minute hold. Type changed the same day to the "field guide" set (Newsreader headlines and Latin names, Hanken Grotesk body, mono only on specimen IDs) after the developer compared four options. Colours then changed to "Black actinic" (near-black with royal-blue buttons) after the client asked for black and blue, and the "New" dot is gold at the client's request. Later the same day the client asked for dark blue on every page (checkout included) with gold top-menu words: now "Deep sea" navy with gold buttons. Security hardening added: security headers on every response (server build and Cloudflare `_headers`) and `npm run check:security` (no source maps, no secrets, headers present); `npm audit` clean. After the next deploy, confirm the headers reach the live site (browser dev tools → Network → response headers, or securityheaders.com once the Access lock is on). Journeys: 41/41 on the server and static builds.
7. **Phase 2 foundations (30 Nov):** design `docs/superpowers/specs/2026-11-30-phase2-foundations-design.md`, plan `docs/superpowers/plans/2026-11-30-phase2-foundations.md`, decisions `docs/adr/`.
   - **Database:** Prisma 7 schema v1 for every Deliverable 8 entity, plus a raw-SQL integrity migration (a coral can't be sold twice, stock can't go negative or over-reserve, reserved needs an order, exactly-one-target rows, no negative prices). Clearly labelled TEST seed mirroring `src/data/sample.ts`; refuses to run in production. Local PostgreSQL via `docker-compose.yml`.
   - **Logins:** Better Auth, invite-only (no sign-up). Two-factor login is required for Owner and Developer, with 10 backup codes. Sessions end after 12 h idle and 7 days at most. Limits: 5 failures per IP+email and 20 per IP in 15 minutes, with no account-wide lock. Invites and reset links are one-time links the Owner copies and sends. `npm run admin:create-owner` creates the first Owner; `npm run admin:reset-two-factor` is the server-only recovery for a lost device.
   - **Roles:** the Deliverable 6 §10 matrix in `src/modules/auth/permissions.ts`. Every admin page and action checks on the server, and a test fails if one doesn't. Only an Owner manages Owner and Developer accounts; a Developer can be granted Staff management; there is always one active Owner. Every change goes to the audit log.
   - **Admin:** restyled to Deep sea (owner approved the screenshots in `docs/design/admin-rev4/`). Users & roles works; the other sections are prototype screens marked with the phase that builds them. Staff don't get revenue on the Overview at all.
   - **Checks:** unit tests (permission matrix, env, guards, motion helpers), integration tests on PostgreSQL, shopper journeys (41) and admin journeys, all in CI on every push (`.github/workflows/ci.yml`). The static export is retired on the work branch.
   - **To start locally:** `docker compose up -d`, `cp .env.example .env` (set the secret), `npm install`, `npm run db:migrate`, `npm run db:seed`, `npm run admin:create-owner -- --email …`, `npm run dev`.
   - **Phase 7 checklist (before the site is public):** set `TRUSTED_IP_HEADER=cf-connecting-ip` and make the server accept traffic only from Cloudflare (or have Caddy set one header from `{client_ip}` with `trusted_proxies`), otherwise the login limits see the wrong IP; set a fresh 48-character `BETTER_AUTH_SECRET` (never the `.env.example` value); run `npm run admin:create-owner` once; confirm the security headers on the live site.
   - **Known:** `npm audit` reports a dev-only issue in the Prisma CLI's `effect` dependency (no fix without downgrading to Prisma 6); recheck on the next Prisma update.
8. **Phase 3 Part 1: corals (30 Nov):** design `docs/superpowers/specs/2026-11-30-phase3-catalogue-design.md`, plan `docs/superpowers/plans/2026-11-30-phase3-part1-corals.md`, ADR 0005.
   - **Categories:** coral categories are SPS, LPS and SFT (Soft corals, with Mushrooms as a sub-category). Each carries the three-letter code used in coral IDs, which locks once a coral uses it. Reordering uses buttons, not dragging.
   - **Species:** templates with care details and a safe description format.
   - **Livestock board:** tabs, search across all statuses, board and table views.
   - **Filters, sorting and Excel export** (requested 30 Nov; design `docs/superpowers/specs/2026-11-30-livestock-filters-export-design.md`, plan `docs/superpowers/plans/2026-11-30-livestock-filters-export.md`):
     - a Category control (SPS, LPS, Soft corals, or a sub-category) on both views;
     - Excel-style header menus in the table (sort both ways, plus a filter per column), and a Filters panel on phones;
     - removable filter chips; tab counts follow the other filters;
     - **Export to Excel** downloads exactly the rows shown, with an "About this export" sheet; each export is audited. For counting the tanks and matching in-store sales against the till.
     - Shared pieces for Part 2's tables: `src/modules/shared/table-query.ts`, `src/components/admin/table/`, `src/lib/xlsx.ts` (exceljs, MIT, server only).
   - **New coral flow** for phone and iPad: photos upload as they're taken into a holding area, then species, then price. Save as draft or publish.
   - **Coral detail:**
     - photos (reorder, describe, delete) and edits;
     - status actions with confirmation;
     - in-store sale price recorded;
     - Owner-only undo of an in-store sale or a loss, keeping the same ID;
     - duplicate, discard never-published drafts, and a history.
   - **Removed by request:** rack or tank location, and printed labels. The storefront's "Tank" row goes in Phase 4.
   - **Photos:** kept in `.media/` until R2 (Phase 7), never recoloured or cropped, with no EXIF or GPS, viewable only by signed-in admin users for now.
   - **Checks:** the coral journeys run on iPad and phone sizes, and CI also runs the admin journeys in Safari's engine.
   - **Owner checkpoint:** screenshots and an iPad recording in `docs/design/phase3/`. Part 2 followed (item 9).
9. **Phase 3 Part 2: counted products (1 Dec):** design `docs/superpowers/specs/2026-11-30-phase3-catalogue-design.md`, plan `docs/superpowers/plans/2026-11-30-phase3-part2-counted-products.md`.
   - **Products list** (`/admin/products`): the same Excel-style table as the livestock board (sort, per-column filters, chips, Export to Excel), plus a stock filter and a bulk bar (Publish, Unpublish, Archive, Move to category). Products that can't be published (for example no photo) are skipped and reported by name.
   - **Product editor:** name, category, brand, photos, sizes with price, SKU, low-stock number and opening stock, care details, description and specifications. Published products: staff can't change a price or add a size (Owner only). A size with stock history is archived, never deleted. Brands have their own page (`/admin/brands`) and can be added from the editor.
   - **Stock** (`/admin/inventory`): one row per size with on hand, reserved, available and a Low or Out state. Adjust dialog with reasons; "Count correction" takes the counted number and records the difference. **Receive stock** adds several sizes under one reference. **History** lists every stock change (type, who, price paid for in-store sales) and exports to Excel as the till sheet.
   - **Overview** shows a low-stock line that links to the Low filter.
   - **Unique fish and inverts:** Fish and Invertebrates can take an ID code (FSH, INV) on the Categories page; a Marine life species then gets "New piece" like a coral, and a counted product can be switched to unique pieces.
   - **Checks:** `tests/e2e/products-journeys.cjs` (iPad and phone sizes) alongside the livestock, admin and consumer journeys.
   - **Owner checkpoint:** screenshots and an iPad recording (receive a delivery, count a size) in `docs/design/phase3-part2/`; regenerate with `tests/e2e/phase3-part2-screenshots.cjs`. Open look-and-wording questions for the owner are in `.superpowers/sdd/2026-11-30-phase3-part2-counted-products/design-issues.md`.

## Domain, DNS and hosting state (check these first)
Details: `docs/planning/domain-and-dns.md`.
- `coralfanatics.com.sg` is registered at **Vodien**, held by the owner. Check that the shop's UEN is on the registration.
- **Email** runs on Vodien cPanel hosting (`sh00032.vodien.com`, `101.100.211.41`), probably under a different Vodien account. Confirm whose account holds it.
- No website was on the domain before.
- **Cloudflare account** created by the owner; developer has access. All 28 DNS records were copied and verified (all "DNS only"; `localhost` dropped).
- **Nameservers switched** at Vodien to `hope.ns.cloudflare.com` / `tadeo.ns.cloudflare.com` (29 Nov). Rollback: `ns1.vodien.com` / `ns2.vodien.com`. On 29 Nov the .sg registry still showed Vodien's nameservers and the zone was **not yet Active**. If it's still pending, ask Vodien to confirm the update reached SGNIC.
- DNSSEC is off (verified). DMARC `v=DMARC1; p=none; adkim=r; aspf=r` was added (no `rua` yet).
- **Preview hosting:** a Cloudflare **Worker** named `coralfanatics` (`coralfanatics.sam-b01.workers.dev`) builds from this repo. Custom domain `coralfanatics.com.sg` was attached; `www` still to add. It builds the frozen preview branch only; the static export it used (`npm run build:preview`) no longer exists on the work branch.

## Open items (in order)
1. **Lock the preview (urgent, the owner is doing this):** Cloudflare **Zero Trust Access** (Free) for `coralfanatics.com.sg` and `www`, and either enable Access on or turn off the two `workers.dev` URLs, which are public until then. Steps: `docs/planning/preview-deploy.md`. Confirm with the owner that it is done.
2. **Zone Active (30 Nov):** the developer confirmed the zone is Active and that testing is done. If not already covered by that testing, check the follow-ups: SPF without `+a`, `www` as a custom domain, email both ways and webmail, Cloudflare DMARC Management.
3. **Owner sign-off: done (30 Nov 2026).** The owner approved the Phase 1 design as deployed on Cloudflare: commit `6220c0c` on `claude/coral-fanatics-planning-6vlqq6`. That branch is **frozen** until the Phase 7 staging server; Phase 2 runs on `claude/magical-mayer-s0l9n4`. The approved commit is tagged `Phase1-Approved` on GitHub (a published release, pushed by the developer on 30 Nov). If Cloudflare also builds non-production branches, those builds now fail (the static export is retired on the work branch); the live preview is unaffected, and the owner can turn off non-production branch builds in Cloudflare to stop the emails. The owner approved the new admin look (sign-in, two-factor setup, Overview; screenshots in `docs/design/admin-rev4/`) on 30 Nov. Phase 2 design: `docs/superpowers/specs/2026-11-30-phase2-foundations-design.md`; plan: `docs/superpowers/plans/2026-11-30-phase2-foundations.md`.
4. **Owner answers still needed** (`docs/planning/placeholders.md`): delivery days/fees, collection hours, livestock/DOA policy, address/hours/phone, POS, staff permissions, HitPay account, brand story copy (including the Our Story torch caption), and where real order and specimen numbering should start (Q13). GST is resolved: not GST-registered.
5. **Next:** the owner's answers on Phase 3 Part 1 (`docs/design/phase3/`) and Part 2 (`docs/design/phase3-part2/`). Then Phase 4: the storefront reads the database instead of sample data, planned in `docs/superpowers/plans/2026-12-01-phase4-storefront.md` (design `docs/superpowers/specs/2026-12-01-phase4-storefront-design.md`). Phase 7 adds R2 for photos.
6. **Photos still needed:** wide high-res hero/display tank, an unwatermarked skimmer image (and usage permission if it's a manufacturer image), more dry goods, shop interior/team.

## Prompt to start the next session
> Read `CLAUDE.md` and `docs/HANDOVER.md`, then check the open items with me before changing anything.
