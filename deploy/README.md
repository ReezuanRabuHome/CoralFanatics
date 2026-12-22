# Running the shop in production

The shop runs on its own DigitalOcean droplet (2 GB, Singapore) with Docker Compose, behind Cloudflare. This folder holds everything the server needs. Nothing here creates an account or costs money: the accounts (DigitalOcean, Cloudflare, HitPay, Resend, GitHub) are the shop's own, set up as the launch checklist says.

| File | What it is |
|---|---|
| `../Dockerfile` | The two images: `app` (the shop) and `worker` (the background worker, plus the tools for migrations and the admin scripts) |
| `docker-compose.prod.yml` | The four services: `app`, `worker`, `db` (PostgreSQL 17) and `caddy` (HTTPS), plus `caddy-volumes`, a moment's step at each start that hands Caddy's certificate folders to the user it runs as |
| `Caddyfile` | Caddy: the certificate for the site's address (`CF_SITE_HOST`), other names (`www` from launch day) sent on to it, everything else to the app |
| `.env.production.example` | The app's and the worker's settings, with no secrets. Copied to `.env.production` |
| `db.env.example` | The database password only. Copied to `db.env` |
| `backup.env.example` | The backup settings, read by `backup.sh` on the server only. Copied to `backup.env` |
| `.env.example` | What compose fills in: the image tag (`CF_IMAGE_TAG`) and the site's address (`CF_SITE_HOST`, `CF_REDIRECT_HOSTS`), and the Cloudflare certificate check (`CF_ORIGIN_PULL`, off until [origin pulls](../docs/runbooks/origin-pull.md) is done). Copied to `.env` |
| `backup.sh`, `restore.sh` | Encrypted database backups, and restoring one into a scratch database |

Each container gets only its own file: the app and worker never see the database password file or the backup token, and the database never sees the app's keys. The real files are never committed (`.gitignore`); keep a copy of each in the shop's password manager.

One droplet serves both stages (7 Dec 2026): first the pre-launch site at `staging.coralfanatics.com.sg`, then, on launch day, the live shop at `coralfanatics.com.sg` with the same database and photos ([launch switch](../docs/runbooks/launch-switch.md)). The address is the one setting `CF_SITE_HOST` in `deploy/.env`: compose gives it to Caddy, and to the app and worker as `BETTER_AUTH_URL=https://<CF_SITE_HOST>`.

The step-by-step runbooks are in `docs/runbooks/`: [deploy](../docs/runbooks/deploy.md), [launch switch](../docs/runbooks/launch-switch.md), [rollback](../docs/runbooks/rollback.md), [restore](../docs/runbooks/restore.md), [key rotation](../docs/runbooks/key-rotation.md), [incident](../docs/runbooks/incident.md), [HitPay webhook down](../docs/runbooks/hitpay-webhook-down.md), [disk or memory alert](../docs/runbooks/disk-memory-alert.md) and [staff on- and offboarding](../docs/runbooks/staff-on-offboarding.md). Every Cloudflare and Cloud Firewall setting, click by click with its value, is in the [Cloudflare setup sheet](../docs/runbooks/cloudflare-setup.md).

All the commands below run from the repository folder on the server (for example `/opt/coralfanatics`). To save typing:

```bash
alias dc='docker compose -f deploy/docker-compose.prod.yml'
```

## Build the images

Build on GitHub Actions or another computer, never on the droplet: a Next.js build can need more memory than the server has. The production compose file has no build section, so it can't build by accident. CI already builds both images on every push (job `image`), without publishing them.

From a clean checkout of the commit you deploy:

```bash
docker build --platform linux/amd64 --target app    -t coralfanatics-app:$(git rev-parse --short HEAD) .
docker build --platform linux/amd64 --target worker -t coralfanatics-worker:$(git rev-parse --short HEAD) .
docker image inspect -f '{{.Architecture}}' coralfanatics-app:$(git rev-parse --short HEAD) coralfanatics-worker:$(git rev-parse --short HEAD)
```

