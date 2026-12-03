# Overnight report: Phases 3 Part 2 to 8

Written 1–2 Dec 2026 at the end of the autonomous run ("continue the next steps and phases without having to ask me"). Everything below is on the branch `claude/magical-mayer-s0l9n4`. CI is green on both browser engines (Chromium and WebKit) and on the Docker image build. Nothing was deployed and no account was created or bought.

## What was built

| Phase | What it is | Where to look |
|---|---|---|
| 3 Part 2 | Counted products (equipment, additives, food): editor with sizes, brands, stock adjust/count/receive, history, unique fish and inverts | Admin → Products, Inventory |
| 4 | The shop reads the database: corals, products, bag, home, new arrivals, search, SEO, live coral status | the storefront |
| 5 | Real checkout through HitPay: server prices, 15-minute holds, the signed webhook, return/confirmation/lookup pages, the worker (hold expiry, emails) | `/checkout`, `src/modules/checkout`, `payments`, `worker` |
| 6 | Operations: Orders (fulfil, cancel, refund, needs review, packing slip), Customers with PDPA export and anonymise, Reports, the real Overview, Settings, audit log, System page | Admin → Orders, Customers, Reports, Settings |
| 7 prep | Go-live files: Docker images, compose with split settings files, Caddy behind Cloudflare, encrypted backups and restore, `/api/health`, secrets scan, R2 photo storage | `deploy/`, `Dockerfile`, `deploy/README.md` |
| 8 | CSV import for dry goods, the training guide, the admin Help page, runbooks, the launch checklist | Admin → Products → Import, Admin → Help, `docs/runbooks/`, `docs/launch-checklist.md` |
| Launch fixes | From the final reviews and a whole-app security review: base product groups for a fresh shop, hold and sign-in limits, Staff price rules, R2 failure paths, runbook corrections | `docs/HANDOVER.md` (security findings list) |

Note (3 Dec): the CSV import in Phase 8 was removed on the owner's decision; items are added in the admin (`docs/adding-items/`).

How each piece was checked: every task had a written brief, an implementer, an independent reviewer and a fix round, and each phase then had a whole-phase review on the strongest model and one fix wave. A separate security review covered the whole app (sign-in, roles, webhook, uploads, rate limits): it found **no Critical or High issues**, and its two Medium findings are fixed.

Final numbers: about 489 unit tests, about 560 integration tests (real PostgreSQL, also run once with the database in Singapore time), and the browser journeys on Chromium and WebKit: consumer 56, checkout 16, admin 38, livestock 22, products 23, orders 13. A backup and restore was run for real (35 tables matched).

## What needs the owner

1. **Look at the design changes** in `docs/design-issues-for-review.md`. Every visible change I made without you is listed there, numbered, by section (Admin, Storefront, Checkout, Orders, Customers, Reports, Overview and settings, Products import, Launch fixes). Seven items are marked "Owner to confirm". The ones that change how the shop works:
   - **Staff and new items** (Launch fixes 5): with the default switches, Staff can prepare a new coral or product, price included, but its first publish needs **Change prices**. So the Owner publishes, or turns that switch on for Staff.
   - **Two unpaid orders at a time** per visitor and per email (Launch fixes 1).
   - **Sign-in pauses** after 10 wrong tries on one account in 15 minutes, and every Owner gets an email (Launch fixes 3). Someone who knows an admin's email can use this to keep that account out; the incident runbook explains how to get back in.
   - **What Anonymise keeps** (Customers 13): order notes, staff-typed notes in history, the IP in the order-placed audit row, refused-webhook fragments for 30 days.
   - **Fully refunded orders still count as orders** in Sales and in a customer's order count (Reports 11).
   - **HitPay's page closes 2 minutes before the hold ends** (Checkout 25), so a shopper can't start paying in the last moments.
2. **Staff two-factor**: whether Staff must use an authenticator app. Recommended, because a Staff password alone opens customer names, phones and addresses.
3. **Open business facts** in `docs/planning/placeholders.md`: address, hours, fees, policies, the shop's email (Q15) and the rest. These are needed before launch.
4. **Accounts, all in the shop's name**: DigitalOcean, Cloudflare (DNS, R2, Access), HitPay (sandbox, then live), Resend, the GitHub organisation, the domain. Running cost is about S$20 a month (Deliverable 9).

