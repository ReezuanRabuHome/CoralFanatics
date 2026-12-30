# Going live: every step, in order

One page for the night the shop goes live, from the pre-launch site as it is now (image `a810d81`) to real customers paying. It puts the steps from [deploy](deploy.md), [launch switch](launch-switch.md) and [Cloudflare setup](cloudflare-setup.md) in one order, with the commands. Those runbooks have the full explanations; when a step here says "stop", read the matching section there.

**The live shop starts with a fresh database (decided 29 Dec):** do parts 1 to 4 here, then follow [live with fresh data](live-fresh-data.md) instead of parts 5 to 11 as written.

**Placeholders:** replace `<DROPLET_IP>` with the server's address and `<TAG>` / `<LAUNCH_TAG>` with the tags you write down below. Never paste a key, salt or password into a chat or email: they go only into the server's settings files and the password manager.

**Where commands run:**

- **On your computer:** in **Git Bash** (not PowerShell or Command Prompt), in your copy of the repository, with Docker Desktop running.
- **On the server:** `ssh deploy@<DROPLET_IP>`, then `sudo -i`, then once per login:
  ```bash
  cd /opt/coralfanatics
  alias dc='docker compose -f /opt/coralfanatics/deploy/docker-compose.prod.yml'
  ```

**Time:** about 3 to 4 hours if nothing goes wrong. Start part 1 first: Resend's domain check can take a few hours, and everything else can happen while it runs.

---

## Part 1. Start the email check now (owner's Resend account)

Without this, no customer gets an order email. (Staging was set up with `EMAIL_TRANSPORT=log`, which only writes emails to the log.)

