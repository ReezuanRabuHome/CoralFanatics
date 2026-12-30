# Going live on the same server with a fresh database

**Where it stands (30 Dec 2026):** A to E done, live HitPay's settings in place. Next: the real payments in F, once the owner has turned on cards and there is something to buy.

## When to use this

Once, instead of parts 5 to 11 of [go-live tonight](go-live-tonight.md) and the whole [launch switch](launch-switch.md). Decided by the developer on 29 Dec 2026: test data stays with staging, and the live shop starts empty. The owner enters the real stock only on the live site.

The droplet, its settings files and the photo bucket stay. The staging database is copied off the server, then set aside on it as `coralfanatics_staging`; the live shop gets a new `coralfanatics` database. Staging goes offline. **Never run `launch:clear-test-orders` on this route:** there are no test orders to clear.

First finish parts 1 to 4 of [go-live tonight](go-live-tonight.md) on staging (version, [origin pulls](origin-pull.md), rehearsal with one pre-order).

On the server, once per login:

```bash
cd /opt/coralfanatics
alias dc='docker compose -f /opt/coralfanatics/deploy/docker-compose.prod.yml'
```

## A. Lock the live address before it reaches the server (Cloudflare)

**Zero Trust > Access > Applications**, with **One-time PIN** as a login method (add it first under **Zero Trust > Integrations > Identity providers**; newer accounts only have "Cloudflare"):

1. **Allow** application for `coralfanatics.com.sg` and `www.coralfanatics.com.sg`, path empty: the owner, the developer and any staff who enter stock. "Coral Fanatics preview" can be used if it covers both names.
2. **Bypass** (Everyone) applications on `coralfanatics.com.sg` for `api/health`, `api/webhooks/hitpay` and `.well-known/acme-challenge/*`, and on `www.coralfanatics.com.sg` for `.well-known/acme-challenge/*`.

Check on your computer. Both must print `302` (the sign-in page). `200` means the address is open: stop.

```bash
for h in coralfanatics.com.sg www.coralfanatics.com.sg; do curl -sS -o /dev/null -w '%{http_code}\n' https://$h/; done
```

Export the DNS zone (**DNS > Records > Import and Export > Export**).

## B. Copy staging's data off the server

Save copies of `deploy/.env` and `deploy/.env.production` in the password manager first. Then, on the server; staging is offline from here:

```bash
dc stop app worker
F=/home/deploy/cf-staging-final-$(date +%Y%m%d-%H%M).dump
( umask 077; dc exec -T db pg_dump -U coralfanatics -d coralfanatics -Fc > "$F" )
dc exec -T db pg_restore --list < "$F" | grep -c 'TABLE DATA'     # a number well above 0
ls -l "$F"
```

On your computer: `scp deploy@<DROPLET_IP>:/home/deploy/cf-staging-final-*.dump .` and keep it somewhere safe, outside the repository.

## C. The new, empty database (server)

```bash
dc exec -T db psql -v ON_ERROR_STOP=1 -U coralfanatics -d postgres -c 'ALTER DATABASE coralfanatics RENAME TO coralfanatics_staging' -c 'CREATE DATABASE coralfanatics OWNER coralfanatics'
dc run --rm worker npx prisma migrate deploy
dc run --rm worker npm run catalogue:base
```

"is being accessed by other users" means the app or worker still runs: `dc ps`. The migrations add the two outlets. Never run `db:seed`.

## D. The live address

On the server, in `deploy/.env`: `CF_SITE_HOST=coralfanatics.com.sg` and `CF_REDIRECT_HOSTS=www.coralfanatics.com.sg`. HitPay stays on the sandbox and `SITE_INDEXABLE` stays `false` for now.

In Cloudflare:

1. **Workers & Pages** > `coralfanatics` > **Domains**: remove `coralfanatics.com.sg` (and `www` if listed).
2. **DNS > Records:** delete the old `www` CNAME and any old apex `A` record, then add `A @` and `A www` → `<DROPLET_IP>`, both **Proxied**. No AAAA. Leave every mail and Resend record alone.

On the server: `dc up -d`. `526` for a minute is normal while Caddy gets its certificates. Check on your computer:

```bash
curl -fsS https://coralfanatics.com.sg/api/health                     # "db":"ok", "worker":"ok" after a minute
curl -sS -o /dev/null -w '%{http_code}\n' https://coralfanatics.com.sg/   # still 302: private
```

## E. The Owner, then the real content

On the server. The link is a secret: send it to the owner directly, never through a chat with Claude.

```bash
dc run --rm worker npm run admin:create-owner -- --email <the owner's email>
```

The owner sets a password and two-factor, invites staff, then enters Store details, **Settings > Notifications**, both outlets' addresses and hours (check them), members, corals and products. Nobody places an order before F.

## F. Live HitPay, while the site is still private

[Go-live tonight](go-live-tonight.md), part 6, for the live key and the endpoint's own salt. Then in `deploy/.env.production`: `HITPAY_API_BASE=https://api.hit-pay.com`, the live `HITPAY_API_KEY` and `HITPAY_WEBHOOK_SALT`; then `dc up -d app worker`. Every payment from here is real money.

With the owner, signed in through Access: part 10 (the first real payments, then the refunds). HitPay's webhook gets through the open path.

## G. Open to customers

Go only when live HitPay, Resend, Store details, the policies and real stock are confirmed, a backup copy made today is off the server (part 7), and the checklist's security gates are done, the Cloudflare rate-limit rule included.

1. Build and send the launch images with `SITE_INDEXABLE=true` (part 8).
2. On the server: `CF_IMAGE_TAG=<LAUNCH_TAG>` in `deploy/.env`, `SITE_INDEXABLE=true` in `deploy/.env.production`, then `dc up -d`.
3. In Cloudflare, last: delete the Allow application for the apex and `www`. **The shop is open.**
4. Part 9 step 8's checks, except that **Orders** shows the first real payments. Then part 11.

## Back out

- **Before F:** `dc stop app worker`, then swap the databases back and put the saved `deploy/.env` back:
  ```bash
  dc exec -T db psql -v ON_ERROR_STOP=1 -U coralfanatics -d postgres -c 'ALTER DATABASE coralfanatics RENAME TO coralfanatics_live_attempt' -c 'ALTER DATABASE coralfanatics_staging RENAME TO coralfanatics'
  dc up -d
  ```
  Staging returns. This leaves anything the owner entered on the live site in `coralfanatics_live_attempt`.
- **After a real payment:** never swap databases. Roll back the version only ([rollback](rollback.md)).

`coralfanatics_staging` can be dropped once the live shop has run well and the copy from B is safe.
