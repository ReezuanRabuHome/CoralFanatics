# Domain and DNS plan

**Domain:** `coralfanatics.com.sg`, registered with **Vodien** (confirmed 29 Nov 2026).

## Recommendation
- **Keep the registration at Vodien.** A transfer gains nothing (.com.sg renewals cost about the same everywhere) and adds risk. Keep auto-renew on, and make sure the renewal card and contact email belong to the shop.
- **Move DNS (nameservers) to Cloudflare (free).** This gives the CDN, free TLS, firewall and rate limiting, Cloudflare Access for the admin and staging, and R2 image hosting on our own subdomain, as planned in Deliverable 9. Only the nameservers change at Vodien; the domain stays registered there.

## What the domain does today (from the Vodien DNS zone, 29 Nov 2026)

The domain sits on **Vodien cPanel shared hosting** (server `sh00032.vodien.com`, IP `101.100.211.41`), and that server does two jobs:

1. **Email.** `MX → mail.coralfanatics.com.sg → 101.100.211.41`, with Vodien SPF and a cPanel DKIM key. **Shop email lives on this hosting plan**, so the Vodien hosting must stay active (or email must be moved) for email to keep working.
2. **A website.** The bare domain (A record) and `www` (CNAME to the bare domain) both point to the same cPanel server. Whatever is there now stays live until launch day.

There is **no DMARC record**. Adding one (starting at `p=none`) is recommended regardless of the new site.

| Record | Type | Value (summary) | Keep? | Cloudflare proxy |
|---|---|---|---|---|
| `coralfanatics.com.sg` | A | 101.100.211.41 (current site) | Until launch, then → DigitalOcean | DNS only until launch, then proxied |
| `www` | CNAME | coralfanatics.com.sg | Yes | DNS only until launch, then proxied |
| `mail` | A | 101.100.211.41 | **Yes (email)** | **DNS only, always** |
| `webmail`, `autoconfig`, `autodiscover`, `cpcalendars`, `cpcontacts` | A | 101.100.211.41 | **Yes (email clients)** | **DNS only, always** |
| `cpanel`, `whm`, `webdisk`, `ftp` | A | 101.100.211.41 | Yes (hosting admin) | DNS only |
| `localhost` | A | 127.0.0.1 | **No.** Legacy cPanel default with no purpose; dropping it is a small security improvement | — |
| `@` | MX 0 | mail.coralfanatics.com.sg | **Yes (email)** | — |
| `@` | TXT (SPF) | `v=spf1 … include:_spf.vodien.com ~all` | **Yes, copy exactly** | — |
| `default._domainkey` | TXT (DKIM) | cPanel public key | **Yes, copy exactly** | — |
| `_autodiscover._tcp`, `_caldav(s)._tcp`, `_carddav(s)._tcp` | SRV + TXT | cPanel mail/calendar discovery | Yes | — |
| `_acme-challenge`, `_cpanel-dcv-test-record` | TXT | cPanel AutoSSL validation | Yes (keeps `mail.` certificates renewing) | — |

**Why "DNS only" for the mail names:** Cloudflare's proxy only carries web traffic. Proxying `mail` or `webmail` would break sending and receiving email and cPanel's own certificate renewals.

### Ongoing cost to note
Because email runs on the Vodien cPanel plan, **that plan's renewal is an existing cost the shop keeps paying**, separate from the new site's ~S$20–25/month. The website itself moves to DigitalOcean at launch. A later, optional change: move email to Google Workspace or Zoho Mail and cancel the cPanel plan. This is not needed for launch.

## Planned records (once on Cloudflare)

| Name | Points to | Purpose | When |
|---|---|---|---|
| `preview.coralfanatics.com.sg` | Cloudflare Pages (prototype) | Private client preview, behind Cloudflare Access | Now (optional) |
| `staging.coralfanatics.com.sg` | DigitalOcean droplet | Staging site, behind Cloudflare Access | Phase 7 |
| `coralfanatics.com.sg` | DigitalOcean droplet (proxied) | Live shop | Launch |
| `www.coralfanatics.com.sg` | Redirect to apex | One canonical address | Launch |
| `media.coralfanatics.com.sg` | Cloudflare R2 bucket | Product photos | Phase 3 |
| `send.coralfanatics.com.sg` (+ `resend._domainkey`) | Resend records | Order emails sent from the shop domain; the existing apex SPF stays as it is | Phase 6 |
| `_dmarc` TXT | `v=DMARC1; p=none; rua=mailto:<shop address>` | Email spoofing protection (start in monitor mode) | At the switch |
| Existing email records (table above) | Unchanged | Shop email keeps working | Copied at the switch |

## Steps (zero-downtime switch)
1. Shop owner creates a Cloudflare account with the shop's email.
2. Add `coralfanatics.com.sg` to Cloudflare (Free plan). Compare the imported records with the table above. Add anything missing, especially the SPF, DKIM, SRV and DCV records. Delete `localhost`.
3. Set **every** imported record to **DNS only (grey cloud)**. Day one then behaves exactly like today.
4. In Vodien, replace the nameservers with the two Cloudflare nameservers shown.
5. Wait for activation (usually a few hours; allow up to 24–48h for .sg).
6. Test: send and receive an email, open webmail, and load the current website.
7. Later phases: add `preview.`/`staging.`/`media.` and the Resend records. On launch day, point `@` and `www` to the DigitalOcean server and turn the proxy on for those two names only.
