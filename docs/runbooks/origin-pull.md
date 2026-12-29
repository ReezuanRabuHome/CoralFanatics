# Cloudflare Authenticated Origin Pulls

## When to use this

Once, before real orders (a launch checklist **security gate**), on the pre-launch site first. Again when the certificate nears its end (ten years; "Renewing" below).

**What it does.** The Cloud Firewall lets only Cloudflare reach the droplet, but that is all of Cloudflare: someone else's Cloudflare account pointed at the droplet's address gets in too, around the shop's Access, rate limits and rules. With this on, the shop's own Cloudflare zone shows a certificate at every connection, and Caddy refuses any connection without it.

**The order matters: Cloudflare first, then Caddy.** The other way round, the site is down until Cloudflare catches up. The switch is `CF_ORIGIN_PULL` in `deploy/.env`: empty or `off` until the steps below reach it, then `on`. Free on Cloudflare's free plan. About 20 minutes.

Set the shortcut once per sign-in to the server (as deploy):

```bash
alias dc='docker compose -f /opt/coralfanatics/deploy/docker-compose.prod.yml'
```

## 1. Make the certificates

On your computer (Git Bash on Windows), in the repository:

```bash
bash deploy/origin-pull-cert.sh ~/coralfanatics-origin-pull
```

You should see: three files and the date they run out. Save all three in the shop's password manager now. `cloudflare-client-key.pem` is a **secret**: never in chat, email, the repository or on the server.

## 2. Bring this version's files to the server

The server needs a version with this runbook in it: [deploy](deploy.md), "Routine deploy". It changes nothing by itself while `CF_ORIGIN_PULL` is empty or missing. Check, on the server:

```bash
ls -d /opt/coralfanatics/deploy/origin-pull
```

## 3. Cloudflare's side

In the Cloudflare dashboard, zone `coralfanatics.com.sg`:

1. **SSL/TLS > Overview** says **Full (strict)** (it has to be Full or stricter).
2. **SSL/TLS > Origin Server > Authenticated Origin Pulls**, the **Zone-level** section > **Upload certificate**. Paste `cloudflare-client.pem` as the certificate and `cloudflare-client-key.pem` as the private key. **Continue**, then **Done**. Never paste `ca.pem` here (Cloudflare refuses it).
3. Turn the **Zone-level** switch **On**. Not the **Global** one: it uses Cloudflare's shared certificate, which every Cloudflare account can show.
4. **Notifications > Add**: the Authenticated Origin Pulls certificate expiry alert, to the owner and the developer.

The site works as before: Cloudflare now shows the certificate and Caddy doesn't look yet. It covers every proxied name in the zone, so staging now and the live address from launch day.

## 4. Caddy's side

On your computer:

```bash
scp ~/coralfanatics-origin-pull/ca.pem deploy@<DROPLET_IP>:/opt/coralfanatics/deploy/origin-pull/ca.pem
```

On the server (as deploy). The first line lets Caddy, which runs as an ordinary user, read the file; it isn't a secret. The second replaces the setting, or adds it if it isn't there:

```bash
chmod 644 /opt/coralfanatics/deploy/origin-pull/ca.pem
sed -i '/^CF_ORIGIN_PULL=/d' /opt/coralfanatics/deploy/.env && echo 'CF_ORIGIN_PULL=on' >> /opt/coralfanatics/deploy/.env
tail -n 4 /opt/coralfanatics/deploy/.env
dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
```

It must end with `Valid configuration`. If not, stop: the running site isn't affected yet. Then:

```bash
dc up -d --force-recreate --no-deps caddy
```

## 5. Check it works

On your computer, through Cloudflare. It must print `200`:

```bash
curl -sS -m 15 -o /dev/null -w '%{http_code}\n' https://staging.coralfanatics.com.sg/api/health
```

If it doesn't within a minute, do "Back out" now, then look for the reason.

On the server, straight to Caddy without the certificate. It must be **refused**, with an error that mentions a certificate (`certificate required`) and `000`:

```bash
curl -sS -m 10 -o /dev/null -w '%{http_code}\n' --resolve staging.coralfanatics.com.sg:443:127.0.0.1 https://staging.coralfanatics.com.sg/api/health
```

`200` here means the check isn't on: look at `CF_ORIGIN_PULL` and recreate Caddy. After launch day use `coralfanatics.com.sg` in both.

Last, on your computer, once all three files are in the password manager: `rm -r ~/coralfanatics-origin-pull`.

## Back out

On the server. The site is back in a few seconds; Cloudflare's side can stay on:

```bash
sed -i 's/^CF_ORIGIN_PULL=.*/CF_ORIGIN_PULL=off/' /opt/coralfanatics/deploy/.env
dc up -d --force-recreate --no-deps caddy
```

## If it goes wrong

- **A Cloudflare error page (often `520` or `525`) right after step 4:** Cloudflare isn't showing the shop's certificate. Back out, then check step 3: the **Zone-level** switch is on, and the certificate there is from the same run of the script as `ca.pem`.
- **Caddy doesn't start, `File to import not found: origin-pull-…`:** `CF_ORIGIN_PULL` has a typing mistake. Only `on`, `off` or empty.
- **Caddy doesn't start and names `/etc/caddy/origin-pull/ca.pem`:** the file is missing, or Caddy can't read it (step 4's `scp` and `chmod`).
- **A new or rebuilt droplet:** `ca.pem` isn't in the repository or the backups. Put it back from the password manager (step 4).

## Renewing, without the site going down

When Cloudflare's alert says the certificate ends within 30 days:

1. Make a new set in a new folder (step 1).
2. Trust both for now. Copy the new CA beside the old one, add it to the file and restart Caddy:
   ```bash
   scp ~/coralfanatics-origin-pull-new/ca.pem deploy@<DROPLET_IP>:/home/deploy/new-ca.pem      # on your computer
   cat /home/deploy/new-ca.pem >> /opt/coralfanatics/deploy/origin-pull/ca.pem                 # on the server
   dc up -d --force-recreate --no-deps caddy
   ```
3. In Cloudflare, upload the new certificate (step 3). Once it shows **Active**, delete the old one there.
4. Check (step 5). Then leave only the new CA: `mv /home/deploy/new-ca.pem /opt/coralfanatics/deploy/origin-pull/ca.pem`, `chmod 644` as in step 4, recreate Caddy, and check again.
