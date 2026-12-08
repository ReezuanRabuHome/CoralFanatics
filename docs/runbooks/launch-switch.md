# Launch switch: the pre-launch site becomes the live shop

## When to use this

Once, on launch day. The shop runs on **one droplet** (decided by the developer, 7 Dec 2026, to keep the cost to the one server already planned): first as the pre-launch site at `staging.coralfanatics.com.sg` (behind Cloudflare Access, kept out of search engines, HitPay **sandbox**), then, with the same server, database, photo bucket and data, as the live shop at `coralfanatics.com.sg`.

The owner enters the real corals and products (Photo inbox, New coral, New product) on the pre-launch site, so the switch **keeps** the catalogue, photos, outlets, staff accounts, settings and audit log, and removes only the test activity: orders, their lines, payments and webhook rows, holds, carts, customers and their addresses, and the order emails. What test orders did to corals and stock is put back.

The first deploy (the pre-launch site) is [deploy](deploy.md), "First deploy". Cloudflare's clicks are in the [Cloudflare setup sheet](cloudflare-setup.md). The checklist of everything that must be true before real orders is [`docs/launch-checklist.md`](../launch-checklist.md).

## What changes at launch, and only this

| Where | Before launch | From launch day |
|---|---|---|
| `deploy/.env` `CF_SITE_HOST` | `staging.coralfanatics.com.sg` | `coralfanatics.com.sg` |
| `deploy/.env` `CF_REDIRECT_HOSTS` | empty | `www.coralfanatics.com.sg` |
| `deploy/.env` `CF_IMAGE_TAG` | the pre-launch build | the launch build (below) |
| `BETTER_AUTH_URL` (the app and the worker) | `https://staging.coralfanatics.com.sg` | `https://coralfanatics.com.sg`. Nothing to edit: compose sets it from `CF_SITE_HOST` |
| `deploy/.env.production` `HITPAY_API_BASE` | `https://api.sandbox.hit-pay.com` | `https://api.hit-pay.com` |
| `deploy/.env.production` `HITPAY_API_KEY`, `HITPAY_WEBHOOK_SALT` | the sandbox key, the sandbox endpoint's salt | the live key, the live endpoint's salt |
| `deploy/.env.production` `SITE_INDEXABLE` | `false` | `true`, **and** the app image built with `--build-arg SITE_INDEXABLE=true` |
| `deploy/.env.production` `CF_ANALYTICS_TOKEN` (optional) | unset | the token, **and** the app image built with `--build-arg CF_ANALYTICS_TOKEN=<token>` |
| Cloudflare DNS | `staging` A → `<DROPLET_IP>`; apex and `www` on the frozen preview Worker | apex and `www` A → `<DROPLET_IP>`, proxied; `staging` removed |
| Cloudflare Access | on the whole staging site; on the preview (apex) | off the apex; staging's applications removed; `/admin*` only if the owner wants it |

