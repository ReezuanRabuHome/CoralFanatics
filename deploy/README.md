# Running the shop in production

The shop runs on its own DigitalOcean droplet (2 GB, Singapore) with Docker Compose, behind Cloudflare. This folder holds everything the server needs. Nothing here creates an account or costs money: the accounts (DigitalOcean, Cloudflare, HitPay, Resend, GitHub) are the shop's own, set up as the launch checklist says.

| File | What it is |
|---|---|
| `../Dockerfile` | The two images: `app` (the shop) and `worker` (the background worker, plus the tools for migrations and the admin scripts) |
| `docker-compose.prod.yml` | The four services: `app`, `worker`, `db` (PostgreSQL 17) and `caddy` (HTTPS) |
| `Caddyfile` | Caddy: the certificate, `www` to the main address, everything else to the app |
| `.env.production.example` | Every setting, with no secrets. Copied to `.env.production` on the server |
| `backup.sh`, `restore.sh` | Encrypted database backups, and restoring one into a scratch database |

The step-by-step runbooks are in `docs/runbooks/`: [deploy](../docs/runbooks/deploy.md), [rollback](../docs/runbooks/rollback.md), [restore](../docs/runbooks/restore.md), [key rotation](../docs/runbooks/key-rotation.md), [incident](../docs/runbooks/incident.md), [HitPay webhook down](../docs/runbooks/hitpay-webhook-down.md), [disk or memory alert](../docs/runbooks/disk-memory-alert.md) and [staff on- and offboarding](../docs/runbooks/staff-on-offboarding.md).

All the commands below run from the repository folder on the server (for example `/opt/coralfanatics`). To save typing:

```bash
alias dc='docker compose -f deploy/docker-compose.prod.yml'
```

## Build the images

Build on GitHub Actions or another computer, never on the droplet: a Next.js build can need more memory than the server has. CI already builds both images on every push (job `image`), without publishing them.

```bash
docker build --target app    -t coralfanatics-app:$(git rev-parse --short HEAD) .
docker build --target worker -t coralfanatics-worker:$(git rev-parse --short HEAD) .
```

For the launch build only, add `--build-arg SITE_INDEXABLE=true` to the `app` build and set `SITE_INDEXABLE=true` in `.env.production`. The "keep out of search engines" header is fixed when the image is built, so both must change together.

Get the images to the server through the shop's GitHub container registry (GHCR, free for a private repository), or copy them directly: `docker save coralfanatics-app:<tag> | ssh <server> docker load`. The compose file runs the tag in `CF_IMAGE_TAG` (default `latest`).

## First deploy

1. On the server: Docker with the Compose plugin, `age` and (for off-site backups) `rclone`: `sudo apt install age rclone`. A 2 GB swap file, and the firewall (`ufw`) open on 22, 80 and 443 only.
2. Settings: `cp deploy/.env.production.example deploy/.env.production && chmod 600 deploy/.env.production`, then fill in every empty value. The file says what each one is. Keep a copy in the shop's password manager.
3. Start the database: `dc up -d db`.
4. Create the tables: `dc run --rm worker npx prisma migrate deploy`.
5. Start everything: `CF_IMAGE_TAG=<tag> dc up -d`. Caddy gets the certificate on its first start.
6. Create the first Owner: `dc run --rm worker npm run admin:create-owner -- --email <the owner's email>`. It prints a one-time invite link.
7. Check: `curl https://coralfanatics.com.sg/api/health` answers `{"db":"ok","outbox":0}`, and `dc ps` shows `app` as healthy.

## Each new version

1. Get the new images onto the server (above).
2. Migrations first, as their own step: `CF_IMAGE_TAG=<new tag> dc run --rm worker npx prisma migrate deploy`. The app never migrates on start, so a failed migration leaves the running version untouched.
3. `CF_IMAGE_TAG=<new tag> dc up -d app worker`.
4. Check `/api/health` and the System page. To go back, start the previous tag the same way (the rollback runbook covers migrations).

## Health

