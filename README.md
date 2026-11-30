# Coral Fanatics

Premium custom e-commerce website for Coral Fanatics, a marine reef aquarium shop in Singapore.

**Current stage: Phase 2 — foundations.** The owner approved the Phase 1 design (30 Nov 2026).
The app now has a PostgreSQL database with the agreed data model, invite-only staff logins with
two-factor login and roles enforced on the server, and the admin in the storefront's Deep sea look.
Phase 3 Part 1 adds the coral catalogue in the admin (categories with ID codes, species, the livestock board, photos, statuses).
The storefront still shows SAMPLE data (it moves to the database in Phase 4); payments come in Phase 5.

- Planning and design documents: [`docs/planning/`](docs/planning/README.md)
- Open business questions and the placeholders standing in for them: [`docs/planning/placeholders.md`](docs/planning/placeholders.md)
- Brand source files: [`assets/brand/`](assets/README.md)

## Run locally

Requires Node.js 22.18+ and Docker (for the local database).

```bash
docker compose up -d               # PostgreSQL 17 with coralfanatics and coralfanatics_test databases
cp .env.example .env               # then set BETTER_AUTH_SECRET to 32+ random characters
npm install                        # also generates the Prisma client
npm run db:migrate                 # apply migrations to the dev database
npm run db:seed                    # load clearly labelled TEST data
npm run admin:create-owner -- --email you@example.com   # prints a one-time Owner invite link
npm run dev                        # http://localhost:3000 (admin at /admin)
```

Checks: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test` (unit),
`npm run test:integration` (needs the database; uses `DATABASE_URL_TEST`). CI runs all of these
plus the shopper and admin journeys on every push (`.github/workflows/ci.yml`).
Decisions are recorded in [`docs/adr/`](docs/adr/).

## Private preview

The Cloudflare preview shows the owner-approved Phase 1 design and is frozen at that commit
(`6220c0c`, tag `Phase1-Approved`) until the Phase 7 staging server. The static export that built it
is retired on the work branch, because the app now needs a server. Setup notes:
[`docs/planning/preview-deploy.md`](docs/planning/preview-deploy.md).

## Checking the journeys

`tests/e2e/consumer-journeys.cjs` walks the site as a shopper would (browse, filter, add to bag,
stock limits, checkout validation, the HitPay hand-off with its 15-minute hold, confirmation, order
lookup, search, 404s, each rev 4 motion and its reduced-motion version) on phone and desktop, and
fails on any JavaScript error. Pure helpers have unit tests: `npm test`.

`tests/e2e/admin-journeys.cjs` does the same for staff: sign-in, two-factor setup and backup codes,
invites, reset links, the login limit, role changes in the audit log, disabling a user, and what each
role can and can't open. `livestock-journeys.cjs` (corals) and `products-journeys.cjs` (counted
products, brands, stock) run on iPad and phone sizes. They need the TEST database prepared first.

```bash
DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup                     # re-run before each admin run
npm run build && DATABASE_URL=$DATABASE_URL_TEST npm start            # terminal 1
BASE_URL=http://localhost:3000 node tests/e2e/consumer-journeys.cjs   # terminal 2 (needs Playwright + Chromium)
BASE_URL=http://localhost:3000 node tests/e2e/admin-journeys.cjs
BASE_URL=http://localhost:3000 node tests/e2e/livestock-journeys.cjs
BASE_URL=http://localhost:3000 node tests/e2e/products-journeys.cjs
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
| `/checkout` → `/checkout/confirmation` (simulated HitPay hand-off with the 15-minute hold), `/order-lookup` | `/admin/users` Users & roles (working) |
| | `/admin/sign-in`, two-factor, invite and reset pages (working) |
| | `/admin/livestock` board, `/admin/livestock/new`, `/admin/livestock/CF-SPS-0142` (working) |
| | `/admin/species`, `/admin/categories` (working) |
| | Other sections: prototype pages marked with the phase that builds them |

## Where things live

```
src/app/(store)/       storefront routes
src/app/admin/(auth)/  sign-in, two-factor, invite and reset pages
src/app/admin/(app)/   signed-in admin (every page checks its permission)
src/modules/           auth (Better Auth, permissions, limiter, session guards), users, audit
prisma/                schema, migrations (incl. raw-SQL integrity rules), TEST seed
src/app/globals.css    design-system tokens (Deliverable 2)
src/components/        shared UI
src/config/placeholders.ts   every placeholder business fact, in one file
src/data/sample.ts     SAMPLE data the storefront still reads (database from Phase 4)
```
