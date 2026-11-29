# Domain and DNS plan

**Domain:** `coralfanatics.com.sg`, registered with **Vodien** (confirmed 29 Nov 2026).

## Recommendation
- **Keep the registration at Vodien.** A transfer gains nothing (.com.sg renewals cost about the same everywhere) and adds risk. Keep auto-renew on, and make sure the renewal card and contact email belong to the shop.
- **Move DNS (nameservers) to Cloudflare (free).** This gives the CDN, free TLS, firewall and rate limiting, Cloudflare Access for the admin and staging, and R2 image hosting on our own subdomain, as planned in Deliverable 9. Only the nameservers change at Vodien; the domain stays registered there.

## Before changing anything: check what the domain already does
DNS records could not be inspected from the development environment. In the Vodien portal, check **DNS / Zone records** for:

| Check | Why it matters |
|---|---|
| **MX records** (email such as `name@coralfanatics.com.sg`) | If the shop receives email on this domain (Vodien mail, Google Workspace, Microsoft 365, Zoho), these records **must be copied to Cloudflare first** or email will stop |
| **A / CNAME for `@` and `www`** | Shows whether an existing website is live; it stays up until launch day |
| **TXT records** (SPF, DKIM, DMARC, Google/Microsoft verification) | Must be copied so email delivery and verifications keep working |
| **Registrant / owner name** | Should be the shop's company (with UEN), not an individual or the developer |
| **Expiry date and auto-renew** | Avoid an expiry during the build |

Cloudflare's setup imports existing records automatically, but they must be compared against Vodien's list before the nameservers are switched.

## Planned records (once on Cloudflare)

| Name | Points to | Purpose | When |
|---|---|---|---|
| `preview.coralfanatics.com.sg` | Cloudflare Pages (prototype) | Private client preview, behind Cloudflare Access | Now (optional) |
| `staging.coralfanatics.com.sg` | DigitalOcean droplet | Staging site, behind Cloudflare Access | Phase 7 |
| `coralfanatics.com.sg` | DigitalOcean droplet (proxied) | Live shop | Launch |
| `www.coralfanatics.com.sg` | Redirect to apex | One canonical address | Launch |
| `media.coralfanatics.com.sg` | Cloudflare R2 bucket | Product photos | Phase 3 |
| SPF / DKIM / DMARC TXT | Resend (or the shop's mail provider) | Order emails delivered, not marked as spam | Phase 6 |
| Existing MX / TXT | Unchanged | Shop email keeps working | Copied at the switch |

## Steps
1. Shop owner creates a Cloudflare account with the shop's email.
2. Add `coralfanatics.com.sg` to Cloudflare (Free plan); review the imported records against Vodien's list.
3. In Vodien, replace the nameservers with the two Cloudflare nameservers shown.
4. Wait for activation (usually under a few hours; up to 24–48h for .sg).
5. Confirm email and any existing site still work, then add the new records above as each phase needs them.
