# Key rotation

## When to use this

- A key may have leaked: it was pasted in a chat or email, committed, shown on screen to the wrong person, or a laptop that held it was lost.
- Someone who knew a key leaves (a developer, or an Owner's assistant). See [staff on- and offboarding](staff-on-offboarding.md).
- A planned change, for example once a year.

Each key below has its own steps. Rotate only the ones affected.

## Before you start

- The shop's password manager is open. Every new value goes there, replacing the old one, before you finish.
- Sign in to the server:

  ```bash
  cd /opt/coralfanatics
  alias dc='docker compose -f deploy/docker-compose.prod.yml'
  ```

- The app and the worker read `deploy/.env.production` when their containers start. After changing it, recreate both so they pick up the new values:

  ```bash
  dc up -d --force-recreate app worker
  ```

  This takes a few seconds of downtime. Do it at a quiet time unless the key has leaked.
- Never paste a key into a chat, a ticket or a commit. `npm run check:secrets` searches the repository for anything that looks like one.

## HitPay API key

Used by the app to start payments, and by the return page to ask HitPay about a payment.

1. In the shop's HitPay dashboard, **Developers > API Keys**, create a new key.
2. Put it in `HITPAY_API_KEY` in `deploy/.env.production`.
3. `dc up -d --force-recreate app worker`.
4. Check (below), then remove the old key in HitPay's dashboard.

## HitPay webhook salt

HitPay signs every webhook with the salt shown on the webhook endpoint (**Developers > Webhook Endpoints**). The shop refuses any webhook whose signature doesn't match, and only a verified webhook marks an order paid. While the salt in HitPay and the one on the server differ, payments are taken but not confirmed.

1. Pick a quiet time. Check that no order is in a checkout: **Orders > Awaiting payment** is empty.
2. In HitPay's dashboard, get the new salt for the endpoint `https://coralfanatics.com.sg/api/webhooks/hitpay` (if HitPay only shows a salt for a new endpoint, add a new endpoint with the same address, subscribed to the same events, then delete the old one).
3. Put it in `HITPAY_WEBHOOK_SALT` in `deploy/.env.production` straight away.
4. `dc up -d --force-recreate app worker`.
5. Check: the admin's **System** page, "HitPay webhooks", shows no new "Refused (signature didn't match)" after the change. Any payment made in the gap: follow [HitPay webhook down](hitpay-webhook-down.md).

## Resend API key

