# Cloudflare setup sheet

## When to use this

With the Cloudflare dashboard open, the day the DigitalOcean droplet exists and its IP address is known. Each step says what to click and what to type. Steps marked **Now** can be done before the droplet exists; **Staging** when the staging server is set up; **Launch** on launch day only.

This sheet is the Cloudflare part of [deploy](deploy.md), "First deploy" (steps 2, 6 and 7 there). Follow the deploy runbook for the server itself, and come here when it says "Cloudflare". The reasons behind each setting are in [`deploy/README.md`](../../deploy/README.md) and the comments in `deploy/Caddyfile`.

> **Menu names may differ slightly.** Cloudflare renames and moves dashboard pages often. The menu paths below were written on 3 Dec 2026 without access to the shop's dashboard, so they are not checked against today's wording. Where a name doesn't match, use the dashboard's search box (top of the left menu) with the setting's name, for example "Always Use HTTPS".

**Cost:** everything here is on Cloudflare's **free plan** (DNS, proxy and certificates, Access for up to 50 users, Web Analytics, one rate-limiting rule, cache rules), except **R2 beyond its free tier**. At the time of writing R2's free tier is 10 GB of storage a month, 1 million write operations (class A) and 10 million read operations (class B) a month, with no charge for downloads; check current pricing at https://developers.cloudflare.com/r2/pricing/. The shop's photos and nightly backups should stay well inside it. The DigitalOcean Cloud Firewall (step 7) is free too.

## The values you need

| Placeholder | What it is | Where it comes from |
|---|---|---|
| `<DROPLET_IP>` | The shop's one droplet's public IPv4 address (created 7 Dec 2026): the pre-launch site at `staging.` first, then the live shop. Kept in the password manager, never in this repository | DigitalOcean, **Droplets** > the droplet |
| `<YOUR_IP>` | The developer's own public IP, for SSH | https://ifconfig.me from the developer's computer |
| `<OWNER_EMAIL>`, `<DEVELOPER_EMAIL>`, staff emails | Who may pass Cloudflare Access | The owner |

Fixed values, from the existing deploy files (use them exactly):

| Value | Used for | Source |
|---|---|---|
| `coralfanatics.com.sg` | The shop's one address (no `www`) | `deploy/Caddyfile`, `BETTER_AUTH_URL` |
| `www.coralfanatics.com.sg` | Redirects to the address above (Caddy does it) | `deploy/Caddyfile` |
| `staging.coralfanatics.com.sg` | The pre-launch site, on the same droplet until launch day | `deploy/.env` `CF_SITE_HOST`, `docs/planning/domain-and-dns.md` |
| `cf-photos` | The private photo bucket | `deploy/.env.production.example` (`R2_BUCKET`), launch checklist |
| `cf-backups` | The private backup bucket | `deploy/backup.env.example` (`BACKUP_R2_BUCKET`), `deploy/README.md` |
| Nameservers `hope.ns.cloudflare.com`, `tadeo.ns.cloudflare.com` | The zone's Cloudflare nameservers at Vodien | `docs/HANDOVER.md` |

Every secret Cloudflare shows (R2 keys) goes straight into the shop's password manager and the server's settings file, never into chat, email or this repository.

## 1. The zone (Now: check only)

The zone already exists. `coralfanatics.com.sg` is registered at Vodien, its nameservers were changed to Cloudflare on 29 Nov 2026, and the developer confirmed the zone **Active** on 30 Nov (`docs/HANDOVER.md`, open items 2). No registrar change is needed. To confirm:

1. Cloudflare dashboard > **Account home** (or **Websites**): `coralfanatics.com.sg` shows **Active** on the **Free** plan.
2. From any computer: `dig +short NS coralfanatics.com.sg` prints `hope.ns.cloudflare.com.` and `tadeo.ns.cloudflare.com.`

