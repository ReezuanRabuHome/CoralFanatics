# Deploy: the first time and each new version

> **First setup of the droplet as the pre-launch site, every step on one page with full paths:** [first-setup-one-page.md](first-setup-one-page.md).

## When to use this

- **First deploy:** putting the shop on a new DigitalOcean droplet for the first time. On the shop's droplet (created 7 Dec 2026) this is the **pre-launch site** at `staging.coralfanatics.com.sg`: see "First deploy (the pre-launch site on the staging address)" below.
- **Routine deploy:** putting a new version of the shop on a server that already runs it.
- **Launch day:** the same server becomes the live shop at `coralfanatics.com.sg`, keeping the catalogue and clearing the test orders: [launch switch](launch-switch.md).

The background and the reasons are in [`deploy/README.md`](../../deploy/README.md). This page is the checklist to follow on the day.

## Before you start

- You can sign in to the server over SSH, as root or as a user in the `docker` group. The repository is checked out at `/opt/coralfanatics` (the commands below assume that folder). The first deploy clones it there with a read-only deploy key (step 1).
- The shop's password manager is open: the settings files are kept there.
- Every command runs from the repository folder. Set this shortcut once per session:

  ```bash
  cd /opt/coralfanatics
  alias dc='docker compose -f deploy/docker-compose.prod.yml'
  ```

- Images are built on GitHub Actions or another computer, **never on the droplet** (a Next.js build can need more memory than the server has). The production compose file has no build section, so it can't build by accident.
- An image tag is the short commit the images were built from. The server checks out that same commit, so its deploy files match the images.

## Build the images (both kinds of deploy)

On the build computer, from a clean checkout of the commit you want to deploy (`git status` shows nothing to commit):

```bash
docker build --platform linux/amd64 --target app    -t coralfanatics-app:$(git rev-parse --short HEAD) .
docker build --platform linux/amd64 --target worker -t coralfanatics-worker:$(git rev-parse --short HEAD) .
docker image inspect -f '{{.Architecture}}' coralfanatics-app:$(git rev-parse --short HEAD) coralfanatics-worker:$(git rev-parse --short HEAD)
```

The last line must print `amd64` twice. The droplet is an x86-64 (amd64) machine. An Apple Silicon Mac builds arm64 images unless told otherwise, and those stop on the droplet with "exec format error". With `--platform linux/amd64` a Mac builds the right kind, more slowly.

Only ship images built this way. Never copy a `.next/standalone` folder built on your own computer to a server: a local `next build` copies `.env` into it. The image builds the shop inside Docker, and `.dockerignore` keeps every `.env` file out.

**From the launch build on, every production app build** adds `--build-arg SITE_INDEXABLE=true`, with `SITE_INDEXABLE=true` in the production `deploy/.env.production` too. The "keep out of search engines" header is fixed when the image is built, so both must change together, and a production build without it would ask search engines to drop the shop. Until launch, and on staging always, leave both at `false`.

