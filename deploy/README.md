# Running the shop in production

The shop runs on its own DigitalOcean droplet (2 GB, Singapore) with Docker Compose, behind Cloudflare. This folder holds everything the server needs. Nothing here creates an account or costs money: the accounts (DigitalOcean, Cloudflare, HitPay, Resend, GitHub) are the shop's own, set up as the launch checklist says.

| File | What it is |
|---|---|
| `../Dockerfile` | The two images: `app` (the shop) and `worker` (the background worker, plus the tools for migrations and the admin scripts) |
| `docker-compose.prod.yml` | The four services: `app`, `worker`, `db` (PostgreSQL 17) and `caddy` (HTTPS) |
| `Caddyfile` | Caddy: the certificate, `www` to the main address, everything else to the app |
| `.env.production.example` | The app's and the worker's settings, with no secrets. Copied to `.env.production` |
| `db.env.example` | The database password only. Copied to `db.env` |
| `backup.env.example` | The backup settings, read by `backup.sh` on the server only. Copied to `backup.env` |
| `.env.example` | The image tag compose runs (`CF_IMAGE_TAG`). Copied to `.env` |
| `backup.sh`, `restore.sh` | Encrypted database backups, and restoring one into a scratch database |

Each container gets only its own file: the app and worker never see the database password file or the backup token, and the database never sees the app's keys. The real files are never committed (`.gitignore`); keep a copy of each in the shop's password manager.

The step-by-step runbooks are in `docs/runbooks/`: [deploy](../docs/runbooks/deploy.md), [rollback](../docs/runbooks/rollback.md), [restore](../docs/runbooks/restore.md), [key rotation](../docs/runbooks/key-rotation.md), [incident](../docs/runbooks/incident.md), [HitPay webhook down](../docs/runbooks/hitpay-webhook-down.md), [disk or memory alert](../docs/runbooks/disk-memory-alert.md) and [staff on- and offboarding](../docs/runbooks/staff-on-offboarding.md).

All the commands below run from the repository folder on the server (for example `/opt/coralfanatics`). To save typing:

```bash
alias dc='docker compose -f deploy/docker-compose.prod.yml'
```

## Build the images

Build on GitHub Actions or another computer, never on the droplet: a Next.js build can need more memory than the server has. The production compose file has no build section, so it can't build by accident. CI already builds both images on every push (job `image`), without publishing them.

```bash
docker build --target app    -t coralfanatics-app:$(git rev-parse --short HEAD) .
docker build --target worker -t coralfanatics-worker:$(git rev-parse --short HEAD) .
```

For the launch build only, add `--build-arg SITE_INDEXABLE=true` to the `app` build and set `SITE_INDEXABLE=true` in `.env.production`. The "keep out of search engines" header is fixed when the image is built, so both must change together.

The base images are pinned to a minor version (`node:22.23-bookworm-slim`, `postgres:17.12`, `caddy:2.11`), so a rebuild for a rollback gets the same versions. Raise them on purpose, for example monthly with the security updates.

Get the images to the server through the shop's GitHub container registry (GHCR, free for a private repository), or copy them directly: `docker save coralfanatics-app:<tag> coralfanatics-worker:<tag> | ssh <server> docker load`.

## First deploy

1. On the server: Docker with the Compose plugin, `age` and (for off-site backups) `rclone`: `sudo apt install age rclone`. A 2 GB swap file. `ufw` allowing SSH (22) only from where you work.
2. The firewall for the website: a **DigitalOcean Cloud Firewall** (free, in the DigitalOcean dashboard, outside the droplet) on the droplet, allowing 80 and 443 from Cloudflare's ranges only (https://www.cloudflare.com/ips/) once the DNS records are proxied, and 22 from where you work. `ufw` can't do this part: Docker's published ports bypass its rules, so with ufw alone the shop stays open to everyone.
3. Settings, one file each (every file says what each line is):
   ```bash
   for f in .env.production db.env backup.env .env; do cp "deploy/$f.example" "deploy/$f"; done
   chmod 600 deploy/.env.production deploy/db.env deploy/backup.env
   ```
   Fill in every empty value. The database password goes in `db.env` and again inside `DATABASE_URL` in `.env.production`. `.env` holds `CF_IMAGE_TAG`, the image tag to run.
