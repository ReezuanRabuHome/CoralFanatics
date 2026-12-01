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
4. **Set the previous tag** in `deploy/.env`:
   ```
   CF_IMAGE_TAG=<previous tag>
   ```
5. **Start the previous version:**
   ```bash
   dc up -d app worker
   ```

## How to check it worked

- `dc ps` shows `app` as `healthy` and `worker` running.
- `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok",…}`.
- The admin's **System** page shows the previous version.
- `dc logs --tail 20 worker` shows `[worker] run done`.

## If it goes wrong

- **The previous image isn't on the server any more:** rebuild it from its commit on the build computer (the base images are pinned, so it comes out the same) and copy it over, as in [deploy](deploy.md). Meanwhile the site can stay on the current version if it is only partly broken.
- **The old version errors on the database:** a migration in the new version wasn't backward compatible (step 3). Put the new tag back so the shop runs, and call the developer.
- **Prisma has no "undo" for a migration.** Never edit or delete rows in `_prisma_migrations` by hand to make a rollback fit.
