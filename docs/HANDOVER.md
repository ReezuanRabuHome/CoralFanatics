# Handover: project status (30 Nov 2026)

Written when moving the work to a new Claude account. Everything is on branch **`claude/coral-fanatics-planning-6vlqq6`** (the only branch; there is no `main` yet).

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
1. **Lock the preview (urgent):** set up Cloudflare **Zero Trust Access** (Free) for `coralfanatics.com.sg` and `www`, and either enable Access on or turn off the two `workers.dev` URLs, which are public until then. Steps: `docs/planning/preview-deploy.md`.
2. After the zone is **Active**:
   - Edit SPF to remove `+a`: `v=spf1 ip4:101.100.228.12 +mx +ip4:101.100.211.41 include:_spf.vodien.com ~all`.
   - Add `www` as a custom domain.
   - Test email both ways and webmail.
   - Enable Cloudflare **DMARC Management**.
3. **Owner sign-off** on the prototype design, then **Phase 2** (roadmap, `docs/planning/10-roadmap.md`).
4. **Owner answers still needed** (`docs/planning/placeholders.md`): GST, delivery days/fees, collection hours, livestock/DOA policy, address/hours/phone, POS, staff permissions, HitPay account, brand story copy.
5. **Photos still needed:** wide high-res hero/display tank, an unwatermarked skimmer image (and usage permission if it's a manufacturer image), more dry goods, shop interior/team.
6. **Nice to have:** restyle the admin to match the storefront (planned with Phase 2).

## Prompt to start the next session
> Read `CLAUDE.md` and `docs/HANDOVER.md`, then check the open items with me before changing anything.