## What needs the developer

Follow `docs/launch-checklist.md` from the top. It has 47 items marked *Needs the developer*, grouped by stage: before staging, staging, before launch, launch day, first week. Each has its exact steps or a runbook link. The ones most likely to bite:

- **First deploy order**: deploy runbook steps 1–8, including step 5b `dc run --rm worker npm run catalogue:base`. A fresh database has no product groups and the admin can't create top-level ones. Leave ports 80 and 443 open until DNS is proxied and Caddy has its certificate, then close them to Cloudflare's ranges with the DigitalOcean Cloud Firewall (ufw doesn't filter Docker's ports).
- **Cloudflare SSL/TLS: Full (strict)**, "Always Use HTTPS" off. Otherwise you get a redirect loop.
- **Build images with `--platform linux/amd64`** if you build on an Apple Silicon Mac.
- **Every release**: check out the release's commit on the server too, and compare the settings files with their `.example` files (routine deploy runbook).
- **HitPay**: register the webhook for both the completed and the failed events, and check the signature scheme, the `fees` field and the anonymise field list against a real sandbox webhook.
- **`SITE_INDEXABLE=true`** as a build argument on every production build from launch onwards, plus the runtime value.
- **The visual look check** (`MODE=compare node tests/e2e/visual-baseline.cjs`) differs on 20 of 20 pages in the build container, identically on unchanged code (font rendering). Re-run it, or retake the baseline, on your machine.
- **Not verified here, check on staging**: real HitPay, Resend, R2 and Cloudflare behaviour. The Cloudflare dashboard menu paths in the runbooks were written from knowledge.

## Every decision and every deferred item

`docs/overnight-decisions.md` lists all of them, phase by phase. These are copied from the working ledgers, which are deleted when each phase finishes:

- **127 decisions** I made on your behalf, each with what it costs if it was the wrong call;
- **114 small findings** I chose not to fix, each one judged by a reviewer as safe to leave.

The decisions with the most effect, if you only read a few:

1. **Bag clearing.** The bag is cleared when payment is confirmed, not when the order is placed. A shopper who backs out of HitPay keeps their bag.
2. **Payment window.** HitPay's own payment page expires before the hold ends, by 2 minutes or a quarter of the hold, whichever is less. So a payment can't arrive after the items were released, except through HitPay's late webhooks. Those are handled as "Needs review" with an email to the shop.
3. **Cancelling paid orders.** Only the Owner can cancel a paid order. A coral or a counted item that has already left the shop never goes back on sale unless the Owner says so in the dialog.
4. **Refund tracking.** A paid order cancelled with money still to return is flagged "Cancelled after payment: refund to record" until the refund is recorded.
5. **Staff visibility.** Staff see the delivery address on orders and packing slips, because they fulfil them. Email, saved addresses and Total spent stay hidden from Staff.
6. **Livestock report.** It covers all unique livestock (corals, fish, inverts) with a breakdown by section, not corals only.
7. **Photo storage.** The R2 photo driver is built but switched off: `MEDIA_DRIVER=local` stays the default until the real bucket is checked.
8. **Container settings.** Each container gets only its own settings: the app and worker, the database, and the host-only backup settings.
9. **Server time zone.** Several database writes used the server's local time. They now always use UTC, so the shop works the same if the server is ever set to Singapore time. This was found by running the tests in Singapore time.

## Where everything is

- `docs/HANDOVER.md`: current status, open items, launch gates, the security findings list.
- `docs/launch-checklist.md`: the go-live list.
- `docs/runbooks/`: deploy, rollback, restore, key rotation, incident, HitPay webhook down, disk or memory alert, staff on/offboarding.
- `docs/guide/`: the training guide for staff and the owner (also in Admin → Help).
- `docs/design-issues-for-review.md`: every visible change, for the owner.
- `docs/overnight-decisions.md`: every decision and deferred item from this run.
- Screenshots: `docs/design/phase5/`, `docs/design/phase6/` (desktop, iPad, phone).
