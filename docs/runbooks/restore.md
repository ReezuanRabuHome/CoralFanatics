# Restore a backup

## When to use this

- **Monthly restore test** (and once before launch): prove that last night's backup can be read and is complete. Nothing in the shop changes.
- **Putting data back for real:** the database is lost or damaged (a broken migration, a deleted volume, a new droplet after the old one died) and the shop has to go back to a backup.

## Before you start

- You need the owner's **`age` private key file** (`coralfanatics-backup-key.txt`), kept offline: on a USB stick in the shop and in the password manager. Without it no backup can be read. Bring it to the server for this run only, and take it away afterwards.
- Sign in to the server and become root (the backups and `docker compose exec` need it):

  ```bash
  sudo -i
  cd /opt/coralfanatics
  alias dc='docker compose -f deploy/docker-compose.prod.yml'
  ```

- The database container must be running (`dc ps` shows `db` healthy). On a new droplet, do steps 1 to 4 of the first deploy in [deploy](deploy.md) first (the tools, the repository with its deploy key, the firewall's first part, the settings files from the password manager, the database).
- Backups are named by the time they were taken, in UTC: `coralfanatics-20270105-191500Z.dump.age` is 5 Jan 2027, 19:15 UTC (6 Jan, 03:15 in Singapore). They are in `/var/backups/coralfanatics/daily/` (the newest 30) and `monthly/` (the newest 12).

## Steps: monthly restore test

1. **Pick the newest backup:**
   ```bash
   ls -1 /var/backups/coralfanatics/daily | tail -n 3
   cat /var/backups/coralfanatics/last-success
   ```
2. **Restore it into a scratch database**, with the shop's row counts beside it:
   ```bash
   deploy/restore.sh --key /media/usb/coralfanatics-backup-key.txt \
     --file /var/backups/coralfanatics/daily/<name>.dump.age \
     --db coralfanatics_restore_test --compare coralfanatics
   ```
   It creates the scratch database, refuses one that already has tables, and never touches the shop's own database. It decrypts straight into `pg_restore`, so the plain dump never touches the disk.
3. **Read the table it prints.** Every table should be there. Small differences marked "(differs: written since the backup?)" are normal for tables that change during the day (orders, sessions, rate limits).
4. **Remove the scratch database** with the command it prints:
   ```bash
   docker compose -f /opt/coralfanatics/deploy/docker-compose.prod.yml exec db dropdb -U coralfanatics coralfanatics_restore_test
   ```
5. **Take the key away** (unplug the USB stick, or delete the copied file).
6. Write the date and the result in the shop's records (the launch checklist asks for a restore tested within the last 7 days).

## Steps: putting data back for real

Agree this with the owner first. Everything written after the backup was taken (orders, payments, stock changes, new corals) is not in it.

1. **If the backup isn't on this server** (a new droplet), download it from the R2 backup bucket, as root, with the settings from `deploy/backup.env`:
   ```bash
   cfg() { grep -E "^$1=" deploy/backup.env | tail -n 1 | cut -d= -f2-; }
   export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
     RCLONE_CONFIG_R2_ENDPOINT="https://$(cfg BACKUP_R2_ACCOUNT_ID).r2.cloudflarestorage.com" \
     RCLONE_CONFIG_R2_ACCESS_KEY_ID="$(cfg BACKUP_R2_ACCESS_KEY_ID)" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$(cfg BACKUP_R2_SECRET_ACCESS_KEY)"
   rclone lsf "r2:$(cfg BACKUP_R2_BUCKET)/daily/" | tail -n 3
   install -d -m 700 /var/backups/coralfanatics/daily
   rclone copyto "r2:$(cfg BACKUP_R2_BUCKET)/daily/<name>.dump.age" "/var/backups/coralfanatics/daily/<name>.dump.age"
   ```
2. **Stop the app and the worker,** so nothing writes while you swap:
   ```bash
   dc stop app worker
   ```
   Shoppers now see Cloudflare's 502 error page. Keep this window short.
3. **Restore into a new database** named for the day (lower-case letters, digits and `_` only):
   ```bash
   deploy/restore.sh --key /media/usb/coralfanatics-backup-key.txt \
     --file /var/backups/coralfanatics/daily/<name>.dump.age \
     --db coralfanatics_restore_20270106 --compare coralfanatics
   ```
   On a new droplet there is no shop database to compare with yet: leave out `--compare coralfanatics`.
4. **Swap the databases.** The damaged one is kept under another name, not deleted:
   ```bash
   dc exec db psql -U coralfanatics -d postgres -c 'ALTER DATABASE coralfanatics RENAME TO coralfanatics_broken_20270106'
   dc exec db psql -U coralfanatics -d postgres -c 'ALTER DATABASE coralfanatics_restore_20270106 RENAME TO coralfanatics'
   ```
   On a new droplet the first line fails if there is no `coralfanatics` database yet, or renames the empty one the container made: either is fine.
5. **Apply any newer migrations** (when the backup is older than the running version), then start:
   ```bash
   dc run --rm worker npx prisma migrate deploy
   dc up -d app worker
   ```
   On a new droplet, start everything instead (Caddy isn't running yet), then carry on with steps 6 and 7 of the first deploy in [deploy](deploy.md) (Cloudflare and the DNS records, the firewall's second part), then the visitor-address check in step 8. Skip step 5b and the rest of step 8: the backup already has the product groups and the Owner.
   ```bash
   dc up -d
   ```
6. **Take the key away.**
7. **Catch up on what the backup missed.** In HitPay's dashboard, list the payments made after the backup's time. Each one is an order the shop no longer has: contact the customer, and refund or re-enter it with the owner. Re-enter stock changes, moves between outlets and new corals from the day. Photos uploaded after the backup stay in R2 unused (harmless); photos deleted after it show as missing on the corals that the backup brings back.

## How to check it worked

- Test: `restore.sh` ends with "all N tables restored into coralfanatics_restore_test" and exits without an error.
- For real: `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok",…}`; the admin shows the orders and corals up to the backup's time; **System** shows the database as healthy.
- The next night's backup runs (`cat /var/backups/coralfanatics/last-success` shows the new date).

## If it goes wrong

- **"the backup lists no tables: wrong key, or not a database backup"** or `age: error: no identity matched any of the recipients`: the key file isn't the one these backups were encrypted to. After a key rotation, backups made before it need the old key ([key rotation](key-rotation.md), "Backup key").
- **"refusing: … already has N tables":** the scratch database is left from an earlier run. Remove it with the `dropdb` line above, then run again.
- **"refusing to restore into coralfanatics":** by design. Restore into a scratch name, then swap (step 4).
- **A table is MISSING after the restore:** the restore is incomplete. Don't swap. Try the previous day's backup and call the developer.
- **The rename fails with "being accessed by other users":** the app or worker is still connected. Run `dc stop app worker` again and check `dc ps`.
- **Once the shop runs well again** (a few days), remove the kept damaged database: `dc exec db dropdb -U coralfanatics coralfanatics_broken_20270106`.
