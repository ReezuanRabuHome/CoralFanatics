# Incident: the shop is down or something is badly wrong

## When to use this

- The uptime monitor says the shop is down, or `/api/health` answers `503 {"db":"down"}`.
- `/api/health` says `"worker":"late"` (or `"unknown"` for more than a few minutes), or the System page and the Overview say "The worker hasn't run for N minutes".
- Pages error, checkout fails for everyone, or the admin won't load.
- You suspect someone got in who shouldn't have (a strange admin account, audit log entries nobody made, a leaked key).
- The Owner can't sign in because of repeated failed sign-ins (the email "Several failed sign-ins…").

For narrower problems use the specific runbook: [HitPay webhook down](hitpay-webhook-down.md), [disk or memory alert](disk-memory-alert.md), [rollback](rollback.md) after a bad deploy.

## Before you start

- Tell the owner (or the developer) straight away that you are looking into it, and note the time it started. Keep short notes as you go: what you saw, what you did, at what time.
- Sign in to the server:

  ```bash
  cd /opt/coralfanatics
  alias dc='docker compose -f deploy/docker-compose.prod.yml'
  ```

## Steps: the shop is down or erroring

1. **What does the outside see?**
   ```bash
   curl -sS -o /dev/null -w '%{http_code}\n' https://coralfanatics.com.sg/
   curl -sS https://coralfanatics.com.sg/api/health
   ```
   - A Cloudflare error page (52x) means Cloudflare can't reach the server: check the droplet is on in DigitalOcean, and that the Cloud Firewall still allows Cloudflare's ranges on 80 and 443.
   - `{"db":"down"}` means the app runs but can't reach the database: go to step 3.
   - Check https://www.cloudflarestatus.com and https://status.digitalocean.com for an outage on their side.
2. **What is running?**
   ```bash
   dc ps
   ```
   Every service (`app`, `worker`, `db`, `caddy`) should be up, and `app` and `db` healthy.
3. **What do the logs say?** The last lines of the service that is down or unhealthy:
   ```bash
   dc logs --tail 100 app
   dc logs --tail 100 db
   dc logs --tail 100 caddy
   dc logs --tail 100 worker
   ```
4. **Restart what is broken:**
   ```bash
   dc restart app
   ```
   (or `db`, `worker`, `caddy`). Services restart themselves after a crash (`restart: unless-stopped`); a restart by hand helps when one is stuck.
5. **Out of disk or memory?** `df -h /` and `free -m`. If the disk is full or memory is exhausted, follow [disk or memory alert](disk-memory-alert.md).
6. **Did it start right after a deploy?** [Rollback](rollback.md).
7. **Still down after 30 minutes,** or you don't know what you're looking at: call the developer.

## Steps: the worker is late

