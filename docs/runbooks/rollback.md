# Rollback: going back to the previous version

## When to use this

A new version was deployed and something is wrong with it: the app is unhealthy, a page errors, or a check in [deploy](deploy.md) failed. Going back is quicker than fixing forward under pressure.

## Before you start

- You know the tag that ran before. The deploy runbook says to note it (`grep CF_IMAGE_TAG deploy/.env` before changing it). If you didn't, `docker image ls coralfanatics-app` lists the tags on the server, newest first.
- The previous images are still on the server. Keep at least the last two versions' images (see [disk or memory alert](disk-memory-alert.md) before pruning).
- From the repository folder:

  ```bash
  cd /opt/coralfanatics
  alias dc='docker compose -f deploy/docker-compose.prod.yml'
  ```

## Steps

1. **Did the new version add a migration?** Compare the folders in `prisma/migrations/` between the two commits, or look at what `dc run --rm worker npx prisma migrate deploy` printed during the deploy ("No pending migrations" means none).
2. **If there was no migration,** or it only added things (a new table, a new column with a default, a new index): the older version runs fine on the newer database. Go to step 4.
3. **If a migration removed, renamed or changed something** the older version uses: putting the old code back isn't enough, because the old code would meet a database it doesn't expect. Stop here and call the developer. The way back is to restore the backup taken just before the deploy (deploy step 1), following "Putting data back for real" in [restore](restore.md). Anything written since that backup (orders, stock changes) has to be re-entered, so decide with the owner.
4. **Check out the previous version's files** too, so the compose file, the Caddyfile and the backup scripts match the images you go back to (your settings files are git-ignored and stay as they are):
   ```bash
   git checkout <previous tag>
   git diff --stat <previous tag> <current tag> -- deploy/
   ```
   `<current tag>` is the version you are leaving. The last line lists the deploy files that differ between the two.
5. **Set the previous tag** in `deploy/.env`:
   ```
   CF_IMAGE_TAG=<previous tag>
   ```
6. **Start the previous version:**
   ```bash
   dc up -d app worker
   ```
   - If step 4's diff listed `deploy/docker-compose.prod.yml`, run `dc up -d` instead.
   - If it listed `deploy/Caddyfile`, check the old one and recreate Caddy:
     ```bash
     dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
     dc up -d --force-recreate --no-deps caddy
     ```

## How to check it worked

- `dc ps` shows `app` as `healthy` and `worker` running.
- `curl -fsS -o /dev/null -w '%{http_code}\n' https://coralfanatics.com.sg/api/health` prints `200`, and without the `-o /dev/null -w …` part it answers `{"db":"ok",…}`.
- The admin's **System** page shows the previous version.
- `dc logs --tail 20 worker` shows `[worker] run done`.

## If it goes wrong

- **The previous image isn't on the server any more:** rebuild it from its commit on the build computer (the base images are pinned, so it comes out the same) and copy it over, as in [deploy](deploy.md). Meanwhile the site can stay on the current version if it is only partly broken.
  ```bash
  git checkout <previous tag>
  docker build --platform linux/amd64 --target app    -t coralfanatics-app:<previous tag> .
  docker build --platform linux/amd64 --target worker -t coralfanatics-worker:<previous tag> .
  docker image inspect -f '{{.Architecture}}' coralfanatics-app:<previous tag> coralfanatics-worker:<previous tag>
  ```
  The last line must print `amd64` twice. On production after launch, add `--build-arg SITE_INDEXABLE=true` to the app line, as for every production build.
- **The old version errors on the database:** a migration in the new version wasn't backward compatible (step 3). Put the new tag back so the shop runs, and call the developer.
- **Prisma has no "undo" for a migration.** Never edit or delete rows in `_prisma_migrations` by hand to make a rollback fit.
