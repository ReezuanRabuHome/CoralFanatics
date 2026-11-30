# Coral Fanatics

Premium custom e-commerce website for Coral Fanatics, a marine reef aquarium shop in Singapore.

**Current stage: Phase 1 — visual prototype (design approval gate).**
The storefront and admin screens use the real logo, the approved design tokens, clearly
labelled photo placeholders and invented SAMPLE data. There is no database, authentication
or payment yet. Those start in Phase 2 after the prototype is approved.

- Planning and design documents: [`docs/planning/`](docs/planning/README.md)
- Open business questions and the placeholders standing in for them: [`docs/planning/placeholders.md`](docs/planning/placeholders.md)
- Brand source files: [`assets/brand/`](assets/README.md)

## Run locally

Requires Node.js 22+.

```bash
npm install
npm run dev        # http://localhost:3000
npm run build && npm start   # production build
npm run typecheck
```

## Private preview

The Cloudflare preview shows the owner-approved Phase 1 design and is frozen at that commit
(`6220c0c`, tag `phase1-approved`) until the Phase 7 staging server. The static export that built it
is retired on the work branch, because the app now needs a server. Setup notes:
[`docs/planning/preview-deploy.md`](docs/planning/preview-deploy.md).

## Checking the shopper journeys

`tests/e2e/consumer-journeys.cjs` walks the site as a shopper would (browse, filter, add to bag,
stock limits, checkout validation, the HitPay hand-off with its 15-minute hold, confirmation, order
lookup, search, 404s, each rev 4 motion and its reduced-motion version) on phone and desktop, and
fails on any JavaScript error. Pure helpers have unit tests: `npm test`.

```bash
npm run build && npm start                                      # terminal 1
BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs   # terminal 2 (needs Playwright + Chromium)
```

## Prototype pages

| Storefront | Admin |
|---|---|
| `/` homepage | `/admin` overview |
| `/corals/sps` (also `lps`, `mushrooms`) listing with filters | `/admin/livestock` specimen board + new-specimen flow |
| `/corals/sps/fox-flame-acropora/cf-sps-0142` coral specimen | `/admin/orders/CF-10042` order detail |
| `/marine-life/fish/ocellaris-clownfish` fish | |
| `/equipment/reef-salt-mix` dry goods with variants | |
| `/new-arrivals`, `/search`, `/our-story`, `/policies/*` | `/admin/orders` list |
| `/checkout` → `/checkout/confirmation` (simulated HitPay hand-off with the 15-minute hold), `/order-lookup` | Other admin sections: "built in Phase 2" pages |

## Where things live

```
src/app/(store)/       storefront routes
src/app/admin/         admin routes (no auth in the prototype)
src/app/globals.css    design-system tokens (Deliverable 2)
src/components/        shared UI
src/config/placeholders.ts   every placeholder business fact, in one file
src/data/sample.ts     SAMPLE data, replaced by database modules in Phase 2
```
