# Coral Fanatics: notes for Claude Code

Premium custom e-commerce site for **Coral Fanatics**, a marine reef aquarium shop in Singapore (`coralfanatics.com.sg`).
The developer works with Claude Code; the shop owner is the client. **Read `docs/HANDOVER.md` first** for current status, open items and next steps.

## Current stage
**Phase 1: visual prototype** (storefront + admin screens, sample data, no database/auth/payments).
Phase 2 (PostgreSQL + Prisma, Better Auth, real admin) starts only after the owner signs off the design.
Do not start full implementation without the developer's explicit go-ahead.

## Commands
```bash
npm run dev              # local dev, http://localhost:3000
npm run build && npm start
npm run typecheck
npm run build:preview    # static export to out/ (Cloudflare preview); pre-generates WebP photo sizes
BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs   # 18 shopper checks, needs Playwright
node scripts/serve-static.mjs out 4000   # serve out/ like Cloudflare (404.html with status 404)
BASE_URL=http://localhost:3000 OUT=docs/design/rev4 node tests/e2e/screenshots.cjs   # key pages, desktop + phone
```
Run the journey checks after any storefront change, against both `npm start` and a static server on `out/`.

## Where things live
- `docs/planning/`: the 10 approved planning deliverables, plus `placeholders.md` (open business questions), `domain-and-dns.md`, `preview-deploy.md`, `photography-spec.md`
- `src/app/(store)/`: storefront. `src/app/admin/`: admin prototype
- `src/config/placeholders.ts`: **every unconfirmed business fact lives here only** (address, hours, fees, policies, siteUrl)
- `src/data/sample.ts`: SAMPLE products/specimens/orders (replaced by DB modules in Phase 2)
- `src/lib/motion.ts` + `src/components/motion/`, `src/components/home/`: scroll-driven motion (`--p` CSS variable)
- `src/app/globals.css`: design tokens (design system rev 2 + rev 3 motion)
- `public/photos/`: web copies of real shop photos. Originals in `assets/photography/`, logo in `assets/brand/`

## Rules that matter
- **Real photography only** for stock and shop. Never AI-generated or stock images for corals/livestock. Missing photos use `PhotoPlaceholder`. Never alter photo colour (resize/encode only).
- **Money is integer cents (SGD).** Prices are server-authoritative in production.
- **Unique specimens** (`CF-SPS-0142` etc.) must never be sold twice. See Deliverable 8 for the reservation/transaction design.
- **Payments:** HitPay hosted checkout. Only the verified webhook marks an order paid.
- **Design:** restrained, Apple-level polish without copying Apple: Inter only, white/mist surfaces, deep ocean for cinematic sections, no badges or decoration for its own sake, plain concrete copy (avoid AI-sounding triplets). Gold only in the logo.
- **Motion:** scroll-driven set pieces animate only transform/opacity/clip-path, and must be disabled under `prefers-reduced-motion`.
- **Placeholders** must stay identifiable (prototype badge, "to be confirmed" copy, `placeholders.md`).
- **Low running cost:** no new paid services without explaining the recurring cost (target about S$20–25/month infra).
- **Shop ownership:** all accounts (domain, Cloudflare, hosting, HitPay) belong to the shop, not the developer.
- The stack is agreed (Next.js App Router, TypeScript, Tailwind v4, shadcn/ui from Phase 2, PostgreSQL, Prisma, Better Auth, Cloudflare R2, HitPay, Docker Compose, Caddy, DigitalOcean SGP1). Don't change it silently.