4. Start the database: `dc up -d db`.
5. Create the tables: `dc run --rm worker npx prisma migrate deploy`.
6. Start everything: `dc up -d`. Caddy gets the certificate on its first start.
7. Create the first Owner: `dc run --rm worker npm run admin:create-owner -- --email <the owner's email>`. It prints a one-time invite link.
8. Check: `curl https://coralfanatics.com.sg/api/health` answers `{"db":"ok","outbox":0}`, and `dc ps` shows `app` as healthy.

The app and the worker stop with an error naming the line (the worker at start, the app on its first request, so its health check fails) when a setting they can't run without is blank: `DATABASE_URL`, `BETTER_AUTH_SECRET`, the HitPay key and salt with the live HitPay address, the Resend key and a real `EMAIL_FROM` with `EMAIL_TRANSPORT=resend`, the four R2 settings with `MEDIA_DRIVER=r2`, and a blank `EMAIL_TRANSPORT=` or `HITPAY_API_BASE=`. `dc logs app` shows which.

## Each new version

1. Get the new images onto the server (above).
2. Set the new tag in `deploy/.env` (`CF_IMAGE_TAG=<new tag>`). Every compose command stops with "set CF_IMAGE_TAG" while it is empty.
3. Migrations first, as their own step: `dc run --rm worker npx prisma migrate deploy`. The app never migrates on start, so a failed migration leaves the running version untouched.
4. `dc up -d app worker`.
5. Check `/api/health` and the System page. To go back, set the previous tag in `deploy/.env` and run step 4 again (the rollback runbook covers migrations).

## Health

`GET /api/health` is public and plain, for an uptime monitor (UptimeRobot's free tier, or Cloudflare Health Checks):

- `200 {"db":"ok","outbox":3}`: the database answers; 3 emails are waiting to be sent. A number that keeps growing means the worker has stopped.
- `503 {"db":"down"}`: the database can't be reached (or didn't answer within 3 seconds). Never any detail.
- `429` with no body: more than 60 checks a minute from one address.

Docker calls it every 30 seconds too (`dc ps` shows healthy or unhealthy). It doesn't report the worker yet: the worker doesn't record its runs (a launch item in `docs/HANDOVER.md`). Until then, the outbox number and `dc logs worker` ("[worker] run done") show it is running. The admin's System page shows the same database and email figures with more detail.

Logs: `dc logs --tail 100 app` (or `worker`, `db`, `caddy`). Each service keeps at most 5 files of 10 MB.

## Backups

Every night `backup.sh` dumps the database, encrypts it with `age` to the shop's public key, keeps it on the server (the newest 30 daily copies and 12 monthly ones in `BACKUP_DIR`) and, when `BACKUP_R2_BUCKET` is set, copies it to a private R2 bucket. Nothing unencrypted is written, and it refuses to run without the public key. It reads `deploy/backup.env`, which no container sees.

1. On the owner's own computer (never the server): `age-keygen -o coralfanatics-backup-key.txt`. It prints the public key (`age1…`). Keep the key file offline (a USB stick in the shop and a copy in the password manager). Without it no backup can be read.
2. Put the public key in `BACKUP_AGE_RECIPIENT` in `deploy/backup.env`.
3. Off-site copies (optional, recommended): a private R2 bucket (for example `cf-backups`), the account ID in `BACKUP_R2_ACCOUNT_ID`, an R2 "Object Read & Write" token for that bucket only in `BACKUP_R2_ACCESS_KEY_ID` and `BACKUP_R2_SECRET_ACCESS_KEY`, and two lifecycle rules on the bucket: delete `daily/` objects after 31 days and `monthly/` objects after 366 days. A bucket lock rule (R2 > bucket > Settings) stops anyone with the token deleting them early.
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

To keep everyone except Cloudflare away from the website, use the DigitalOcean Cloud Firewall (First deploy, step 2), not `ufw`.

The `Caddyfile` also has a commented-out check for Cloudflare Access on `/admin`. It only checks that Cloudflare's header is present, so it is documented, not enforced. The admin's own sign-in and two-factor are the lock.