If it isn't Active (a new zone, or the shop's account changed): **Add a domain** > `coralfanatics.com.sg` > **Free** plan > check the imported records against the table in `docs/planning/domain-and-dns.md` (the quick scan often misses SRV, `_domainkey`, `_acme-challenge`, `_cpanel-dcv-test-record` and `_dmarc`) > set every record to **DNS only** > then at Vodien, the domain > **Nameservers** > custom > the two nameservers Cloudflare shows. DNSSEC must be off at Vodien first. The full switch checklist and its rollback (Vodien's `ns1.vodien.com`, `ns2.vodien.com`) are in `docs/planning/domain-and-dns.md`.

While you are here:

- **Never turn on Email Routing.** It replaces the MX records, and shop email lives on Vodien.
- **Leave Bot Fight Mode off** (**Security > Bots**). On the free plan it can't be skipped for chosen paths, and it can challenge HitPay's webhook calls, which can't solve a challenge.

## 2. DNS records

**DNS > Records.** Before changing anything, export the zone once (**Import and Export > Export**) and save the file in the password manager: it is the rollback.

### Keep everything that is there for email

Don't edit or delete any of these, and keep them **DNS only** (grey cloud) for ever: the `MX` record (`mail.coralfanatics.com.sg`), the `A` records `mail`, `webmail`, `autoconfig`, `autodiscover`, `cpcalendars`, `cpcontacts`, `cpanel`, `whm`, `webdisk`, `ftp` (all `101.100.211.41`), the SRV records, the apex SPF `TXT`, `default._domainkey`, `_dmarc`, `_acme-challenge` and `_cpanel-dcv-test-record`. Shop email runs on Vodien through them; Cloudflare's proxy carries web traffic only, so proxying a mail name breaks email.

One check on the apex SPF `TXT` (`v=spf1 …`): it must **not** contain `+a` (`docs/planning/preview-deploy.md`, step 3). With `+a`, whatever the apex points to may send mail as the shop. The record should read `v=spf1 ip4:101.100.228.12 +mx +ip4:101.100.211.41 include:_spf.vodien.com ~all`. If `+a` is still there, remove only those two characters and the space.

### Staging (Staging)

| Type | Name | Content | Proxy status | TTL |
|---|---|---|---|---|
| A | `staging` | `<DROPLET_IP>` | **Proxied** (orange cloud) | Auto |

Staging runs on the shop's one droplet (decided 7 Dec 2026): the pre-launch site, where the owner enters the real catalogue, becomes the live shop on launch day with the same server and data ([launch switch](launch-switch.md)). Turn on the Access application for staging (section 5) **before** the site has any data in it. Caddy serves whatever `CF_SITE_HOST` in `deploy/.env` names: `staging.coralfanatics.com.sg` until launch day. On launch day this record is deleted once the apex and `www` point at the same droplet.

### The shop (Launch)

Part of the [launch switch](launch-switch.md), step 7: do it after the test orders are cleared and the live settings are in, just before `dc up -d`. The apex and `www` are taken by the frozen Phase 1 preview until launch: a Cloudflare **Worker** named `coralfanatics` holds `coralfanatics.com.sg` as its custom domain, behind an Access application ("Coral Fanatics preview"). Do these in order, at a quiet time:

1. **Workers & Pages** > `coralfanatics` > **Settings > Domains & Routes**: remove the custom domain `coralfanatics.com.sg` (and `www` if it was added). This deletes the record the Worker made. The preview stays reachable at its `workers.dev` address (keep that behind Access, or turn it off).
2. **Zero Trust > Access > Applications** > "Coral Fanatics preview" > **Configure**: remove `coralfanatics.com.sg` and `www.coralfanatics.com.sg` from its domains (or delete the application if the `workers.dev` address is off). **If you skip this, the whole live shop asks every shopper for an email PIN.**
3. Delete the old `www` CNAME (`www` → `coralfanatics.com.sg`) and any old apex `A` record that is still there (`101.100.211.41`, no website). A name can't have a CNAME and an A record at once.
4. Add:

| Type | Name | Content | Proxy status | TTL |
|---|---|---|---|---|
| A | `@` (shows as `coralfanatics.com.sg`) | `<DROPLET_IP>` | **Proxied** (orange cloud) | Auto |
| A | `www` | `<DROPLET_IP>` | **Proxied** (orange cloud) | Auto |

**A records only, no AAAA**, for the droplet. If an AAAA record is ever added, Cloudflare's IPv6 ranges must go into the Cloud Firewall too (section 7), or IPv6 visitors get intermittent errors.

Section 3 (SSL/TLS) must already be set when Caddy first starts behind these records.

### Email sending through Resend (Staging, before the first real email)

In Resend (the shop's account): **Domains > Add domain** > `coralfanatics.com.sg`, choosing the region nearest Singapore that Resend offers. Resend then lists the records to add. **Copy the names and values from Resend's dashboard exactly**; the table shows only their shape (`docs/planning/domain-and-dns.md`, "Planned records"):

| Type | Name | Content | Proxy status |
|---|---|---|---|
| TXT | `resend._domainkey` | The DKIM key Resend shows (`p=…`) | DNS only |
| MX | `send` | Resend's feedback address (`feedback-smtp.<region>.amazonses.com`), priority as Resend shows (usually 10) | DNS only |
| TXT | `send` | Resend's SPF (`v=spf1 include:amazonses.com ~all` or as shown) | DNS only |

- These go on the `send` subdomain and `resend._domainkey`, so the **apex SPF and the apex MX stay exactly as they are**. Never add a second `v=spf1` record at the apex.
- **DMARC already exists** (`_dmarc`, `p=none`, possibly with Cloudflare DMARC Management's report address). Don't add another `_dmarc` record; if Resend suggests one, keep the existing record.
- Back in Resend, **Verify**. It turns green within minutes to a few hours. Then set `EMAIL_TRANSPORT=resend`, `RESEND_API_KEY` and `EMAIL_FROM` (for example `Coral Fanatics <orders@coralfanatics.com.sg>`, placeholders Q14) in `deploy/.env.production`.

## 3. SSL/TLS (Staging, before Caddy's first start)

The droplet gets its own certificate: Caddy asks Let's Encrypt for one on its first start (HTTP check, passed on by Cloudflare) and renews it itself. **No Cloudflare Origin certificate is needed**; the `tls` line for one is commented out in `deploy/Caddyfile`. Set these before `dc up -d` (deploy, first deploy step 6):

1. **SSL/TLS > Overview** > **Configure** (or "Change") > **Custom SSL/TLS** > **Full (strict)** > Save. Not Automatic, not Flexible, not Full.
2. **SSL/TLS > Edge Certificates**:
   - **Always Use HTTPS: Off.** Caddy redirects plain HTTP to HTTPS itself. Cloudflare's redirect would stop Let's Encrypt's plain-HTTP check, so the first certificate fails, and later renewals fail silently. To ever turn it on, move Caddy to a Cloudflare Origin CA certificate first (the comment above the site block in `deploy/Caddyfile`).
   - **Minimum TLS Version: TLS 1.2.**
   - **TLS 1.3: On.**
   - **HTTP Strict Transport Security (HSTS): leave it off (not enabled).** The shop sends its own HSTS header on every page: `Strict-Transport-Security: max-age=15552000` (180 days), deliberately **without** `includeSubDomains` (`security-headers.mjs`), because the mail names (`mail`, `webmail`, `cpanel`…) stay on Vodien and must not be forced onto HTTPS by the website. Cloudflare's HSTS would add a second, different header, and its "Apply HSTS policy to subdomains" or "Preload" options would cover those mail names; preload can take months to undo. If the HSTS policy ever changes, change it in `security-headers.mjs` only.
   - **Automatic HTTPS Rewrites:** either way; it does nothing harmful here.

Why Full (strict) matters: in Flexible (and in Automatic, which can pick Flexible before the droplet has a certificate), Cloudflare reaches the droplet over plain HTTP, Caddy redirects every such request to HTTPS, and browsers loop with "too many redirects" (a `301`/`308` from the health check). In Full (strict), a visitor's HTTPS request reaches Caddy over HTTPS and Cloudflare checks Caddy's certificate; a plain-HTTP request reaches Caddy on port 80, which redirects it, and that same path lets Let's Encrypt's check through. Until Caddy has its first certificate (a minute or so), Cloudflare answers `526`: wait and retry.

## 4. R2: the photo bucket and the backup bucket (Now)

The app reads and writes photos over R2's private S3 API and **serves them itself** at `https://coralfanatics.com.sg/media/<key>/<width>.webp|jpg` (`src/app/media/[...key]/route.ts`, through `src/modules/media/r2-storage.ts`), and only for items on sale. Cloudflare's cache in front of the shop does the rest. So the bucket needs **no public access and no custom domain**, and must have none (a launch checklist **security gate**): a public bucket would show every photo, including those of hidden and sold items. The CSP allows images from the shop's own address only, so a public bucket address wouldn't load on the shop anyway.

### The photo bucket

1. Left menu **R2 Object Storage** > **Overview**. The first time, R2 asks you to accept its terms and may ask for a payment card (nothing is charged within the free tier).
2. **Create bucket**:
   - Bucket name: `cf-photos`
   - Location: **Automatic**, with **Provide a location hint** > **Asia-Pacific (APAC)**
   - Default storage class: **Standard**
   - **Create bucket**.
3. In the bucket, **Settings**:
   - **Public access > R2.dev subdomain: Disabled** (the default; leave it).
   - **Custom Domains:** none. Don't connect one.
   - **CORS policy:** none needed (the browser never talks to R2; uploads go through the shop).

### The photo token

1. **R2 Object Storage** > **Overview** > **Manage API tokens** (right-hand side; "API" > "Manage API tokens" in some versions) > **Create Account API token** (or "Create API token").
2. Token name: `coralfanatics-photos`
3. Permissions: **Object Read & Write**
4. Specify bucket(s): **Apply to specific buckets only** > `cf-photos`
5. TTL: **Forever** (it is rotated by hand, [key rotation](key-rotation.md), "R2 photo keys").
6. Client IP address filtering: leave empty (the droplet's IP may change on a rebuild).
7. **Create API Token**. The next page shows the values **once**:

| Cloudflare shows | Goes into `deploy/.env.production` |
|---|---|
| Your Account ID (also on the R2 overview page, and in the endpoint `https://<account-id>.r2.cloudflarestorage.com`) | `R2_ACCOUNT_ID` |
| The bucket name, `cf-photos` | `R2_BUCKET` |
| **Access Key ID** | `R2_ACCESS_KEY_ID` |
| **Secret Access Key** | `R2_SECRET_ACCESS_KEY` |
| The "Token value" and the S3 endpoint | Nothing: the app doesn't use them (it builds the endpoint from the account ID). Leave `R2_ENDPOINT` unset; it is for tests only |

Also set `MEDIA_DRIVER=r2` (already in the template). With `MEDIA_DRIVER=r2` the app and worker refuse to start while any of the four is blank. Save all four in the password manager.

The pre-launch site and the live shop are one server with one database, so they use the one `cf-photos` bucket and token: the photos the owner uploads before launch are the live shop's photos. (A separate staging database would need its own bucket and token, so deleting a photo there couldn't touch the shop's files.)

### The backup bucket and token (the same way)

`deploy/README.md`, "Backups", has the full reasons. In short:

1. **Create bucket** `cf-backups`, location hint **APAC**, Standard. Public access off, no custom domain.
2. In the bucket, **Settings > Object lifecycle rules > Add rule**: prefix `daily/`, delete objects after **31 days**; a second rule, prefix `monthly/`, delete after **366 days**.
3. **Settings > Bucket lock rules > Add rule** (a **security gate**): prefix `daily/`, retention **30 days**; a second rule, prefix `monthly/`, retention **365 days**. Each lock stays at or under its lifecycle age, or the lifecycle rule can't delete anything.
4. **Manage API tokens > Create** a **separate** token: name `coralfanatics-backups`, **Object Read & Write**, **Apply to specific buckets only** > `cf-backups`. Never reuse the photo token, and never use this one for photos.
5. Into `deploy/backup.env` (host only, no container reads it): `BACKUP_R2_BUCKET=cf-backups`, `BACKUP_R2_ACCOUNT_ID` = the account ID, `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY`.

## 5. Cloudflare Access (Staging; production `/admin` if the owner wants it)

Access is free for up to 50 users. Visitors type their email and get a one-time PIN by email; only listed emails get one.

**Zero Trust** (left menu; it opens the Zero Trust dashboard). The preview lock already set it up, with a team name and the Free plan. If it asks for a team name, choose `coralfanatics` and the **Free** plan. Under **Settings > Authentication > Login methods**, **One-time PIN** is listed (it is the default).

### Staging: the whole site, plus three open paths

Four applications. Access uses the most specific path, so the three Bypass ones win for their paths.

1. **Access > Applications > Add an application > Self-hosted**:
   - Application name: `Coral Fanatics staging`
   - Session duration: **24 hours**
   - Public hostname (Domain): subdomain `staging`, domain `coralfanatics.com.sg`, path empty
   - Policy: name `Allowed people`, action **Allow**, Include > **Emails**: `<OWNER_EMAIL>`, `<DEVELOPER_EMAIL>`, and each staff member who trains on staging (training runs on staging, launch checklist "Training")
   - Login methods: **One-time PIN**; turn on "Instant Auth" if offered, so the PIN page opens straight away
   - Save.
2. **Add an application > Self-hosted**: name `Staging health check (open)`, hostname `staging.coralfanatics.com.sg`, path `api/health`. Policy: name `Everyone`, action **Bypass**, Include > **Everyone**. The uptime monitor and the runbooks' `curl` checks need it.
3. **Add an application > Self-hosted**: name `Staging HitPay webhook (open)`, hostname `staging.coralfanatics.com.sg`, path `api/webhooks/hitpay`. Policy: action **Bypass**, Include > **Everyone**. HitPay can't sign in; the webhook's signature is the lock. Without this, sandbox payments never get marked paid.
4. **Add an application > Self-hosted**: name `Staging certificate check (open)`, hostname `staging.coralfanatics.com.sg`, path `.well-known/acme-challenge/*`. Policy: action **Bypass**, Include > **Everyone**. Let's Encrypt's plain-HTTP check must reach Caddy for the first certificate and for each renewal (about every 60 days); it can't sign in either. Without it the first certificate may still come through another route, but renewals fail silently and the site breaks with `526` weeks later. Caddy answers on that path only for a check it started itself.

### Production: `/admin` only (optional, the owner decides)

The admin's own sign-in and two-factor are the real lock; Access in front is an extra layer (`docs/HANDOVER.md`, "Security review findings"). If the owner wants it:

1. **Add an application > Self-hosted**: name `Coral Fanatics admin`, hostname `coralfanatics.com.sg`, path `admin*` (covers `/admin` and every page under it). Session duration **24 hours**.
2. Policy: **Allow**, Include > **Emails**: the owner, the developer and **every staff member** who uses the admin. Add and remove emails here as part of [staff on- and offboarding](staff-on-offboarding.md); a new staff member who isn't listed can't reach the invite page.
3. Login methods: **One-time PIN**.

Never put Access on the whole production site: shoppers would get the PIN page. The commented-out Access check in `deploy/Caddyfile` stays commented out (it only checks that a header is there).

## 6. Web Analytics (Launch, optional: the owner decides)

Free and cookieless. Production only; leave staging without it.

1. Left menu **Analytics & Logs > Web Analytics** > **Add a site**.
2. Hostname: `coralfanatics.com.sg`. Choose the **manual** setup ("JS snippet" / "Manage site" > copy the snippet), **not** "automatic setup" (for proxied sites Cloudflare offers to inject the beacon itself; the CSP and the app expect the manual token).
3. From the snippet `data-cf-beacon='{"token": "…"}'`, copy only the token (16 to 64 letters and digits).
4. Put it in **both** places (`deploy/README.md`, "Build the images"):
   - the app image build: `--build-arg CF_ANALYTICS_TOKEN=<token>` (the CSP allowing `static.cloudflareinsights.com` and `cloudflareinsights.com` is fixed when the image is built);
   - `deploy/.env.production`: `CF_ANALYTICS_TOKEN=<token>` (the shop's pages render the beacon only when it is set at run time).
5. The token is public (it is in every shop page), so it isn't a secret. The privacy policy should mention Web Analytics.

## 7. The DigitalOcean Cloud Firewall (Staging, in two parts)

In the **DigitalOcean** dashboard, not Cloudflare. `ufw` on the droplet can't do this: Docker's published ports bypass it.

**Part one, before Caddy's first start** (deploy, first deploy step 2). **Networking > Firewalls > Create Firewall**, name `coralfanatics-web`:

| Inbound rule | Protocol | Port | Sources |
|---|---|---|---|
| SSH | TCP | 22 | `<YOUR_IP>` only |
| HTTP | TCP | 80 | All IPv4, All IPv6 (for now) |
| HTTPS | TCP | 443 | All IPv4, All IPv6 (for now) |

Outbound rules: leave the defaults (all allowed; the app needs HitPay, Resend and R2). **Apply to Droplets:** the droplet. **Create Firewall.**

**Part two, only after** the records are proxied, Caddy has its certificate (`dc logs caddy | grep -i certificate`) and the health check prints `200` (deploy, first deploy step 7). Edit the HTTP and HTTPS rules: remove "All IPv4" and "All IPv6", and add each of **Cloudflare's IPv4 ranges** from https://www.cloudflare.com/ips-v4 (the list behind https://www.cloudflare.com/ips/). Copy them from that page on the day; don't copy them from this repository. Add the IPv6 ranges (https://www.cloudflare.com/ips-v6) only if the droplet has an AAAA record. Closed earlier, Caddy's first start gets no certificate.

Same day: compare `trusted_proxies` in `deploy/Caddyfile` with the same list (it was typed from memory; launch checklist "Visitors' real addresses"), update it if it differs, then validate and recreate Caddy as the Caddyfile's header says.

## 8. Security rules (Launch: before real orders)

These are launch checklist **security gates**, in Cloudflare:

1. **Rate limiting:** **Security > WAF > Rate limiting rules > Create rule**. Name `Sign-in and checkout`. If incoming requests match: Field **URI Path** equals `/api/auth/sign-in/email`, **Or** URI Path starts with `/checkout` (and, if the Method field is offered, Method equals `POST`). Counting by **IP**. Rate: **10 requests per 10 seconds**. Action **Block** for the longest duration offered. If the free plan offers only the Path field (no Method), the rule also counts page loads of `/checkout`: raise it to 20 per 10 seconds. The free plan allows one such rule, so one rule covers both paths.
2. **Cache rule for photos:** **Caching > Cache Rules > Create rule**. Name `Photos ignore query string`. When URI Path starts with `/media/`. Then: **Eligible for cache**; Edge TTL: **Use cache-control header if present**; Cache key > Query string: **Ignore query string** (if your plan doesn't offer it, skip it: the shop already answers `/media` addresses with a query string as "not found").
3. **Authenticated Origin Pulls:** needs a small change to `deploy/Caddyfile` and the compose file that isn't written yet. Follow the launch checklist item "Cloudflare Authenticated Origin Pulls" (Cloudflare's side first, **SSL/TLS > Origin Server**, then Caddy's; with the shop's own client certificate, never Cloudflare's shared one).
4. **Removing a photo from the cache at once** (until the purge hook is written): **Caching > Configuration > Custom Purge** > by URL, each `https://coralfanatics.com.sg/media/<key>/<width>.webp` and `.jpg`.

## 9. Check it works

Run from your own computer (not the droplet). Swap in `staging.coralfanatics.com.sg` on staging, where the shop's pages need the Access sign-in (only `/api/health` and the webhook answer without it).

1. DNS goes through Cloudflare, and email is untouched:
   ```bash
   dig +short coralfanatics.com.sg        # Cloudflare addresses, never <DROPLET_IP>
   dig +short MX coralfanatics.com.sg     # 0 mail.coralfanatics.com.sg.
   dig +short mail.coralfanatics.com.sg   # 101.100.211.41
   ```
   Then send a test email to the shop's address from Gmail, and reply to it.
2. The health check:
   ```bash
   curl -fsS https://coralfanatics.com.sg/api/health
   ```
   answers `200` with `{"db":"ok","outbox":0,"worker":"ok"}` (`"worker":"unknown"` for the first minute on a new database). On staging the same works without signing in (the Bypass application).
3. The headers of a shop page:
   ```bash
   curl -sSI https://coralfanatics.com.sg/
   ```
   Expect `HTTP/2 200`, `server: cloudflare`, a `cf-ray:` line, **exactly one** `strict-transport-security: max-age=15552000` (no `includeSubDomains`; two lines mean Cloudflare's HSTS is on, section 3), `content-security-policy: default-src 'self'; …`, `x-frame-options: DENY`, `x-content-type-options: nosniff`, `referrer-policy: strict-origin-when-cross-origin`, and `x-robots-tag: noindex, nofollow` until the launch build (always on staging).
4. The redirects (one hop each, no loop):
   ```bash
   curl -sSI http://coralfanatics.com.sg/ | grep -iE '^(HTTP|location)'       # 308, location: https://coralfanatics.com.sg/
   curl -sSI https://www.coralfanatics.com.sg/ | grep -iE '^(HTTP|location)'  # 301, location: https://coralfanatics.com.sg/
   ```
   A redirect to the same `https://` address, or "too many redirects" in a browser, means the SSL mode isn't Full (strict).
5. The origin is closed to everyone but Cloudflare (after section 7, part two). This must **time out**:
   ```bash
   curl -sS -m 10 -o /dev/null -w '%{http_code}\n' --resolve coralfanatics.com.sg:443:<DROPLET_IP> https://coralfanatics.com.sg/api/health
   ```
6. Photos come from the shop's address and Cloudflare caches them: open a coral page, copy a photo's address (`https://coralfanatics.com.sg/media/…/….webp`), and run `curl -sSI <that address>` twice. Expect `200`, `cache-control: public, max-age=31536000, immutable`, and `cf-cache-status: HIT` the second time. Then the launch checklist's "real-bucket check" (upload, see it, delete it, confirm the files are gone in **R2 > cf-photos > Objects**).
7. Access: in a private window, `https://staging.coralfanatics.com.sg` shows Cloudflare's email sign-in, not the shop; an allowed email gets a PIN and the shop loads. On production, `https://coralfanatics.com.sg/` opens the shop with **no** sign-in, and (if section 5's admin application is on) `/admin` asks for the PIN.
8. The visitor's own address reaches the app: deploy, first deploy step 8 (the session query).
9. With Web Analytics on: a shop page's source contains `data-cf-beacon`, the browser console shows no CSP error, and visits appear in **Web Analytics** after a few minutes.

## If it goes wrong

- **"Too many redirects"**, or the health check prints `301`/`308`: SSL/TLS isn't Full (strict), or Always Use HTTPS is on (section 3).
- **`526`** from Cloudflare: Caddy has no valid certificate yet. Wait a minute; then `dc logs caddy`. If it says the challenge failed: Always Use HTTPS is on, or the firewall was closed to Cloudflare before the certificate came (section 7).
- **`521` or `522`**: Cloudflare can't reach the droplet. Check the Cloud Firewall rules (Cloudflare's current ranges, ports 80 and 443) and `dc ps`.
- **The live shop asks shoppers for a PIN:** the preview's Access application still lists the apex (section 2, "The shop", step 2), or an application covers the whole host.
- **HitPay payments stay unpaid on staging:** the `api/webhooks/hitpay` Bypass application is missing; on either site, check **Security > Events** for blocked calls (Bot Fight Mode, the rate-limiting rule).
- **Email stopped:** a mail record was changed, proxied or deleted. Compare with the export from section 2 and `docs/planning/domain-and-dns.md`; mail names are always DNS only.
- **Back out of launch:** set the apex and `www` records back to what the export shows (or re-add the Worker's custom domain), so the preview answers again behind Access, and follow [launch switch](launch-switch.md), "If it goes wrong".

## What the shop must decide

- ~~**How staging runs**~~ **Decided 7 Dec 2026 (developer):** one droplet. It runs first as the pre-launch site at `staging.coralfanatics.com.sg` (`CF_SITE_HOST` in `deploy/.env`, A record `staging` → `<DROPLET_IP>`, Access on), and the same server, database and photo bucket become the live shop on launch day ([launch switch](launch-switch.md)). No second droplet, no extra cost.
- **Access on production `/admin`**: yes or no (section 5). Yes means every staff email is kept in the Access policy.
- **Web Analytics**: yes or no (section 6).
- **Who is allowed through staging's Access**: the owner, the developer and which staff.