The last line must print `amd64` twice: the droplet is x86-64. An Apple Silicon Mac builds arm64 images unless told otherwise, and those stop on the droplet with "exec format error" (and would carry the wrong sharp build). The image tag is the short commit, and the server checks out that same commit, so its deploy files match the images.

**Never ship a `.next/standalone` folder built on a dev machine.** A local `next build` copies `.env` into it. The images build the shop inside Docker, and `.dockerignore` keeps every `.env` file out.

From the launch build on, every production app build adds `--build-arg SITE_INDEXABLE=true`, with `SITE_INDEXABLE=true` in `.env.production`. The "keep out of search engines" header is fixed when the image is built, so both must change together. Staging builds never add it.

Cloudflare Web Analytics (optional, free, no cookies) works the same way: with the site token from Cloudflare (**Analytics & Logs > Web Analytics > Add a site**, the manual "JS snippet" setup; copy only the `token` value), build with `--build-arg CF_ANALYTICS_TOKEN=<token>` and set `CF_ANALYTICS_TOKEN=<token>` in `.env.production`. The build puts Cloudflare's two addresses in the CSP (`static.cloudflareinsights.com` for the script, `cloudflareinsights.com` for its reports); the app writes the beacon into shop pages (not the admin) only when the setting is there. One without the other does no harm, but records nothing (the token alone: the browser blocks the beacon and logs a CSP error). The token is public (it is in every page); it isn't a secret. Leave Cloudflare's "automatic setup" off: the manual token is what the CSP and the app expect. To turn it off, remove both and rebuild.

The base images are pinned to a minor version (`node:22.23-bookworm-slim`, `postgres:17.12`, `caddy:2.11`), so a rebuild for a rollback gets the same versions. Raise them on purpose, for example monthly with the security updates.

Copying the images directly is the supported route: `docker save coralfanatics-app:<tag> coralfanatics-worker:<tag> | ssh <server> docker load`. If the shop later publishes them to its GitHub container registry (GHCR, free for a private repository), tag them on the server after `docker pull`, or compose looks for `coralfanatics-app` on Docker Hub and stops with "pull access denied":

```bash
docker tag ghcr.io/<org>/coralfanatics-app:<tag>    coralfanatics-app:<tag>
docker tag ghcr.io/<org>/coralfanatics-worker:<tag> coralfanatics-worker:<tag>
```

## First deploy

The steps match the [deploy runbook](../docs/runbooks/deploy.md), which has every command.