Copy the images to the server directly. This is the supported route (CI builds the images on every push but doesn't publish them):

```bash
docker save coralfanatics-app:<tag> coralfanatics-worker:<tag> | ssh <server> docker load
```

If the shop later publishes the images to its GitHub container registry (GHCR) instead, tag them on the server after `docker pull`. The compose file runs `coralfanatics-app:<tag>` and `coralfanatics-worker:<tag>`, and without these names it looks on Docker Hub and stops with "pull access denied":

```bash
docker tag ghcr.io/<org>/coralfanatics-app:<tag>    coralfanatics-app:<tag>
docker tag ghcr.io/<org>/coralfanatics-worker:<tag> coralfanatics-worker:<tag>
```

## First deploy (the pre-launch site on the staging address)

The shop runs on **one droplet** (Ubuntu 24.04, SGP1, 2 GB; the developer's decision of 7 Dec 2026). It starts as the pre-launch site, where the owner enters the real catalogue and everyone trains and tests with the HitPay sandbox, and the same server, database, photo bucket and data become the live shop on launch day ([launch switch](launch-switch.md)). So follow the steps below with these values; wherever a step shows `coralfanatics.com.sg` in a command, use `staging.coralfanatics.com.sg` until launch day:

| Setting | Pre-launch value |
|---|---|
| `CF_SITE_HOST` in `deploy/.env` | `staging.coralfanatics.com.sg` (Caddy serves it; compose gives the app and worker `BETTER_AUTH_URL=https://staging.coralfanatics.com.sg`) |
| `CF_REDIRECT_HOSTS` in `deploy/.env` | empty |
| `HITPAY_API_BASE` in `deploy/.env.production` | `https://api.sandbox.hit-pay.com` |
| `HITPAY_API_KEY`, `HITPAY_WEBHOOK_SALT` | the **sandbox** key, and the salt of the sandbox webhook endpoint `https://staging.coralfanatics.com.sg/api/webhooks/hitpay`. Typed into the file on the server only, from the password manager |
| `SITE_INDEXABLE` | `false`, and the app image built **without** `--build-arg SITE_INDEXABLE=true` |
| `CF_ANALYTICS_TOKEN` | unset (Web Analytics is for the live shop only) |
| `EMAIL_TRANSPORT` | `resend` once Resend is verified (test orders then email their test addresses); `log` until then, and no customer email is sent |
| Cloudflare | `A staging → <DROPLET_IP>`, proxied; Access on the whole staging site, with the two open paths ([Cloudflare setup](cloudflare-setup.md), section 5), switched on **before** any real data goes in |
| The database | the migrations and `catalogue:base` only (step 5). **Never `npm run db:seed`** on this server: its TEST products and orders would mix with the owner's real catalogue |

`BETTER_AUTH_SECRET`, the database password, the R2 photo bucket and token and the backup settings made here stay for the live shop, so make them fresh on this server (step 3) and keep them nowhere but the password manager. The droplet's IP address goes into Cloudflare and the password manager only, never into this repository (with the records proxied, it stays private).

1. **Install the tools** on the server. The droplet image is **Ubuntu 24.04 LTS** (x86-64). Docker with the Compose plugin, then `git`, `age` and `rclone`:
   ```bash
   sudo apt install git age rclone
   rclone version
   age --version
   ```
   `rclone version` must show v1.59 or later, the first that knows `Cloudflare` as a provider (the backups use it). If it shows an older one, install a current rclone from rclone.org instead. `age --version` must print a version (1.0 or later).

   Add a 2 GB swap file. Set `ufw` to allow SSH (22) only from where you work. Harden SSH: sign-in with keys only and no password for root (`PasswordAuthentication no` and `PermitRootLogin prohibit-password` in `/etc/ssh/sshd_config`, then `sudo systemctl reload ssh`), after checking that your key works.
   - **Get the repository** with a read-only deploy key (the repository is private in the shop's GitHub organisation). On the server, as the user you deploy with:
     ```bash
     ssh-keygen -t ed25519 -N '' -C 'coralfanatics server, read-only' -f ~/.ssh/coralfanatics_deploy
     cat ~/.ssh/coralfanatics_deploy.pub
     ```
     On GitHub, open the repository's **Settings > Deploy keys > Add deploy key**, paste that line, and leave **Allow write access** off. Then:
     ```bash
     sudo install -d -o "$USER" -g "$USER" /opt/coralfanatics
     GIT_SSH_COMMAND='ssh -i ~/.ssh/coralfanatics_deploy -o IdentitiesOnly=yes' git clone git@github.com:<org>/<repository>.git /opt/coralfanatics
     git -C /opt/coralfanatics config core.sshCommand 'ssh -i ~/.ssh/coralfanatics_deploy -o IdentitiesOnly=yes'
     git -C /opt/coralfanatics checkout <tag>
     ```
     `<tag>` is the tag of the images you are deploying. The key can only read this one repository; to remove the server's access, delete the key on GitHub.
2. **Firewall, first part:** in the DigitalOcean dashboard, add a **Cloud Firewall** (free) to the droplet: 22 from where you work, and **80 and 443 from everywhere for now**. Let's Encrypt has to reach Caddy to issue the first certificate, so 80 and 443 are only closed to Cloudflare's ranges in step 7, once the certificate is in place. `ufw` can't do the website part: Docker's published ports bypass its rules.
3. **Settings files**, one per container:
   ```bash
   for f in .env.production db.env backup.env .env; do cp "deploy/$f.example" "deploy/$f"; done
   chmod 600 deploy/.env.production deploy/db.env deploy/backup.env
   ```
   Fill in every empty value (each file says what each line is), with the pre-launch values in the table above. The database password goes in `db.env` and again inside `DATABASE_URL` in `.env.production`. `BETTER_AUTH_SECRET` is fresh for this server: `openssl rand -base64 48`, never the `.env.example` value. `deploy/.env` holds `CF_IMAGE_TAG` (the image tag to run) and the site's address: `CF_SITE_HOST` exactly the host, no `https://`, no `www`, no `/` (`staging.coralfanatics.com.sg` before launch, `coralfanatics.com.sg` from launch day), and `CF_REDIRECT_HOSTS` (empty before launch). Compose hands `CF_SITE_HOST` to Caddy and sets `BETTER_AUTH_URL=https://<CF_SITE_HOST>` for the app and the worker, so the two can't disagree; `BETTER_AUTH_URL` stays commented out in `.env.production`. It decides the secure cookies, the sign-in origin check, the photo-upload check and HitPay's return address. Save a copy of each file in the password manager.
4. **Start the database:**
   ```bash
   dc up -d db
   ```
5. **Create the tables:**
   ```bash
   dc run --rm worker npx prisma migrate deploy
   ```
   - **5b. Create the shop's product groups** (once, on a new database). A fresh database has no product groups, and the admin can't create top-level ones (it only adds sub-categories under an existing group). This creates the top-level groups and the sub-categories the shop's menu links to, with the coral ID codes. It adds no products, and it changes nothing that already exists, so running it twice is harmless:
     ```bash
     dc run --rm worker npm run catalogue:base
     ```
     Never run `npm run db:seed` on a server: it loads TEST products and orders. It prints each category it adds: Corals (SPS, LPS and Soft corals, with the codes SPS, LPS and SFT), Marine life (Fish, Invertebrates), Equipment and Additives. A second run says there is nothing to add. Once the admin is up (step 8), **Categories** lists them.
6. **Set Cloudflare's SSL mode, proxy the DNS, then start everything.**
   - In Cloudflare, **SSL/TLS**: Custom, **Full (strict)**. Leave **Always Use HTTPS** off; Caddy redirects itself. Do this before Caddy starts. With Flexible, or with Automatic (which can pick Flexible while the droplet has no certificate yet), Cloudflare talks to the droplet over plain HTTP, Caddy redirects that to HTTPS, and browsers go round in circles ("too many redirects").
   - In Cloudflare DNS, point the site at the droplet with **A records only** (no AAAA record for the droplet), **proxied** (orange cloud): before launch the one record `staging` → `<DROPLET_IP>`, with the staging Access applications already on ([Cloudflare setup](cloudflare-setup.md), sections 2 and 5); the apex and `www` move on launch day ([launch switch](launch-switch.md)).
   - Start the rest:
     ```bash
     dc up -d
     ```
   - Caddy gets the certificate on its first start. Check it worked before going on: `dc logs caddy | grep -i certificate` shows it was obtained, and
     ```bash
     curl -fsS -o /dev/null -w '%{http_code}\n' https://coralfanatics.com.sg/api/health
     ```
     prints `200` (on the pre-launch site, `https://staging.coralfanatics.com.sg/api/health`, open through Access's bypass). A `301` or `308` means the SSL mode isn't Full (strict) (see "If it goes wrong"). Until Caddy has its certificate (a minute or so), Cloudflare answers `526`: wait and try again.
7. **Firewall, second part: the website from Cloudflare only.** Now that the records are proxied and the certificate is in place, change the Cloud Firewall's inbound rules for 80 and 443 to Cloudflare's IPv4 ranges only (https://www.cloudflare.com/ips/). Check that the shop still answers: the `curl` line in step 6 prints `200`.
   - **Renewals:** Caddy renews the certificate through Let's Encrypt's plain-HTTP check, which now arrives through Cloudflare. Keep **Always Use HTTPS** off from now on, or renewals stop silently. If it ever has to be on, move to a Cloudflare Origin CA certificate first (the comment above the site block in `deploy/Caddyfile`).
   - **If you do add an AAAA record** for the droplet's IPv6 address, add Cloudflare's IPv6 ranges to the same rules, or IPv6 visitors get intermittent Cloudflare errors.
8. **Create the first Owner** (once only; it refuses if an active Owner exists). It prints a one-time invite link, valid 72 hours:
   ```bash
   dc run --rm worker npm run admin:create-owner -- --email <the owner's email>
   ```
   Send the link to the owner yourself. They set a password and two-factor login, then invite everyone else from **Users & roles** ([staff on- and offboarding](staff-on-offboarding.md)).
   - **Check the app sees visitors' own addresses** (the login and checkout limits count per visitor). After someone signs in, the newest sessions must show their own address, never a Cloudflare one (compare with https://www.cloudflare.com/ips/; Cloudflare's include `172.64.`–`172.71.`, `104.16.`–`104.27.`, `162.158.`–`162.159.` and `2606:4700:`):
     ```bash
     dc exec db psql -U coralfanatics -d coralfanatics -c 'SELECT "ipAddress", "createdAt" FROM "Session" ORDER BY "createdAt" DESC LIMIT 3'
     ```
     With an AAAA record, sign in once over IPv6 too (a phone on mobile data usually uses it) and check that row as well. A Cloudflare address means Caddy's `trusted_proxies` ranges are out of date: refresh them in `deploy/Caddyfile`, validate it and recreate Caddy ("If it goes wrong", certificate item).
9. **Backups:** set them up now, following "Backups" in [`deploy/README.md`](../../deploy/README.md) (the owner makes the `age` key on their own computer; the cron line runs at 19:15 UTC, 03:15 in Singapore). Then do a first restore test ([restore](restore.md), "Monthly restore test").
10. **Uptime monitor:** point UptimeRobot (free) or Cloudflare Health Checks at `https://coralfanatics.com.sg/api/health`, alerting both the owner and the developer.

## Routine deploy (each new version)

1. **Back up first,** so a bad migration can be undone:
   ```bash
   sudo deploy/backup.sh
   ```
   It should end with `done`.
2. **Get the new images** onto the server (above), and check they are the right kind:
   ```bash
   docker image inspect -f '{{.Architecture}}' coralfanatics-app:<new tag> coralfanatics-worker:<new tag>
   ```
   It must print `amd64` twice.
3. **Note the tag now running** (you need it below and to roll back):
   ```bash
   grep CF_IMAGE_TAG deploy/.env
   ```
4. **Check out the release's files.** The compose file, the Caddyfile, the backup scripts and the settings templates come from the repository. Your settings files are git-ignored, so this leaves them alone:
   ```bash
   git fetch
   git checkout <new tag>
   git diff --stat <old tag> <new tag> -- deploy/
   ```
   The last line lists the deploy files this release changed. If `git checkout` refuses because a file was changed on the server (`git status` shows which), put that change into the repository first rather than throwing it away.

   Then compare the setting names in the templates with your settings files:
   ```bash
   names() { grep -oE '^(# )?[A-Z0-9_]+=' "$1" | sed 's/^# //' | sort -u; }
   for f in .env.production db.env backup.env .env; do echo "== deploy/$f"; diff <(names "deploy/$f.example") <(names "deploy/$f"); done
   ```
   Nothing under a file's name means the names match. A line starting `<` is a setting the new version has and your file doesn't: add it from the template (which says what it is), and update the password manager copy. A line starting `>` is only in your file, usually a setting the release dropped: check the template before removing it.

   If the diff listed `deploy/Caddyfile`, check the new one. It should print "Valid configuration":
   ```bash
   dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
   ```
5. **Set the new tag:** edit `deploy/.env` to `CF_IMAGE_TAG=<new tag>`. Every compose command stops with "set CF_IMAGE_TAG" while it is empty.
6. **Migrations first,** as their own step. The app never migrates on start, so a failed migration leaves the running version untouched:
   ```bash
   dc run --rm worker npx prisma migrate deploy
   ```
7. **Start the new version:**
   ```bash
   dc up -d app worker
   ```
   - If step 4's diff listed `deploy/docker-compose.prod.yml`, run `dc up -d` instead: it also recreates any other service whose settings changed.
   - If it listed `deploy/Caddyfile`, recreate Caddy so it reads the new file:
     ```bash
     dc up -d --force-recreate --no-deps caddy
     ```
8. Check it worked (below). If it didn't, follow [rollback](rollback.md).

Deploy at a quiet time (not during a livestock drop). A shopper in the middle of paying keeps their hold: holds live in the database, and the worker carries on after the restart.

## How to check it worked

- `curl -fsS -o /dev/null -w '%{http_code}\n' https://coralfanatics.com.sg/api/health` prints `200`, and `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok","outbox":0,"worker":"ok"}` (the number is the emails waiting; it should stay small; `"worker":"unknown"` is normal in the first minute after a fresh start).
- `dc ps` shows `app` as `healthy` and `worker` as running.
- `dc logs --tail 20 worker` shows `[worker] run done` lines every 30 seconds, and `dc logs worker | grep '\[worker\] started' | tail -n 1` ends `email transport resend` (a worker on `log` also prints `[worker] EMAIL_TRANSPORT is log in production…`: no customer gets an email until `EMAIL_TRANSPORT=resend` and `RESEND_API_KEY` are set).
- In the admin, **System** shows the new version, "Healthy" for the database and few emails waiting.
- Open the shop's home page and one coral page in a private window.

## If it goes wrong

- **A setting it can't run without is blank:** the worker stops at start, and the app on its first request, so its health check fails (`dc ps` shows it unhealthy), each with an error naming the line. `dc logs app` (or `worker`) shows which. Fill it in `deploy/.env.production`, then `dc up -d app worker`.
- **The migration fails:** nothing has changed for shoppers, because the old version is still running. Don't start the new version. Copy the error and call the developer. `dc run --rm worker npx prisma migrate status` shows which migrations are applied.
- **The new version is unhealthy or misbehaves:** [rollback](rollback.md).
- **"Too many redirects"** in the browser (ERR_TOO_MANY_REDIRECTS), or the health check prints `301` or `308`: Cloudflare's SSL mode isn't Full (strict). In Flexible (or Automatic, which can choose Flexible), Cloudflare reaches the droplet over plain HTTP and Caddy redirects every such request to HTTPS, for ever. Set **SSL/TLS** to Custom, **Full (strict)**, and check that **Always Use HTTPS** is off.
- **Caddy can't get or renew a certificate:** if Cloudflare's "Always Use HTTPS" is on, it blocks the plain-HTTP check: turn it off (Caddy redirects itself), or use a Cloudflare Origin CA certificate instead (the comment above the site block in `deploy/Caddyfile`). After any change to the Caddyfile, check it, then recreate Caddy so it reads the new file:
  ```bash
  dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
  dc up -d --force-recreate --no-deps caddy
  ```
- **The shop is down and you don't know why:** [incident](incident.md).