The worker releases holds that ran out and sends every email. Each run writes a heartbeat; `/api/health` says `"worker":"late"` when the last one is over 5 minutes old (the app itself keeps answering 200, so Docker doesn't restart anything). Until it runs again, corals stay Reserved, stock stays held and no email goes out.

1. **Is it running?**
   ```bash
   dc ps worker
   dc logs --tail 50 worker
   ```
   A healthy worker logs `[worker] run done: …` every 30 seconds. `[worker] run skipped: another worker is running` again and again means a second worker holds the run lock (for example a one-off `dc run --rm worker …` left running): stop it.
2. **Restart it:** `dc restart worker` (or `dc up -d worker` if it isn't running). It stops at start with an error naming a setting when one is missing (`dc logs worker` shows which): fix `deploy/.env.production`, then `dc up -d worker`.
3. **Errors in each run** (`[worker] … failed`, and System says "A step failed in that run"): the database may be full or unreachable: read the logs ("The shop is down", step 3) and see [disk or memory alert](disk-memory-alert.md).
4. **Check it is back:** within a minute `/api/health` says `"worker":"ok"`, the System page says "Last run: less than a minute ago", and the email outbox number falls.

## Steps: someone may have got in

1. **Lock the door first.**
   - Disable any admin account you don't recognise, or that belongs to someone who left: **Users & roles > Disable** (it signs them out at once). Revoke open invites you didn't send.
   - Change the passwords and turn on two-factor on the shop's accounts that may be affected (Cloudflare, DigitalOcean, HitPay, Resend, GitHub, the password manager).
2. **Rotate the keys** that may have leaked: [key rotation](key-rotation.md). Changing `BETTER_AUTH_SECRET` signs everyone out of the admin, which ends any stolen session (and needs everyone's two-factor reset).
3. **Find out what happened:** the admin's **Audit log** (Owner and Developer) records every change, who made it and from which address. Filter by the time and the person. Export it to Excel to keep a copy.
4. **Keep the evidence:** don't delete accounts, logs or the audit log. Save the server logs: `dc logs --since 48h app > /root/incident-$(date -u +%Y%m%d).log`.
5. **Personal data (PDPA):** if customers' personal data may have been seen or taken, the owner must assess it quickly. Under Singapore's PDPA, a breach that is likely to cause significant harm, or that affects 500 or more people, must be reported to the PDPC within 3 calendar days of deciding it is notifiable; where it is likely to cause them significant harm, the affected people are told too. The owner decides, with their adviser; write down when and why.
6. **Call the developer** for anything you can't explain.

## Steps: the Owner can't sign in because of repeated failed sign-ins

Ten wrong passwords or codes for one admin account within 15 minutes, from anywhere, pause that account's sign-in until 15 minutes after the last wrong try, and the Owners get the email "Several failed sign-ins for the … account". If someone keeps guessing, the pause keeps going. To get the Owner back in:

1. **Stop the guessing at Cloudflare first.** In Cloudflare, **Security > WAF**, add a rule for the path `/api/auth/sign-in/email`: either a rate-limiting rule (for example 5 requests a minute per IP, action Block), or, while it lasts, a custom rule that blocks every country but Singapore, or everyone but the Owner's own address. Otherwise the next wrong try starts the pause again.
2. **Clear that account's failures.** The limiter counts rows keyed `email:` plus the address in lower case:
   ```bash
   dc exec db psql -U coralfanatics -d coralfanatics -c "DELETE FROM \"LoginFailure\" WHERE key = 'email:owner@example.com'"
   ```
   Put the account's address, in lower case, in place of `owner@example.com`. A block from one place (5 tries from one address) uses keys like `pair:<address>|owner@example.com`; it clears itself after 15 minutes, or delete those too: `... WHERE key LIKE 'pair:%|owner@example.com'`.
3. The Owner signs in. Once the guessing has stopped, loosen the Cloudflare rule again. Send a reset link, or change the password, if the attempts suggest someone knows part of it; check **Settings > Audit log** for `auth.login_blocked`.

## Telling customers

- If checkout is down for more than a few minutes, post a short note where the shop's customers look (WhatsApp, Instagram): what isn't working and that you'll update them. Don't guess at causes.
- A customer whose payment went through during the incident keeps their order once the shop is back; check [HitPay webhook down](hitpay-webhook-down.md), step 5, to find any that weren't confirmed.

## How to check it worked

- `curl -fsS https://coralfanatics.com.sg/api/health` answers `{"db":"ok",…,"worker":"ok"}` and the uptime monitor says up.
- `dc ps` shows all four services up, `app` healthy.
- A coral page, the bag and the checkout page open in a private window.
- The admin's **System** page shows the database healthy and emails being sent.

## If it goes wrong

- **The database won't start** (`dc logs db` shows a crash or corruption): don't delete the `pgdata` volume. Call the developer; the way back may be [restore](restore.md), "Putting data back for real".
- **The server can't be reached at all** (no SSH): use the DigitalOcean dashboard's Recovery Console, or power-cycle the droplet there. Data on the volumes survives a power-cycle.
- **Afterwards:** write a short note for the owner and the developer: what happened, how long, what was affected, what was done, and what to change so it doesn't happen again.