Used by the worker to send every email (order confirmations, the shop's new-order emails).

1. In the shop's Resend account, create a new API key with sending access only.
2. Put it in `RESEND_API_KEY` in `deploy/.env.production`.
3. `dc up -d --force-recreate app worker`.
4. Check: **System**, "Emails waiting to send" goes down within a minute, and "Emails that failed, last 7 days" doesn't grow. `dc logs --tail 20 worker` shows `emails sent …` with no failures.
5. Delete the old key in Resend.

## `BETTER_AUTH_SECRET`

It signs the admin's session cookies, and it is the key Better Auth encrypts each person's **two-factor login** with (the authenticator secret and the backup codes).

Changing it:

- **signs everyone out** of the admin at once;
- **makes every two-factor setup unreadable**, so nobody who uses two-factor (every Owner and Developer, and any Staff member with it on) can sign in until their two-factor is reset and set up again.

So rotate it only when it may have leaked, and plan the reset with everyone affected.

1. Make a new value: `openssl rand -base64 48`. Never reuse the `.env.example` value.
2. Put it in `BETTER_AUTH_SECRET` in `deploy/.env.production`.
3. `dc up -d --force-recreate app worker`.
4. For each person who had two-factor on (the **Users & roles** page lists them as "On"), clear it on the server. Owners included, since only the server can clear an Owner's:
   ```bash
   dc run --rm worker npm run admin:reset-two-factor -- --email <their email>
   ```
   Each run is recorded in the audit log.
5. Each person signs in with their password and sets up two-factor again (a new QR code and 10 new backup codes). Old authenticator entries for Coral Fanatics can be deleted from their phones.
6. Invite and reset links that were open still work (they don't depend on the secret). Revoke any you don't recognise on **Users & roles**.

## R2 photo keys

`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` let the app read, write and delete the shop's photos in the photo bucket.

1. In Cloudflare, **R2 > Manage API tokens**, create a new token: "Object Read & Write", limited to the photo bucket only.
2. Put its access key ID and secret in `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in `deploy/.env.production`.
3. `dc up -d --force-recreate app worker`.
4. Check: a coral's photo loads on the shop, and uploading a photo in the admin works (then delete the test photo).
5. Delete the old token in Cloudflare.

## R2 backup keys

`BACKUP_R2_ACCESS_KEY_ID` and `BACKUP_R2_SECRET_ACCESS_KEY` in `deploy/backup.env` copy the nightly backups to the backup bucket. No container reads this file; `backup.sh` reads it on each run.

1. In Cloudflare, create a new "Object Read & Write" token limited to the backup bucket only (never the photo token).
2. Put it in `deploy/backup.env`.
3. Run a backup by hand; it should end with `done` and not say the off-site copy failed:
   ```bash
   sudo deploy/backup.sh
   ```
4. Delete the old token in Cloudflare.

## Backup key (`age`)

Backups are encrypted to a public key (`BACKUP_AGE_RECIPIENT` in `deploy/backup.env`). Its private half is kept offline by the owner and never goes on the server.

1. On the owner's own computer (never the server), make a new key:
   ```bash
   age-keygen -o coralfanatics-backup-key-2027.txt
   ```
   It prints the new public key (`age1…`). Store the new key file like the old one: a USB stick in the shop and a copy in the password manager.
2. Put the new public key in `BACKUP_AGE_RECIPIENT` in `deploy/backup.env`.
3. Run a backup by hand (`sudo deploy/backup.sh`), then restore it with the **new** key ([restore](restore.md), "Monthly restore test").
4. **Keep the old private key** while any backup made with it still exists: up to 31 days for daily copies and a year for monthly ones. Label it with the date it was replaced. Backups made before the change can only be read with it.
5. If the old private key leaked, whoever has it can read the old backups. Once the new backups and the restore test are good, delete the old backups from the server (`/var/backups/coralfanatics/daily/` and `monthly/`) and from the backup bucket, then destroy the old key.

## Database password

`POSTGRES_PASSWORD` (in `deploy/db.env`, and inside `DATABASE_URL` in `deploy/.env.production`). The database container only reads `POSTGRES_PASSWORD` when it first creates the database, so changing the file alone does nothing. The database isn't reachable from outside the server, so this is rarely needed.

1. Make a new value with letters and digits only: `openssl rand -hex 24`.
2. Set it inside the database. Open `psql`, type `\password coralfanatics`, enter the new password twice when asked (so it never appears in the shell history), then `\q`:
   ```bash
   dc exec db psql -U coralfanatics -d coralfanatics
   ```
3. Put the same value in `deploy/db.env` and inside `DATABASE_URL` in `deploy/.env.production`.
4. `dc up -d --force-recreate app worker`.

## How to check it worked

- `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok",…}` and `dc ps` shows `app` healthy.
- The admin's **Settings > Payments** shows the key and salt as "Set ✓" (never their values).
- The check listed under each key above.
- The password manager holds the new values, and the old ones are gone from it and from the service's dashboard.

## If it goes wrong

- **A setting is blank or in the wrong form:** the worker stops at start, and the app on its first request, so its health check fails (`dc ps` shows it unhealthy), each naming the line. `dc logs app` (or `worker`) shows which. Fix it and run `dc up -d --force-recreate app worker` again.
- **Payments start but orders stay "Awaiting payment":** the webhook salt on the server doesn't match HitPay's. Check System, "Refused (signature didn't match)", then [HitPay webhook down](hitpay-webhook-down.md).
- **Checkout says it can't start the payment:** the HitPay API key is wrong or was removed before the new one was in place. Put the right key in and recreate.
- **Emails stop:** check the Resend key and that the sending domain is still verified in Resend.
- **Nobody can sign in after a `BETTER_AUTH_SECRET` change:** expected for anyone with two-factor until step 4 is done for them.