1. On the server (Ubuntu 24.04 LTS, x86-64): Docker with the Compose plugin, `git`, `age` and (for off-site backups) `rclone`: `sudo apt install git age rclone`. `rclone version` must be v1.59 or later (the first with the `Cloudflare` provider; otherwise install a current one from rclone.org), and `age --version` must print a version. A 2 GB swap file. `ufw` allowing SSH (22) only from where you work, and SSH with keys only. Clone the private repository to `/opt/coralfanatics` with a read-only deploy key (GitHub, the repository's **Settings > Deploy keys**, "Allow write access" off), and check out the tag you deploy.
2. The firewall, first part: a **DigitalOcean Cloud Firewall** (free, in the DigitalOcean dashboard, outside the droplet) on the droplet, allowing 22 from where you work and, for now, 80 and 443 from everywhere, so Let's Encrypt can reach Caddy for the first certificate. `ufw` can't do the website part: Docker's published ports bypass its rules, so with ufw alone the shop stays open to everyone.
3. Settings, one file each (every file says what each line is):
   ```bash
   for f in .env.production db.env backup.env .env; do cp "deploy/$f.example" "deploy/$f"; done
   chmod 600 deploy/.env.production deploy/db.env deploy/backup.env
   ```
   Fill in every empty value. The database password goes in `db.env` and again inside `DATABASE_URL` in `.env.production`. `.env` holds `CF_IMAGE_TAG`, the image tag to run, and the site's address: `CF_SITE_HOST=staging.coralfanatics.com.sg` with `CF_REDIRECT_HOSTS` empty before launch (`coralfanatics.com.sg` and `www.coralfanatics.com.sg` from launch day). Compose sets `BETTER_AUTH_URL` from it; leave that line commented out in `.env.production`. Before launch, `HITPAY_API_BASE=https://api.sandbox.hit-pay.com` with the sandbox key and salt, and `SITE_INDEXABLE=false`.
4. Start the database: `dc up -d db`.
5. Create the tables: `dc run --rm worker npx prisma migrate deploy`.
   - 5b. Create the shop's product groups: `dc run --rm worker npm run catalogue:base` (never `npm run db:seed` on a server: it loads TEST data). A fresh database has no product groups, and the admin can't create top-level ones. It adds the groups and the sub-categories the shop's menu links to, adds no products, and changes nothing that already exists.
6. In Cloudflare, **SSL/TLS**: Custom, **Full (strict)**. Leave **Always Use HTTPS** off; Caddy redirects itself. Then point the site at the droplet with proxied A records only (no AAAA: before launch `staging`, on launch day the apex and `www`), and start everything: `dc up -d`. Caddy gets the certificate on its first start. Check: `curl -fsS -o /dev/null -w '%{http_code}\n' https://coralfanatics.com.sg/api/health` prints `200`. A `301` or `308`, or "too many redirects" in a browser, means the SSL mode isn't Full (strict): Flexible (or Automatic, which can choose Flexible before the droplet has a certificate) sends plain HTTP to Caddy, which redirects it to HTTPS for ever.
7. The firewall, second part: change the Cloud Firewall's 80 and 443 rules to Cloudflare's ranges only (https://www.cloudflare.com/ips/). Keep **Always Use HTTPS** off from now on: renewals use Let's Encrypt's plain-HTTP check, which arrives through Cloudflare. To turn it on, move to a Cloudflare Origin CA certificate first (the comment above the site block in the `Caddyfile`).
8. Create the first Owner: `dc run --rm worker npm run admin:create-owner -- --email <the owner's email>`. It prints a one-time invite link. Then check the app sees visitors' own addresses (the session query in the runbook, step 8).

Check: `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok","outbox":0,"worker":"ok"}` (`"worker":"unknown"` in the first minute), and `dc ps` shows `app` as healthy.

The app and the worker stop with an error naming the line (the worker at start, the app on its first request, so its health check fails) when a setting they can't run without is blank: `DATABASE_URL`, `BETTER_AUTH_SECRET`, the HitPay key and salt with the live HitPay address, the Resend key and a real `EMAIL_FROM` with `EMAIL_TRANSPORT=resend`, the four R2 settings with `MEDIA_DRIVER=r2`, and a blank `EMAIL_TRANSPORT=` or `HITPAY_API_BASE=`. `dc logs app` shows which.

## Each new version

1. Back up: `sudo deploy/backup.sh`.
2. Get the new images onto the server (above). `docker image inspect -f '{{.Architecture}}' coralfanatics-app:<new tag> coralfanatics-worker:<new tag>` prints `amd64` twice.
3. Note the tag now running: `grep CF_IMAGE_TAG deploy/.env`.
4. Check out the release's files: `git fetch && git checkout <new tag>`, then `git diff --stat <old tag> <new tag> -- deploy/` lists the deploy files it changed. The settings files are git-ignored, so they're untouched. Compare their setting names with the new templates (the runbook's `diff` loop, routine deploy step 4) and add any new setting. If the `Caddyfile` changed, validate it: `dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile`.
5. Set the new tag in `deploy/.env` (`CF_IMAGE_TAG=<new tag>`). Every compose command stops with "set CF_IMAGE_TAG" while it is empty.
6. Migrations first, as their own step: `dc run --rm worker npx prisma migrate deploy`. The app never migrates on start, so a failed migration leaves the running version untouched.
7. `dc up -d app worker` (or `dc up -d` if the compose file changed). If the `Caddyfile` changed: `dc up -d --force-recreate --no-deps caddy`. Caddy reads the file only when its container is created.
8. Check `/api/health` and the System page. To go back, check out the previous tag's commit, set the previous tag in `deploy/.env` and run step 7 again (the rollback runbook covers migrations).

## Health

`GET /api/health` is public and plain, for an uptime monitor (UptimeRobot's free tier, or Cloudflare Health Checks):

- `200 {"db":"ok","outbox":3,"worker":"ok"}`: the database answers; 3 emails are waiting to be sent; the worker ran in the last 5 minutes.
- `"worker":"late"`: the worker hasn't run for over 5 minutes. Holds don't expire (corals stay Reserved, stock stays held) and no email is sent. Follow the [incident runbook](../docs/runbooks/incident.md), "The worker is late".
- `"worker":"unknown"`: the worker has never recorded a run on this database (a new server before its first run), or its heartbeat couldn't be read within 3 seconds. Treat it like `late` if it stays.
- `503 {"db":"down"}`: the database can't be reached (or didn't answer within 3 seconds). Never any detail.
- `429` with no body: more than 60 checks a minute from one address.

The worker's state never changes the status code: Docker calls `/api/health` every 30 seconds too (`dc ps` shows healthy or unhealthy) and restarts an unhealthy app, which can't help a stopped worker. So the uptime monitor must alert on the body, not only the status: in UptimeRobot (free) a **Keyword** monitor on `https://coralfanatics.com.sg/api/health` that alerts when `"worker":"ok"` is **not** found (it also fails on a 503 or no answer, so one monitor covers both). Each worker run writes its heartbeat (the `workerHeartbeat` row in the `Setting` table: when, released holds, emails sent, any failed step). The admin's System page shows it ("Last run: 2 minutes ago", or the warning), and the Overview's **Needs attention** warns the Owner and the Developer when it is late.

Logs: `dc logs --tail 100 app` (or `worker`, `db`, `caddy`). Each service keeps at most 5 files of 10 MB.

## Backups

Every night `backup.sh` dumps the database, encrypts it with `age` to the shop's public key, keeps it on the server (the newest 30 daily copies and 12 monthly ones in `BACKUP_DIR`) and, when `BACKUP_R2_BUCKET` is set, copies it to a private R2 bucket. Nothing unencrypted is written, and it refuses to run without the public key. It reads `deploy/backup.env`, which no container sees.

1. On the owner's own computer (never the server): `age-keygen -o coralfanatics-backup-key.txt`. It prints the public key (`age1…`). Keep the key file offline (a USB stick in the shop and a copy in the password manager). Without it no backup can be read.
2. Put the public key in `BACKUP_AGE_RECIPIENT` in `deploy/backup.env`.
3. Off-site copies (optional, recommended): a private R2 bucket (for example `cf-backups`), the account ID in `BACKUP_R2_ACCOUNT_ID`, an R2 "Object Read & Write" token for that bucket only in `BACKUP_R2_ACCESS_KEY_ID` and `BACKUP_R2_SECRET_ACCESS_KEY`, and two lifecycle rules on the bucket: delete `daily/` objects after 31 days and `monthly/` objects after 366 days. Add two bucket lock rules (R2 > bucket > Settings), one per prefix, so a stolen server token can't delete the copies early: `daily/` locked for 30 days and `monthly/` for 365 days. Keep each lock at or under its lifecycle age: a lock longer than that (or one lock over the whole bucket for more than 31 days) stops the lifecycle rule deleting anything until the lock ends.
4. It runs from **root's crontab**. The script runs `docker compose exec`, which needs root or the docker group (the same power as root), and root can write the backup folder and the log under `/var` without extra setup. A missing folder or log file under another user would make cron fail silently. Create both, readable by root only:
   ```bash
   sudo install -d -m 700 -o root -g root /var/backups/coralfanatics
   sudo install -m 600 -o root -g root /dev/null /var/log/coralfanatics-backup.log
   sudo deploy/backup.sh          # once by hand: it should end with "done"
   sudo crontab -e
   ```
   and add this line. The droplet's clock is UTC, so 19:15 UTC is 03:15 in Singapore (if you set the server to Singapore time with `timedatectl`, use `15 3` instead):
   ```
   15 19 * * * cd /opt/coralfanatics && deploy/backup.sh >> /var/log/coralfanatics-backup.log 2>&1
   ```
5. Each successful run writes the time to `BACKUP_DIR/last-success`.

## Restore

`restore.sh` restores a backup into a scratch database, never into the shop's own. If the backup isn't on this server (a new droplet after the old one was lost), download it from R2 first, with the same settings (`deploy/backup.env`, from the password manager on a new server). Like the backup, this runs as root (`sudo -i`, then `cd /opt/coralfanatics`):

```bash
cfg() { grep -E "^$1=" deploy/backup.env | tail -n 1 | cut -d= -f2-; }
export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  RCLONE_CONFIG_R2_ENDPOINT="https://$(cfg BACKUP_R2_ACCOUNT_ID).r2.cloudflarestorage.com" \
  RCLONE_CONFIG_R2_ACCESS_KEY_ID="$(cfg BACKUP_R2_ACCESS_KEY_ID)" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$(cfg BACKUP_R2_SECRET_ACCESS_KEY)"
rclone lsf "r2:$(cfg BACKUP_R2_BUCKET)/daily/" | tail -n 3        # the newest backups
install -d -m 700 /var/backups/coralfanatics/daily
rclone copyto "r2:$(cfg BACKUP_R2_BUCKET)/daily/<name>.dump.age" "/var/backups/coralfanatics/daily/<name>.dump.age"
```

Then restore it, as root too. Bring the key file for that run only:

```bash
deploy/restore.sh --key /media/usb/coralfanatics-backup-key.txt \
  --file /var/backups/coralfanatics/daily/coralfanatics-20270105-191500Z.dump.age \
  --db coralfanatics_restore_test --compare coralfanatics
```

It creates the scratch database if needed and refuses one that already has tables. It decrypts straight into `pg_restore`, so the plain dump never touches the disk (a key file protected by a passphrase asks for it twice). Then it prints each table's row count beside the shop's own (`--compare`), checked against the backup's table list. Remove the scratch database afterwards with the command it prints, and take the key away. Do this once a month, and before launch. The restore runbook covers putting data back for real.

## Visitors' addresses behind Cloudflare

The login and checkout limits count requests per visitor, so the app must see the visitor's address, not Cloudflare's. Caddy works it out and sends the app one `X-Forwarded-For` entry:

- The `servers` block at the top of the `Caddyfile` is on by default. It believes `CF-Connecting-IP` only on requests that come from Cloudflare's own address ranges, so a visitor who connects directly and sends that header is ignored. It is safe before the DNS records are proxied too. Refresh the ranges from https://www.cloudflare.com/ips/ now and then.
- Leave `TRUSTED_IP_HEADER` unset. The app then trusts only what Caddy sends. Setting it would make the app trust the header itself, which anyone who reaches the droplet directly can set.

If the app ever sees one address for everyone (Cloudflare's, or a Docker or private one), the limits count the whole shop as one visitor: if every visitor shares one address, the third unpaid order anywhere in the shop is refused, and twenty failed sign-ins from anyone block every sign-in for 15 minutes. The visitor-address check in the launch checklist catches this.

To keep everyone except Cloudflare away from the website, use the DigitalOcean Cloud Firewall (First deploy, steps 2 and 7), not `ufw`. To let in only the shop's own Cloudflare account, switch on [origin pulls](../docs/runbooks/origin-pull.md).

The `Caddyfile` also has a commented-out check for Cloudflare Access on `/admin`. It only checks that Cloudflare's header is present, so it is documented, not enforced. The admin's own sign-in and two-factor are the lock.