1. In Resend (the shop's account): **Domains > Add domain** > `coralfanatics.com.sg`, region nearest Singapore.
2. In Cloudflare, **DNS > Records**, add exactly the records Resend lists, all **DNS only** (grey cloud). Resend's **Auto configure** button does this for a Cloudflare domain. What it lists depends on the account:
   - always TXT `resend._domainkey`, the DKIM value Resend shows;
   - then either CNAME `send` and CNAME `rsend` (newer accounts, "Resend Forge"; the shop's account shows these),
   - or MX `send` (Resend's feedback address, priority as shown) and TXT `send` (Resend's SPF value).

   Don't touch the existing apex MX, apex SPF or `_dmarc` records. Never add a second `v=spf1` at the apex or a second `_dmarc`. Leave **Enable receiving** off: replies to the sending address go to the shop's normal mailbox, so make sure that address (e.g. `orders@`) exists there or forwards somewhere read.
3. In Resend, click **Verify**. Carry on with part 2; come back when it is green.
4. In Resend, **API Keys > Create API key** (sending access, this domain only). Save it in the password manager.

## Part 2. Put this week's version on the pre-launch site

This is the rehearsal: the livelier look and memberships run on the real server for the first time, still with HitPay's sandbox.

**On your computer:**

```bash
git checkout claude/magical-mayer-s0l9n4
git pull
git status --short                      # must print nothing
TAG=$(git rev-parse --short HEAD); echo "$TAG"      # write it down: this is <TAG>
docker build --platform linux/amd64 --target app    -t coralfanatics-app:$TAG .
docker build --platform linux/amd64 --target worker -t coralfanatics-worker:$TAG .
docker image inspect -f '{{.Architecture}}' coralfanatics-app:$TAG coralfanatics-worker:$TAG   # must print amd64 twice
docker save coralfanatics-app:$TAG coralfanatics-worker:$TAG | gzip | ssh deploy@<DROPLET_IP> docker load
```

You should see `Loaded image: coralfanatics-app:<TAG>` and `Loaded image: coralfanatics-worker:<TAG>`. No `SITE_INDEXABLE` build argument yet.

**On the server:**

```bash
grep CF_IMAGE_TAG deploy/.env           # the tag running now (a810d81): write it down for rollback
git fetch
git checkout <TAG>
git diff --stat a810d81 <TAG> -- deploy/
names() { grep -oE '^(# )?[A-Z0-9_]+=' "$1" | sed 's/^# //' | sort -u; }
for f in .env.production db.env backup.env .env; do echo "== deploy/$f"; diff <(names "deploy/$f.example") <(names "deploy/$f"); done
```

- Nothing printed under a file name means its setting names match. A line starting `<` is a new setting: add it from the template.
- If the `git diff` line listed `deploy/Caddyfile`: `dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile` must print "Valid configuration".

Then:

```bash
sed -i 's|^CF_IMAGE_TAG=.*|CF_IMAGE_TAG=<TAG>|' deploy/.env
dc run --rm worker npx prisma migrate deploy      # adds the memberships tables and the catalogue delete rule; must end without an error
dc up -d                                           # starts the new version
dc ps                                              # app "healthy" after a minute, worker running
curl -fsS https://staging.coralfanatics.com.sg/api/health
```

The last line must show `"db":"ok"` and, after the first minute, `"worker":"ok"`. If not: `dc logs --tail 50 app` and `dc logs --tail 50 worker`, and stop.

**Then the Cloudflare certificate check** (a security gate, once): [origin pulls](origin-pull.md), here on the pre-launch site. It carries over to the live address.

## Part 3. Turn on email (once Resend shows the domain verified)

**On the server:**

```bash
nano deploy/.env.production
```

Set these three lines (the key from part 1; the sending address the owner chose, placeholders Q14):

```
EMAIL_TRANSPORT=resend
RESEND_API_KEY=<the Resend key>
EMAIL_FROM=Coral Fanatics <orders@coralfanatics.com.sg>
```

Save (Ctrl+O, Enter, Ctrl+X), then:

```bash
dc up -d app worker
dc logs worker | grep '\[worker\] started' | tail -n 1      # must end "email transport resend"
```

In the admin, **Settings > Notifications**: the owner saves the address(es) that should get "New order" emails. Until then, those emails fail.

## Part 4. Rehearse on the pre-launch site (about 30 minutes)

On your phone and on a computer, at `https://staging.coralfanatics.com.sg`:

1. The homepage, a coral page, an equipment page: photos load, nothing overlaps, cards move.
2. As the Owner, **Customers > Members > Add member**: a test member, code `TEST01`, 10%, covers Everything.
3. A sandbox order with **Member code** `TEST01`: the discount line shows, HitPay's sandbox page asks for the discounted total, PayNow (sandbox) pays it, the confirmation shows **paid** within seconds.
4. The confirmation email reaches your inbox (not spam), and the owner's "New order" email arrives.
5. A second sandbox order without a code: normal price.
6. **End the test membership** now: open it, **End now** (reason "Test membership"), then **Remove details**. Otherwise `TEST01` keeps working on the live shop.

If any of 1 to 5 fails, stop and fix it before going on. To go back to the old version: [rollback](rollback.md) with tag `a810d81`.

## Part 5. The shop's content (the owner, can run alongside parts 2 to 4)

- Real products and corals entered, with real photos; stock and corals at the right outlet (**Move to outlet**, **Move** on Inventory).
- Current members entered, each with their real code (**Customers > Members**).
- The owner enters the shop's phone, email, WhatsApp, social links, legal name, delivery days and times, and the policy blanks in **Settings → Store details**, then checks the footer, a policy page and the checkout's delivery line.
- The owner has read the policy pages and the contact details on the shop and accepts what customers will see tonight (anything left empty in Store details still shows "to be confirmed" to shoppers).
- The owner writes down any test order they want to remember: every test order is cleared at the switch.

## Part 6. Live HitPay (with the owner, in the live HitPay dashboard)

1. **Developers > API Keys:** copy the **live API key** into the password manager.
2. **Developers > Webhook Endpoints > Add:** `https://coralfanatics.com.sg/api/webhooks/hitpay`, subscribed to the completed and failed payment events. Then **click the endpoint** and copy **its own salt** into the password manager. Not the salt on the API Keys page: that one leaves every payment unpaid. (If HitPay refuses the address because it doesn't reach the server yet, add the endpoint right after part 9, step 6, and fill the salt in then.)
3. **Settings > Payment Methods:** switch on PayNow and cards. Leave Atome off tonight unless Atome has already approved the shop.

## Part 7. A backup copy before the switch

The nightly backup isn't set up yet (it waits for the owner's backup key), so take a copy by hand and keep it off the server.

**On the server:**

```bash
F=/home/deploy/cf-before-launch-$(date +%Y%m%d-%H%M).dump
dc exec -T db pg_dump -U coralfanatics -d coralfanatics -Fc > "$F"
chown deploy:deploy "$F"; ls -lh "$F"      # must not be 0 bytes
```

**On your computer:**

```bash
scp deploy@<DROPLET_IP>:/home/deploy/cf-before-launch-*.dump .
```

Keep the file somewhere safe. Repeat this part tomorrow morning, after the first real orders, until the nightly backup runs.

## Part 8. Build the launch images

**On your computer** (the same commit as part 2, now with the search engine switch on):

```bash
git status --short                       # must print nothing
LTAG=$(git rev-parse --short HEAD)-live; echo "$LTAG"     # write it down: this is <LAUNCH_TAG>
docker build --platform linux/amd64 --target app --build-arg SITE_INDEXABLE=true -t coralfanatics-app:$LTAG .
docker build --platform linux/amd64 --target worker -t coralfanatics-worker:$LTAG .
docker image inspect -f '{{.Architecture}}' coralfanatics-app:$LTAG coralfanatics-worker:$LTAG   # amd64 twice
docker save coralfanatics-app:$LTAG coralfanatics-worker:$LTAG | gzip | ssh deploy@<DROPLET_IP> docker load
```

Before part 9: save copies of the current `deploy/.env` and `deploy/.env.production` in the password manager (they are the way back), and in Cloudflare export the DNS zone (**DNS > Records > Import and Export > Export**).

## Part 9. The switch (about 30 minutes, at a quiet time)

**On the server:**

1. Close the pre-launch site and point to the launch images:
   ```bash
   dc stop app worker
   sed -i 's|^CF_IMAGE_TAG=.*|CF_IMAGE_TAG=<LAUNCH_TAG>|' deploy/.env
   dc run --rm worker npx prisma migrate deploy
   ```
2. Clear the test orders. First the dry run (changes nothing):
   ```bash
   dc run --rm worker npm run launch:clear-test-orders
   ```
   Read it. "Kept" must show the real products, corals, staff and members. Under "Memberships kept", every test membership must say `ended`; if one doesn't, stop: `dc up -d app worker`, end it in the admin, start part 9 again. If it says **Refused**, stop and read the reason ([launch switch](launch-switch.md), "If it goes wrong").

   If it looks right:
   ```bash
   dc run --rm worker npm run launch:clear-test-orders -- --confirm --i-understand-these-are-test-orders
   ```
   It must end `Test orders cleared.`
3. The live settings. Only **after** step 2 (the clear refuses to run once HitPay is live):
   ```bash
   nano deploy/.env
   ```
   ```
   CF_SITE_HOST=coralfanatics.com.sg
   CF_REDIRECT_HOSTS=www.coralfanatics.com.sg
   ```
   ```bash
   nano deploy/.env.production
   ```
   ```
   HITPAY_API_BASE=https://api.hit-pay.com
   HITPAY_API_KEY=<the live API key>
   HITPAY_WEBHOOK_SALT=<the live endpoint's own salt>
   SITE_INDEXABLE=true
   ```
   Check the salt has no spaces around it: `grep -c '^HITPAY_WEBHOOK_SALT=[^ ]*$' deploy/.env.production` prints `1`. Save the new versions of both files in the password manager.

**In Cloudflare, in this order:**

4. **Workers & Pages** > `coralfanatics` > **Settings > Domains & Routes**: remove the custom domain `coralfanatics.com.sg` (and `www` if listed).
5. **Zero Trust > Access > Applications** > "Coral Fanatics preview": remove `coralfanatics.com.sg` and `www.coralfanatics.com.sg` (or delete the application). If you skip this, every shopper sees a PIN page.
6. **DNS > Records:** delete the old `www` CNAME and any old apex `A` record (`101.100.211.41`). Add `A` `@` → `<DROPLET_IP>` and `A` `www` → `<DROPLET_IP>`, both **Proxied**, TTL Auto. No AAAA. Leave every mail record and the Resend records alone.

**On the server:**

7. Start the live shop and sign everyone out of the pre-launch sessions:
   ```bash
   dc up -d
   dc exec db psql -U coralfanatics -d coralfanatics -c 'DELETE FROM "Session"'
   ```
   Cloudflare may answer `526` for a minute while Caddy gets the new certificates.

**Check, from your computer:**

8. ```bash
   curl -fsS https://coralfanatics.com.sg/api/health                         # "db":"ok" and, after a minute, "worker":"ok"
   curl -sSI https://www.coralfanatics.com.sg/ | grep -iE '^(HTTP|location)'  # 301 to https://coralfanatics.com.sg/
   curl -sSI http://coralfanatics.com.sg/ | grep -iE '^(HTTP|location)'       # 308 to https://coralfanatics.com.sg/
   curl -sSI https://coralfanatics.com.sg/ | grep -i robots                    # prints nothing
   curl -fsS https://coralfanatics.com.sg/robots.txt                           # allows the shop, names the sitemap
   ```
   On the server:
   ```bash
   dc ps                                                          # app healthy, worker running
   dc exec app printenv BETTER_AUTH_URL                           # https://coralfanatics.com.sg
   dc logs worker | grep '\[worker\] started' | tail -n 1         # ends "email transport resend"
   ```
   In a private window: the shop opens with no sign-in page. Sign in to the admin at `https://coralfanatics.com.sg/admin`: **Settings > Payments** shows Live with both keys "Set ✓", **Orders** is empty, **System** is healthy.

## Part 10. The first real payments (with the owner)

Buy the cheapest published item:

1. once with **PayNow**;
2. once with a real **card**;
3. once with **Atome**, only if it is switched on.

Each must show **paid** on the confirmation page within seconds, appear in **Orders**, and send the customer's and the owner's emails. Then refund each in HitPay's live dashboard and use **Record refund** on each order in the admin.

If a payment stays unpaid:

```bash
dc logs --since 15m app 2>&1 | grep -i '\[webhook\]'
```

`refused a webhook with a bad signature` means the salt is the API Keys one: put the endpoint's own salt in `deploy/.env.production`, then `dc up -d --force-recreate app worker`.

**The shop is live.**

## Part 11. Same night, after the switch

- Cloudflare: delete the `staging` A record and the four staging Access applications ("Coral Fanatics staging", "Staging health check (open)", "Staging HitPay webhook (open)", "Staging certificate check (open)").
- HitPay **sandbox** dashboard: delete the webhook endpoint for `staging.coralfanatics.com.sg`.
- The uptime monitor, if there is one: point it at `https://coralfanatics.com.sg/api/health`.
- Note the launch date and `<LAUNCH_TAG>` in `docs/HANDOVER.md`.

## Part 12. The next few days

- **Every morning until the nightly backup runs:** part 7 again (a copy off the server).
- **The nightly backup:** once the owner has made the backup key, set it up as "Backups" in [`deploy/README.md`](../../deploy/README.md), then do a restore test ([restore](restore.md)).
- **SSH:** turn off password login on the server if it isn't already (first setup, the SSH hardening step).
- **Every morning:** **Orders > Needs review** and the Overview; HitPay's payments match the orders.
- The rest of [the launch checklist](../launch-checklist.md), sections 3 to 5, that wasn't needed tonight: Search Console, the load and security scans, error tracking.

## If something goes wrong

- **Before any real order,** back out: put the saved `deploy/.env` and `deploy/.env.production` back, restore the DNS from the export (or re-add the Worker's custom domain and the preview's Access), put the `staging` record back, then `dc up -d`. The pre-launch site returns with the catalogue as it is, without the test orders.
- **After real orders,** never restore the pre-launch copy over the live database. Roll back only the version: [rollback](rollback.md) (set `CF_IMAGE_TAG` back, `dc up -d app worker`).
- **`526` for more than a few minutes, or "too many redirects":** [Cloudflare setup](cloudflare-setup.md), "If it goes wrong"; `dc logs caddy | grep -i certificate` says what Let's Encrypt answered.
- **The shop asks for a PIN:** part 9, step 5 was missed.
- **The health check fails after part 3:** `dc logs app` names the email setting that is wrong (a blank key or sender stops the shop on purpose).
