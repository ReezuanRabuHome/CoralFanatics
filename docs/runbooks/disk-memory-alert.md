# Disk or memory alert

## When to use this

DigitalOcean's monitoring (set up at launch, alerting at 75%) says the droplet's disk or memory is high, or a service keeps restarting, or the shop is slow.

The droplet has 2 GB of memory and a 2 GB swap file. The containers are limited to about 1.6 GB together (app 640 MB, worker 320 MB, database 512 MB, Caddy 128 MB). Each service keeps at most 5 log files of 10 MB.

## Before you start

```bash
cd /opt/coralfanatics
alias dc='docker compose -f deploy/docker-compose.prod.yml'
```

## Steps: disk

1. **How full, and what's using it?**
   ```bash
   df -h /
   docker system df
   sudo du -sh /var/backups/coralfanatics /var/lib/docker /var/log
   ```
2. **Old images** are the usual cause: each deploy adds two. List them, and keep the running tag and the one before it (for [rollback](rollback.md)):
   ```bash
   grep CF_IMAGE_TAG deploy/.env
   docker image ls coralfanatics-app
   docker image ls coralfanatics-worker
   ```
   Remove older tags one by one:
   ```bash
   docker image rm coralfanatics-app:<old tag> coralfanatics-worker:<old tag>
   ```
   Then clear leftover build layers and stopped one-off containers:
   ```bash
   docker image prune
   docker container prune
   ```
   Don't run `docker system prune -a` or `docker volume prune`: they can remove the rollback images or, worse, a data volume.
3. **Backups on the server** keep 30 daily and 12 monthly copies and prune themselves. If `/var/backups/coralfanatics` is large, check the cron job is running the script (old copies are only removed when it runs): `sudo tail -n 20 /var/log/coralfanatics-backup.log`.
4. **The system journal:** `sudo journalctl --disk-usage`; trim it with `sudo journalctl --vacuum-size=200M`.
5. **The database** itself (`pgdata` volume) grows slowly with orders and history. If it is the cause, call the developer.
6. If the disk is still above 75% after this, resize the droplet's disk in DigitalOcean (a cost: explain it to the owner first).

## Steps: memory

1. **Who is using it?**
   ```bash
   free -m
   docker stats --no-stream
   ```
2. **A service near its limit** (`docker stats` shows MEM USAGE close to LIMIT) is restarted by Docker when it goes over. `dc ps` shows how long each has been up; a short uptime that keeps resetting means it is being restarted. `dc logs --tail 100 <service>` shows what it was doing.
3. **A one-off spike** (a big import, a large report or export): it passes. Restart the service if it stays high:
   ```bash
   dc restart app
   ```
4. **Swap in use** (`free -m`, the Swap line): a little is fine. More than 200 MB for days, or memory above 75% most of the time, means the shop has outgrown the 2 GB droplet.
5. **Resize** to the 4 GB droplet in DigitalOcean (about US$24 a month instead of US$12; a reboot of about a minute). Agree the cost with the owner first. The memory limits in `deploy/docker-compose.prod.yml` can then be raised by the developer.

## How to check it worked

- `df -h /` shows the disk under 75%.
- `free -m` and `docker stats --no-stream` show memory under 75% and every service under its limit.
- `dc ps` shows every service up, `app` healthy, and the uptimes growing.
- The DigitalOcean alert clears.

## If it goes wrong

- **The disk is completely full:** the database can stop writing, and checkout fails. Free space first (step 2), then `dc restart db app worker`, then check `/api/health`.
- **A service restarts over and over:** read its logs and call the developer. If it started with a deploy, [rollback](rollback.md).
- **You removed an image you needed:** rebuild it from its commit on the build computer ([deploy](deploy.md)).