Everything else stays: `BETTER_AUTH_SECRET` (changing it would make every staff member's two-factor unreadable: [key rotation](key-rotation.md)), the database password, the R2 photo bucket and its token, the backup settings, Resend. They were made fresh on this server at the first deploy and have only ever been on it. `siteUrl` in `src/config/placeholders.ts` is already `https://coralfanatics.com.sg` (the canonical links and sitemap use it, on the pre-launch site too, where nothing is indexed).

## Before the day

- The launch checklist, sections 1 to 3, is done, including a restore tested within the last 7 days ([restore](restore.md)).
- **The launch images,** built as [deploy](deploy.md), "Build the images", from the launch commit, with the build arguments: `docker build --platform linux/amd64 --target app --build-arg SITE_INDEXABLE=true [--build-arg CF_ANALYTICS_TOKEN=<token>] -t coralfanatics-app:<tag> .` and the worker image as usual. Copy both to the server (`docker save … | ssh <server> docker load`). The launch commit must include `npm run launch:clear-test-orders` (7 Dec 2026 or later).
- **Live HitPay,** with the owner: in the live HitPay dashboard, **Developers > API Keys** (the live key) and **Developers > Webhook Endpoints**: add `https://coralfanatics.com.sg/api/webhooks/hitpay`, subscribed to the completed and the failed payment events, then click the endpoint and copy **its** salt with the copy button. **Which salt:** the one on the webhook endpoint's own page (**Developers > Webhook Endpoints** > click the endpoint), **not** the salt on the **API Keys** page. The API Keys salt is for HitPay's older webhooks, and the dashboard's wording there ("the salt to verify webhook signatures") makes it easy to pick by mistake. With the wrong one, every payment stays unpaid and `dc logs app` shows `refused a webhook with a bad signature`. Keep both in the password manager until step 6; never in chat or email. (The apex address may not resolve to the droplet until step 7; if HitPay refuses to add the endpoint before then, add it right after step 7 and fill the salt then.)
- **Payment methods,** the owner's decision: in the live dashboard, **Settings > Payment Methods**, switch on PayNow, cards, and Atome if wanted. The shop's code needs no change: it doesn't name methods, so HitPay's page shows every method switched on. Atome needs Atome's approval (allow some days) and costs the shop more per order than PayNow; check HitPay's current fees first. If Atome is on, the checkout's line "Pay securely with PayNow or card on HitPay" (`src/app/(store)/checkout/CheckoutForm.tsx`) and the refunds line in the policies should name it: a small code change in the launch commit.
- **Test memberships.** The clear keeps every membership (members are real customers, entered on the pre-launch site with their codes), so a membership made there only to try the feature (a code such as `TEST01`) would still give its discount on the live shop. With the owner, in **Customers > Members**, open each test membership, **End now** (reason: "Test membership"), then, as the Owner, **Remove details**. The step 5 dry run lists every membership so you can check none is left.
- The owner knows the admin is closed for about half an hour, and that every test order goes. Any test order they want to keep a note of, they write down now.
- A copy of the current `deploy/.env` and `deploy/.env.production` (the pre-launch ones) is in the password manager: they are the rollback.
- In Cloudflare, export the DNS zone (**DNS > Records > Import and Export > Export**) and keep the file: the DNS rollback.

## On the day

At a quiet time. On the server, as in every runbook:

```bash
cd /opt/coralfanatics
alias dc='docker compose -f deploy/docker-compose.prod.yml'
```

1. **Back up:**
   ```bash
   sudo deploy/backup.sh
   ```
   It must end with `done`. This backup is the only way back to the test orders.
2. **The launch version's files and images,** as [deploy](deploy.md), routine deploy steps 2 to 5: check the images print `amd64`, note the tag now running, `git fetch && git checkout <launch tag>`, compare the settings names with the templates (the `diff` loop) and add any new setting, validate the `Caddyfile`, and set `CF_IMAGE_TAG=<launch tag>` in `deploy/.env`. Leave `CF_SITE_HOST` on the staging address for now.
3. **Close the pre-launch site,** so no new test order arrives while clearing (the database and Caddy keep running):
   ```bash
   dc stop app worker
   ```
4. **Migrations:**
   ```bash
   dc run --rm worker npx prisma migrate deploy
   ```
5. **Clear the test orders.** First the dry run, which changes nothing:
   ```bash
   dc run --rm worker npm run launch:clear-test-orders
   ```
   Read what it prints:
   - **Would remove:** every order (with its number), its lines, payments, webhook rows, holds, history, notes, emails, and every customer, address and cart. Before launch, customers only come from checkout, so all of them are test customers.
   - **Would put back:** each coral a test order held or sold goes back to **Available**; each stock row gets back what test orders sold (`+2 on the shelf`) and releases what they held.
   - **Count again by hand:** a size that was counted after a test sale isn't changed (the count already says what is on the shelf). Count it again in the admin after launch.
   - **Marked lost when a test order was cancelled:** left as they are. If the coral is fine, the Owner opens it and uses **Undo**.
   - **Kept:** the products, corals, photos, outlets, staff accounts, memberships and audit log, with their counts. They must match what the owner entered.
   - **Memberships kept:** each membership by code, name and days, with `ended` after one that has been ended. The script never deletes a membership. If a test membership (one made only to try the feature) is listed without `ended`, stop here: `dc up -d app worker`, end it and remove its details as in "Before the day", then start again from step 3.

   If it says **Refused**, nothing has changed: read the reason. It refuses while `HITPAY_API_BASE` is HitPay's live service (do step 5 before step 6, never after) and when any order has a payment on live HitPay (that would be a real order). Stop and call the developer.

   Then, if the dry run looks right:
   ```bash
   dc run --rm worker npm run launch:clear-test-orders -- --confirm --i-understand-these-are-test-orders
   ```
   It ends `Test orders cleared.` and prints the same lists. It is one transaction: if it fails, nothing changed. Every coral and stock row it puts back gets a movement in its history ("Test order cleared at launch") and an audit row, plus one audit row for the whole clear (`launch.test_orders_cleared`); the test sales stay in the history above them. The next order number carries on from the test orders (it prints it); where real numbering starts is the owner's answer to `docs/planning/placeholders.md` Q13.

   The second flag is required because the script can't prove an order is a test: it recognises a payment on HitPay's live service by its checkout address, which is checked against the sandbox and the test fake but not yet against a real live payment.
6. **The live settings.** In `deploy/.env`:
   ```
   CF_SITE_HOST=coralfanatics.com.sg
   CF_REDIRECT_HOSTS=www.coralfanatics.com.sg
   ```
   In `deploy/.env.production`: `HITPAY_API_BASE=https://api.hit-pay.com`, the live `HITPAY_API_KEY`, the live endpoint's `HITPAY_WEBHOOK_SALT`, `SITE_INDEXABLE=true`, and `CF_ANALYTICS_TOKEN=<token>` if the owner wants Web Analytics (the same token the image was built with). Save both files' new versions in the password manager.
7. **Cloudflare**, in this order ([Cloudflare setup](cloudflare-setup.md), section 2, "The shop (Launch)"):
   1. **Workers & Pages** > `coralfanatics` > **Settings > Domains & Routes**: remove the custom domain `coralfanatics.com.sg` (and `www` if there).
   2. **Zero Trust > Access > Applications** > "Coral Fanatics preview": remove `coralfanatics.com.sg` and `www.coralfanatics.com.sg` (or delete the application). Skipped, every shopper gets the PIN page.
   3. **DNS > Records:** delete the old `www` CNAME and any old apex `A` record (`101.100.211.41`), then add `A @ → <DROPLET_IP>` and `A www → <DROPLET_IP>`, both **Proxied**, TTL Auto. No AAAA. Keep every mail record exactly as it is.
8. **Start the live shop:**
   ```bash
   dc up -d
   ```
   Compose recreates Caddy, the app and the worker, because their settings changed. Caddy asks Let's Encrypt for the `coralfanatics.com.sg` and `www` certificates on start (through Cloudflare, as for staging); until it has them, Cloudflare answers `526` for a minute. Then sign everyone out of the pre-launch site's sessions (everyone signs in again at the new address anyway; two-factor is untouched):
   ```bash
   dc exec db psql -U coralfanatics -d coralfanatics -c 'DELETE FROM "Session"'
   ```
9. **Check** (from your own computer, not the droplet):
   ```bash
   curl -fsS https://coralfanatics.com.sg/api/health                                    # {"db":"ok","outbox":0,"worker":"ok"} ("unknown" for the first minute)
   curl -sSI https://www.coralfanatics.com.sg/ | grep -iE '^(HTTP|location)'             # 301, location: https://coralfanatics.com.sg/
   curl -sSI http://coralfanatics.com.sg/ | grep -iE '^(HTTP|location)'                  # 308, location: https://coralfanatics.com.sg/
   curl -sSI https://coralfanatics.com.sg/ | grep -i robots                               # nothing: no "noindex" any more
   curl -fsS https://coralfanatics.com.sg/robots.txt                                      # allows the shop, names the sitemap
   ```
   On the server: `dc ps` shows `app` healthy; `dc exec app printenv BETTER_AUTH_URL` prints `https://coralfanatics.com.sg`; `dc logs worker | grep '\[worker\] started' | tail -n 1` ends `email transport resend`. In a private window, the shop opens with no sign-in page. In the admin (sign in at the new address): **Settings > Payments** shows "Live" and both keys "Set ✓"; **Orders** is empty; **System** is healthy. Then the [Cloudflare setup](cloudflare-setup.md) section 9 checks with the live address, including the visitor's address check (deploy, first deploy step 8).
10. **The first live payments, one per method** (the sandbox only offered PayNow, so cards and Atome are first tried here). With the owner, buy the cheapest published item:
    1. once with **PayNow**;
    2. once with a real **card**;
    3. once with **Atome**, if it is switched on. If you can, use an Atome account that has never been used, and time the sign-up: items are held for `HOLD_MINUTES` (15) and HitPay's page closes when the hold ends. If a first-time sign-up can't finish in time, raise `HOLD_MINUTES` in `deploy/.env.production` (20 to 30) and `dc up -d app worker`.

    Each must show **paid** on the confirmation page within seconds, and in **Orders**, with the confirmation and the shop's new-order emails sent. Then refund each in HitPay's dashboard and use **Record refund** on each order. If one stays unpaid: `dc logs --since 15m app 2>&1 | grep -i '\[webhook\]'`; `refused a webhook with a bad signature` means the live salt is the API Keys one, not the endpoint's (see "Before the day"). This is the launch checklist's "A live test payment and refund".

## After the switch, the same day

- Cloudflare: delete the `staging` A record, and the four staging Access applications (`Coral Fanatics staging`, `Staging health check (open)`, `Staging HitPay webhook (open)`, `Staging certificate check (open)`). Add the `/admin*` Access application only if the owner wants it ([Cloudflare setup](cloudflare-setup.md), section 5).
- HitPay sandbox dashboard: delete the webhook endpoint for `staging.coralfanatics.com.sg`, so a sandbox event can never reach the live shop.
- The uptime monitor: change its address to `https://coralfanatics.com.sg/api/health`.
- Staff: anyone who counted stock should look at the "Count again by hand" list from step 5; the Owner looks at the "marked lost" list.
- `docs/HANDOVER.md`: note the launch date, tag and that the switch is done.

## If it goes wrong

- **Refused in step 5:** nothing has changed. If it names live HitPay in `HITPAY_API_BASE`, `deploy/.env.production` was changed too early: put the sandbox lines back, run step 5, then step 6. If it names an order with a live payment, stop: that order is real.
- **Step 5 failed with an error:** nothing has changed (one transaction). Make sure `dc ps` shows `app` and `worker` stopped, and run it again. A second error: call the developer with the message.
- **`526` for more than a few minutes, or "too many redirects":** [Cloudflare setup](cloudflare-setup.md), "If it goes wrong". `dc logs caddy | grep -i certificate` says what Let's Encrypt answered.
- **The shop asks for a PIN:** the preview's Access application still lists the apex (step 7.2).
- **Back out, before any real order:** put the pre-launch `deploy/.env` and `deploy/.env.production` back from the password manager, set the apex and `www` DNS records back from the export (or re-add the Worker's custom domain and the preview's Access), put the `staging` record back if you deleted it, then `dc up -d`. The pre-launch site comes back on its old address with the catalogue as it is now and no test orders. The test orders themselves only come back by restoring step 1's backup ([restore](restore.md)); nobody needs them.
- **After real orders:** never restore the pre-launch backup over the live database. Fix forward, or roll back the image only ([rollback](rollback.md)).
