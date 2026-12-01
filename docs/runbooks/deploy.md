# Deploy: the first time and each new version

## When to use this

- **First deploy:** putting the shop on a new DigitalOcean droplet for the first time (staging or production).
- **Routine deploy:** putting a new version of the shop on a server that already runs it.

The background and the reasons are in [`deploy/README.md`](../../deploy/README.md). This page is the checklist to follow on the day.

## Before you start

- You can sign in to the server over SSH, as root or as a user in the `docker` group. The repository is checked out at `/opt/coralfanatics` (the commands below assume that folder).
- The shop's password manager is open: the settings files are kept there.
- Every command runs from the repository folder. Set this shortcut once per session:

  ```bash
  cd /opt/coralfanatics
  alias dc='docker compose -f deploy/docker-compose.prod.yml'
  ```

- Images are built on GitHub Actions or another computer, **never on the droplet** (a Next.js build can need more memory than the server has). The production compose file has no build section, so it can't build by accident.

## Build the images (both kinds of deploy)

On the build computer, from the commit you want to deploy:

```bash
docker build --target app    -t coralfanatics-app:$(git rev-parse --short HEAD) .
docker build --target worker -t coralfanatics-worker:$(git rev-parse --short HEAD) .
```

For the **launch build only**, add `--build-arg SITE_INDEXABLE=true` to the `app` build, and set `SITE_INDEXABLE=true` in `deploy/.env.production` too. The "keep out of search engines" header is fixed when the image is built, so both must change together. Until launch, leave both at `false`.

Copy the images to the server, either through the shop's GitHub container registry (GHCR) or directly:

```bash
docker save coralfanatics-app:<tag> coralfanatics-worker:<tag> | ssh <server> docker load
```

## First deploy

1. **Install the tools** on the server: Docker with the Compose plugin, `age` and `rclone`:
   ```bash
   sudo apt install age rclone
   ```
   Add a 2 GB swap file. Set `ufw` to allow SSH (22) only from where you work. Harden SSH: sign-in with keys only and no password for root (`PasswordAuthentication no` and `PermitRootLogin prohibit-password` in `/etc/ssh/sshd_config`, then `sudo systemctl reload ssh`), after checking that your key works.
2. **Firewall, first part:** in the DigitalOcean dashboard, add a **Cloud Firewall** (free) to the droplet: 22 from where you work, and **80 and 443 from everywhere for now**. Let's Encrypt has to reach Caddy to issue the first certificate, so 80 and 443 are only closed to Cloudflare's ranges in step 7, once the certificate is in place. `ufw` can't do the website part: Docker's published ports bypass its rules.
3. **Settings files**, one per container:
   ```bash
   for f in .env.production db.env backup.env .env; do cp "deploy/$f.example" "deploy/$f"; done
   chmod 600 deploy/.env.production deploy/db.env deploy/backup.env
   ```
   Fill in every empty value (each file says what each line is). The database password goes in `db.env` and again inside `DATABASE_URL` in `.env.production`. `BETTER_AUTH_SECRET` is fresh for this server: `openssl rand -base64 48`, never the `.env.example` value. `deploy/.env` holds `CF_IMAGE_TAG`, the image tag to run. Save a copy of each file in the password manager.
4. **Start the database:**
   ```bash
   dc up -d db
   ```
5. **Create the tables:**
   ```bash
   dc run --rm worker npx prisma migrate deploy
   ```
6. **Proxy the DNS, then start everything.**
   - In Cloudflare DNS, point `coralfanatics.com.sg` and `www` at the droplet with **A records only** (no AAAA record for the droplet), **proxied** (orange cloud).
   - Start the rest:
     ```bash
     dc up -d
     ```
   - Caddy gets the certificate on its first start. Check it worked before going on: `dc logs caddy | grep -i certificate` shows it was obtained, and `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok",…}`. If Cloudflare's "Always Use HTTPS" stops the certificate check, see "If it goes wrong".
7. **Firewall, second part: the website from Cloudflare only.** Now that the records are proxied and the certificate is in place, change the Cloud Firewall's inbound rules for 80 and 443 to Cloudflare's IPv4 ranges only (https://www.cloudflare.com/ips/). Renewals still work, because Let's Encrypt's checks now arrive through Cloudflare. Check that the shop still answers (`curl -fsS https://coralfanatics.com.sg/api/health`).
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
     With an AAAA record, sign in once over IPv6 too (a phone on mobile data usually uses it) and check that row as well. A Cloudflare address means Caddy's `trusted_proxies` ranges are out of date: refresh them in `deploy/Caddyfile` and validate it.
9. **Backups:** set them up now, following "Backups" in [`deploy/README.md`](../../deploy/README.md) (the owner makes the `age` key on their own computer; the cron line runs at 19:15 UTC, 03:15 in Singapore). Then do a first restore test ([restore](restore.md), "Monthly restore test").
10. **Uptime monitor:** point UptimeRobot (free) or Cloudflare Health Checks at `https://coralfanatics.com.sg/api/health`, alerting both the owner and the developer.

## Routine deploy (each new version)

1. **Back up first,** so a bad migration can be undone:
   ```bash
   sudo deploy/backup.sh
   ```
   It should end with `done`.
2. **Get the new images** onto the server (above).
3. **Note the tag now running** (you need it to roll back), then set the new one:
   ```bash
   grep CF_IMAGE_TAG deploy/.env
   ```
   Edit `deploy/.env` to `CF_IMAGE_TAG=<new tag>`. Every compose command stops with "set CF_IMAGE_TAG" while it is empty.
4. **Migrations first,** as their own step. The app never migrates on start, so a failed migration leaves the running version untouched:
   ```bash
   dc run --rm worker npx prisma migrate deploy
   ```
5. **Start the new version:**
   ```bash
   dc up -d app worker
   ```
6. Check it worked (below). If it didn't, follow [rollback](rollback.md).

Deploy at a quiet time (not during a livestock drop). A shopper in the middle of paying keeps their hold: holds live in the database, and the worker carries on after the restart.

## How to check it worked

- `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok","outbox":0}` (the number is the emails waiting; it should stay small).
- `dc ps` shows `app` as `healthy` and `worker` as running.
- `dc logs --tail 20 worker` shows `[worker] run done` lines every 30 seconds.
- In the admin, **System** shows the new version, "Healthy" for the database and few emails waiting.
- Open the shop's home page and one coral page in a private window.

## If it goes wrong

- **A setting it can't run without is blank:** the worker stops at start, and the app on its first request, so its health check fails (`dc ps` shows it unhealthy), each with an error naming the line. `dc logs app` (or `worker`) shows which. Fill it in `deploy/.env.production`, then `dc up -d app worker`.
- **The migration fails:** nothing has changed for shoppers, because the old version is still running. Don't start the new version. Copy the error and call the developer. `dc run --rm worker npx prisma migrate status` shows which migrations are applied.
- **The new version is unhealthy or misbehaves:** [rollback](rollback.md).
- **Caddy can't get a certificate:** if Cloudflare's "Always Use HTTPS" blocks the HTTP check, use a Cloudflare Origin CA certificate instead (the comment above the site block in `deploy/Caddyfile`). Check the Caddyfile after any change:
  ```bash
  dc exec caddy caddy validate --config /etc/caddy/Caddyfile
  ```
- **The shop is down and you don't know why:** [incident](incident.md).
