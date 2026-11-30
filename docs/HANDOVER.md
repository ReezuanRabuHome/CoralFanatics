# Handover: project status (30 Nov 2026, updated after the rev 4 restyle)

The owner's preview builds from **`claude/coral-fanatics-planning-6vlqq6`**. The rev 4 "Actinic" restyle (below) is on **`claude/magical-mayer-s0l9n4`** and is **not yet merged** into the preview branch; merge it when the developer wants the owner to see it. There is no `main` yet.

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

## Domain, DNS and hosting state (check these first)
Details: `docs/planning/domain-and-dns.md`.
- `coralfanatics.com.sg` is registered at **Vodien**, held by the owner. Check that the shop's UEN is on the registration.
- **Email** runs on Vodien cPanel hosting (`sh00032.vodien.com`, `101.100.211.41`), probably under a different Vodien account. Confirm whose account holds it.
- No website was on the domain before.
- **Cloudflare account** created by the owner; developer has access. All 28 DNS records were copied and verified (all "DNS only"; `localhost` dropped).
- **Nameservers switched** at Vodien to `hope.ns.cloudflare.com` / `tadeo.ns.cloudflare.com` (29 Nov). Rollback: `ns1.vodien.com` / `ns2.vodien.com`. On 29 Nov the .sg registry still showed Vodien's nameservers and the zone was **not yet Active**. If it's still pending, ask Vodien to confirm the update reached SGNIC.
- DNSSEC is off (verified). DMARC `v=DMARC1; p=none; adkim=r; aspf=r` was added (no `rua` yet).
- **Preview hosting:** a Cloudflare **Worker** named `coralfanatics` (`coralfanatics.sam-b01.workers.dev`) builds from this repo. Custom domain `coralfanatics.com.sg` was attached; `www` still to add. If the Worker doesn't serve the static site correctly, add a `wrangler.jsonc` with `assets.directory: "./out"` and `not_found_handling: "404-page"`, with build command `npm run build:preview`.

## Open items (in order)
1. **Lock the preview (urgent, the owner is doing this):** Cloudflare **Zero Trust Access** (Free) for `coralfanatics.com.sg` and `www`, and either enable Access on or turn off the two `workers.dev` URLs, which are public until then. Steps: `docs/planning/preview-deploy.md`. Confirm with the owner that it is done.
2. **Zone Active (30 Nov):** the developer confirmed the zone is Active and that testing is done. If not already covered by that testing, check the follow-ups: SPF without `+a`, `www` as a custom domain, email both ways and webmail, Cloudflare DMARC Management.
3. **Owner sign-off: done (30 Nov 2026).** The owner approved the Phase 1 design as deployed on Cloudflare: commit `6220c0c` on `claude/coral-fanatics-planning-6vlqq6`. That branch is **frozen** until the Phase 7 staging server; Phase 2 runs on `claude/magical-mayer-s0l9n4`. The approved commit is tagged `phase1-approved` in the session's local copy, but the session can only push the work branch, so **the developer should push the tag from their machine**: `git fetch origin && git tag -a phase1-approved 6220c0c -m "Phase 1 design approved by the owner, 30 Nov 2026" && git push origin phase1-approved`. If Cloudflare also builds non-production branches, those builds now fail (the static export is retired on the work branch); the live preview is unaffected, and the owner can turn off non-production branch builds in Cloudflare to stop the emails. Phase 2 design: `docs/superpowers/specs/2026-11-30-phase2-foundations-design.md`; plan: `docs/superpowers/plans/2026-11-30-phase2-foundations.md`.
4. **Owner answers still needed** (`docs/planning/placeholders.md`): delivery days/fees, collection hours, livestock/DOA policy, address/hours/phone, POS, staff permissions, HitPay account, brand story copy (including the Our Story torch caption). GST is resolved: not GST-registered.
5. **Photos still needed:** wide high-res hero/display tank, an unwatermarked skimmer image (and usage permission if it's a manufacturer image), more dry goods, shop interior/team.

## Prompt to start the next session
> Read `CLAUDE.md` and `docs/HANDOVER.md`, then check the open items with me before changing anything.
