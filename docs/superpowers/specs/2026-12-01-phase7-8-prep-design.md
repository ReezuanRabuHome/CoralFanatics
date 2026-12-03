# Phase 7 preparation and Phase 8: go-live files, runbooks, CSV import, training guide

**Status:** written 1 Dec 2026 while the developer was asleep ("continue … without having to ask me"). Every decision is my call. No account is created, nothing is bought and nothing is deployed: those steps need the shop's own accounts (CLAUDE.md: "all accounts belong to the shop") and carry running costs, so they're listed for the developer and owner instead.

**Roadmap:** Deliverable 10, Phases 7 and 8. Hosting plan: Deliverable 9 (DigitalOcean SGP1 droplet, Docker Compose, Caddy, Cloudflare in front, R2 for photos and backups). The cost target is about S$20–25 a month.

## What can be built and tested here

1. **Production containers.**
   - A multi-stage `Dockerfile`: Next.js standalone output, a non-root user, and no source maps (already enforced by `check:security`).
   - `deploy/docker-compose.prod.yml` with these services:
     - `app` (Next.js);
     - `worker` (the Phase 5 worker);
     - `db` (PostgreSQL 17, data on a named volume, not exposed to the internet);
     - `caddy` (TLS and reverse proxy, with the security headers already sent by the app).
   - `deploy/Caddyfile`. It sends `/admin` through Cloudflare Access in production, as a header check that is documented but not enforced.
   - `deploy/.env.production.example`, listing every variable with no values.
2. **Photos on Cloudflare R2.**
   - `src/modules/media/r2-storage.ts` implements the existing `MediaStorage` interface (`put`, `get`, `delete`) over R2's S3-compatible API.
   - It uses `aws4fetch` (MIT, about 5 kB, no running cost) for SigV4 signing, instead of the large AWS SDK.
   - `MEDIA_DRIVER=local|r2` selects the driver. Local stays the default.
   - It is tested against the AWS SigV4 published test vectors, and against an in-process fake S3 server. A real-bucket check is in the go-live checklist.
3. **Backups.**
   - `deploy/backup.sh`: a nightly `pg_dump -Fc`, encrypted with `age` to a public key whose private half the owner keeps offline, then uploaded to an R2 bucket with object lock or lifecycle rules (30 daily, 12 monthly).
   - `deploy/restore.sh`: download, decrypt, then `pg_restore` into a scratch database, with a row-count sanity report.
   - Both are tested locally against the dev database, with a local folder standing in for R2.
   - The first real restore test is a launch checklist item (Deliverable 10).
4. **Health and monitoring hooks.**
   - `GET /api/health` reports the database and outbox backlog with no secrets. The response is plain, so an uptime monitor (UptimeRobot free tier, or Cloudflare Health Checks) can watch it.
   - The System page (Phase 6) shows the same.
   - Error tracking stays log-based (Docker log rotation set in compose). Adding a paid tracker is the developer's choice, cost explained.
5. **Security checks that run here.**
   - `npm audit --omit=dev` must have no high or critical findings that apply to the app (the Prisma tooling advisories are dev-time only and noted).
   - A secrets scan of git history using a small built-in script (`scripts/scan-secrets.mjs`, pattern-based, run in CI); `gitleaks` itself isn't installed here.
   - The header check already in the journeys.
   - A review pass over auth, RBAC, webhooks, uploads and rate limits, with findings fixed or listed.
6. **Runbooks** (`docs/runbooks/`): first deploy; routine deploy; rollback; backup restore; key rotation (HitPay, Resend, Better Auth secret, R2); incident response; "HitPay webhook down"; "Disk or memory alert"; and onboarding or offboarding a staff member.
7. **The launch checklist** (`docs/launch-checklist.md`): Deliverable 10's list, with each item marked "ready in code" or "needs the owner or developer", and the exact steps.

## Phase 8 items buildable here

8. **CSV import for dry goods** (Owner and Developer: `catalog.edit` plus `catalog.price`). Removed on 3 Dec on the owner's decision (items are added in the admin, on a computer or phone); kept here as history.
   - **Admin → Products → Import:** upload a CSV, then see a preview table with each row's outcome (new product, new size or error with the reason). Nothing is written until **Import** is pressed.
   - Products are created as drafts, with opening stock as RECEIVED "Opening stock". The whole import happens in one transaction, or not at all.
   - **Columns:** `category path` ("Equipment › Pumps"), `name`, `brand`, `size`, `sku` (optional, otherwise suggested), `price`, `compare at` (optional), `stock`, `low stock at`, `description`, `livestock` (yes/no).
   - A downloadable template CSV is provided.
   - **Limits:** up to 2,000 rows; UTF-8 with or without BOM; Excel-style quoting.
   - The CSV parser is written in-house (no new dependency) and unit tested on quoting edge cases.
9. **Training guide** (`docs/guide/`, also published as a page in the admin under "Help"):
   - **Daily:** adding a coral; marking sold in store; preparing and handing over orders; counting and receiving stock; exporting a sheet for the tank count or the till.
   - **Owner:** users and roles; Staff permissions; refunds; reports; PDPA requests; "what to do if something looks wrong".
   - It uses the screenshots taken in each phase.
   - The 5-minute screen recordings are produced from the journey recordings where they exist. The live training sessions are for the developer.

## Needs the developer or owner (listed, not done)

- **Accounts, all owned by the shop:** DigitalOcean, Cloudflare (DNS, R2, Access), HitPay (sandbox, then live), Resend (or SMTP), GitHub organisation, the domain registrar.
- **Running costs** (from Deliverable 9): droplet about US$12/month, R2 free tier (10 GB), Resend free tier, Cloudflare free plan. That is about S$20 a month in total.
- Real store details, fees, policies and photos (Phase 0 inputs; `docs/planning/placeholders.md`).
- The live HitPay webhook registration, a live test payment and refund, and the Resend domain records (SPF, DKIM, DMARC).
- The first restore test, the uptime alerts reaching the owner and developer, Lighthouse on the live server, ZAP, and a k6 load test against staging.