`GET /api/health` is public and plain, for an uptime monitor (UptimeRobot's free tier, or Cloudflare Health Checks):

- `200 {"db":"ok","outbox":3}`: the database answers; 3 emails are waiting to be sent. A number that keeps growing means the worker has stopped.
- `503 {"db":"down"}`: the database can't be reached (or didn't answer within 3 seconds). Never any detail.
- `429` with no body: more than 60 checks a minute from one address.

Docker calls it every 30 seconds too (`dc ps` shows healthy or unhealthy). It doesn't report the worker yet: the worker doesn't record its runs (a launch item in `docs/HANDOVER.md`). Until then, the outbox number and `dc logs worker` ("[worker] run done") show it is running. The admin's System page shows the same database and email figures with more detail.

Logs: `dc logs --tail 100 app` (or `worker`, `db`, `caddy`). Each service keeps at most 5 files of 10 MB.

## Backups

Every night `backup.sh` dumps the database, encrypts it with `age` to the shop's public key, keeps it on the server (the newest 30 daily copies and 12 monthly ones in `BACKUP_DIR`) and, when `BACKUP_R2_BUCKET` is set, copies it to a private R2 bucket. Nothing unencrypted is written, and it refuses to run without the public key.

1. On the owner's own computer (never the server): `age-keygen -o coralfanatics-backup-key.txt`. It prints the public key (`age1…`). Keep the key file offline (a USB stick in the shop and a copy in the password manager). Without it no backup can be read.
2. Put the public key in `BACKUP_AGE_RECIPIENT` in `.env.production`.
3. Off-site copies (optional, recommended): a private R2 bucket (for example `cf-backups`), an R2 "Object Read & Write" token for that bucket only in `BACKUP_R2_ACCESS_KEY_ID` and `BACKUP_R2_SECRET_ACCESS_KEY`, and two lifecycle rules on the bucket: delete `daily/` objects after 31 days and `monthly/` objects after 366 days. A bucket lock rule (R2 > bucket > Settings) stops anyone with the token deleting them early.
4. Run it once by hand: `deploy/backup.sh`. Then add it to cron (`crontab -e`): `15 3 * * * cd /opt/coralfanatics && deploy/backup.sh >> /var/log/coralfanatics-backup.log 2>&1`.
5. Each successful run writes the time to `BACKUP_DIR/last-success`.

## Restore

`restore.sh` restores a backup into a scratch database, never into the shop's own. Bring the key file for that run only:

```bash
deploy/restore.sh --key /media/usb/coralfanatics-backup-key.txt \
  --file /var/backups/coralfanatics/daily/coralfanatics-20270105-031500Z.dump.age \
  --db coralfanatics_restore_test --compare coralfanatics
```

It creates the scratch database if needed and refuses one that already has tables. It decrypts straight into `pg_restore`, so the plain dump never touches the disk (a key file protected by a passphrase asks for it twice). Then it prints each table's row count beside the shop's own (`--compare`), checked against the backup's table list. Remove the scratch database afterwards with the command it prints, and take the key away. Do this once a month, and before launch. The restore runbook covers putting data back for real.

## Visitors' addresses behind Cloudflare

The login and checkout limits count requests per visitor, so the app must see the visitor's address, not Cloudflare's. Caddy sends the app one `X-Forwarded-For` entry. Once the DNS records are proxied by Cloudflare, do one of these:

- Recommended: turn on the `servers` block at the top of the `Caddyfile` (Cloudflare's address ranges and `CF-Connecting-IP`), and leave `TRUSTED_IP_HEADER` unset.
- Or: let the firewall accept 80 and 443 from Cloudflare's ranges only, and set `TRUSTED_IP_HEADER=cf-connecting-ip`.

Never set `TRUSTED_IP_HEADER` while the server accepts traffic from anywhere: anyone could then choose their own address.

The `Caddyfile` also has a commented-out check for Cloudflare Access on `/admin`. It only checks that Cloudflare's header is present, so it is documented, not enforced. The admin's own sign-in and two-factor are the lock.
