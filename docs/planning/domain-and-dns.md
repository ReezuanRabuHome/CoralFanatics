# Domain and DNS plan

**Domain:** `coralfanatics.com.sg`, registered with **Vodien** (confirmed 29 Nov 2026).

## Recommendation
- **Keep the registration at Vodien.** A transfer gains nothing (.com.sg renewals cost about the same everywhere) and adds risk. Keep auto-renew on, and make sure the renewal card and contact email belong to the shop.
- **Move DNS (nameservers) to Cloudflare (free).** This gives the CDN, free TLS, firewall and rate limiting, Cloudflare Access for the admin and staging, and R2 photo storage, as planned in Deliverable 9. (Photos are served by the shop itself at `/media/…` from a private bucket, not from a subdomain: see the `media.` row below.) Only the nameservers change at Vodien; the domain stays registered there.

## What the domain does today (from the Vodien DNS zone, 29 Nov 2026)

The domain sits on **Vodien cPanel shared hosting** (server `sh00032.vodien.com`, IP `101.100.211.41`), and that server does two jobs:

1. **Email.** `MX → mail.coralfanatics.com.sg → 101.100.211.41`, with Vodien SPF and a cPanel DKIM key. **Shop email lives on this hosting plan**, so the Vodien hosting must stay active (or email must be moved) for email to keep working.
2. **No website in use.** The bare domain and `www` still point to the cPanel server, but the owner confirmed (29 Nov 2026) **there is no website on the domain**. Nothing needs preserving, so `@` and `www` can be repointed whenever we're ready, for example to a private preview.

There was **no DMARC record**. One is being added now at Vodien (see "DMARC" below).

| Record | Type | Value (summary) | Keep? | Cloudflare proxy |
|---|---|---|---|---|
| `coralfanatics.com.sg` | A | 101.100.211.41 (no site in use) | Repoint when ready (preview, then DigitalOcean at launch) | Proxied once repointed |
| `www` | CNAME | coralfanatics.com.sg | Yes | Proxied once repointed |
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
| `staging.coralfanatics.com.sg` | The shop's one DigitalOcean droplet (A record, proxied) | The pre-launch site, behind Cloudflare Access. **Decided 7 Dec 2026:** staging runs on the same droplet that becomes the live shop, and the record is removed at launch (see below) | Phase 7 |
| `coralfanatics.com.sg` | The same droplet (A record, proxied) | Live shop | Launch |
| `www.coralfanatics.com.sg` | Redirect to apex | One canonical address | Launch |
| ~~`media.coralfanatics.com.sg`~~ | Not used | Product photos are served by the shop at `coralfanatics.com.sg/media/…` from a **private** R2 bucket (`src/app/media/[...key]/route.ts`); the bucket has no public address or custom domain (launch checklist security gate). Corrected 3 Dec 2026 | — |
| `send.coralfanatics.com.sg` (+ `resend._domainkey`) | Resend records | Order emails sent from the shop domain; the existing apex SPF stays as it is | Phase 6 |
| `_dmarc` TXT | Copy the record added at Vodien (see "DMARC") | Email spoofing protection | Copied at the switch |
| Existing email records (table above) | Unchanged | Shop email keeps working | Copied at the switch |

## Open question: is there still a hosting plan? (29 Nov 2026)

Opening cPanel from the Vodien portal returned **"Can't initialize hosting cluster, maybe product don't setup."** This usually means the account has **no active hosting product** for this domain (expired, cancelled, never set up, or held under a different Vodien account). The DNS zone still lists cPanel records, which are probably left over from a past or separate plan.

To resolve:
1. **Ask the owner:** do they send or receive any email ending in `@coralfanatics.com.sg`?
2. **Ask Vodien support:** is there an active hosting/email product for `coralfanatics.com.sg`, and on which account?

**Current understanding (29 Nov 2026, to be confirmed):** email at `@coralfanatics.com.sg` is in use, and the hosting plan is probably on a **different Vodien account**. Plan accordingly: keep every mail record exactly as listed. To confirm cheaply:
- Send a test email to the owner's `@coralfanatics.com.sg` address and check it arrives without bouncing.
- Find out **whose Vodien account** holds the hosting/email plan. If it belongs to someone outside the shop (e.g. a past web designer), move it to the owner's account, because the shop must control its own email (brief §9).

| Answer | What we do |
|---|---|
| Email is used and hosting exists (another account) | Keep all mail records as planned; the hosting renewal stays a separate existing cost |
| Email is used but hosting has lapsed | Mail is likely already bouncing. Set up email properly (Google Workspace, Zoho Mail or a Vodien email plan) before or during the Cloudflare switch |
| No email on the domain | Drop all cPanel records at the switch. Lock the domain against spoofing (`v=spf1 -all`, DMARC `p=reject`) until order emails (Resend) are added in Phase 6. **No ongoing Vodien hosting cost** |

## DMARC (added at Vodien, before the Cloudflare switch)

> **Update:** since cPanel isn't available, add the record on the **same Vodien DNS page that lists the records**, not in cPanel. Without a working mailbox on the domain, leave out `rua=` for now: `v=DMARC1; p=none; adkim=r; aspf=r`. Reports sent to an outside address such as Gmail are usually discarded unless that domain authorises them. The report address is added after the Cloudflare switch, using Cloudflare's free DMARC Management.

DMARC tells receiving mail servers what to do with email that claims to be from `@coralfanatics.com.sg` but fails the SPF/DKIM checks, and sends the shop reports about who is sending as its domain.

**Record to add now in Vodien (cPanel → Zone Editor):**

| Field | Value |
|---|---|
| Type | TXT |
| Name | `_dmarc` (shows as `_dmarc.coralfanatics.com.sg`) |
| TTL | 14400 (same as the other records) |
| Value | `v=DMARC1; p=none; rua=mailto:REPORTS_ADDRESS; adkim=r; aspf=r` |

- `REPORTS_ADDRESS` is a shop mailbox that will receive daily XML reports, ideally a dedicated one such as `dmarc@coralfanatics.com.sg`. Once DNS moves to Cloudflare, switch `rua` to the address provided by Cloudflare's free DMARC Management, which turns the reports into a readable dashboard.
- `p=none` is **monitor only**: no email is blocked. This is deliberate, so nothing legitimate breaks while we learn who sends as the domain.

**Roll-out:**
1. **Now:** `p=none`. Watch reports for 2–4 weeks.
2. **When reports show only Vodien mail (and later Resend) passing:** change to `p=quarantine; pct=25`, then `pct=100`. Failing mail then goes to spam.
3. **Optional, later:** `p=reject`, which blocks spoofed mail outright.
4. **Before Resend sends order emails (Phase 6):** add Resend's DKIM/return-path records first, so order emails pass DMARC.

**Watch out for:** any other service that sends email "from" the shop address, such as a booking tool, a marketplace, or Gmail's "send mail as". Under `p=none` nothing changes, but those senders must be authorised before moving to quarantine.

**Check it worked** (after up to ~4 hours): look up `coralfanatics.com.sg` in any DMARC checker (e.g. MXToolbox "DMARC Lookup"). It should show `p=none` and the `rua` address.

## Domain ownership
The domain is **registered directly to the owner** (confirmed 29 Nov 2026). This meets the brief's ownership requirement: it belongs to the shop's owner, not the developer. To keep it safe:
- **Check the UEN.** `.com.sg` names normally require a Singapore business entity (UEN) on the registration. Confirm in Vodien that the shop's business name and UEN appear in the registrant details. If the domain is held purely in a personal name, ask Vodien about a change of registrant to the business.
- **Secure the account.** Auto-renew on, a renewal card that won't expire unnoticed, and a Vodien login email the owner controls long-term, with two-factor authentication enabled.
- **Keep the developer separate.** If the developer ever needs access, use a separate login or delegated access rather than shared credentials.

## Cloudflare switch checklist (account created 29 Nov 2026; developer has access)

Before the switch:
- [x] Screenshot the **current nameservers** in Vodien (the rollback plan). *Recorded 29 Nov 2026: `ns1.vodien.com`, `ns2.vodien.com`.*
- [x] Check **DNSSEC is off** at Vodien. *Verified 29 Nov 2026 (Verisign DNSSEC Analyzer: no DS records for coralfanatics.com.sg). At that check the registry still delegated to `ns1/ns2/ns3.vodien.com`, meaning the nameserver change was not yet published.* If it's on, switching nameservers makes the domain stop resolving.
- [x] Add the domain in Cloudflare (Free plan) and **compare records** against the table above. Quick scan often misses SRV, `_domainkey`, `_acme-challenge`, `_cpanel-dcv-test-record` and `_dmarc`, which must then be added by hand.
- [x] All records **DNS only (grey cloud)**. Delete `localhost`. *(Verified 29 Nov 2026: 28 records = 11 A, 1 CNAME, 1 MX, 5 SRV, 9 TXT incl. `_dmarc`; matches the Vodien zone.)*
- [ ] Do **not** enable Cloudflare Email Routing, which would replace the MX records.

Switch:
- [x] Vodien → domain → nameservers → custom → the two Cloudflare nameservers. *Done 29 Nov 2026: `hope.ns.cloudflare.com`, `tadeo.ns.cloudflare.com`.*
  - Vodien then shows "Update your name servers to activate Account Manager DNS". This is **expected; ignore it**. It only means Vodien's own DNS zone is no longer used. Keep that old zone, unedited, as a backup copy for rollback. **From now on all DNS changes are made in Cloudflare, not Vodien.**
- [ ] Cloudflare → "Check nameservers"; wait for the **Active** status.

After activation:
- [ ] Email received (send a test from Gmail), email sent (reply), webmail opens.
- [ ] Turn on DMARC Management in Cloudflare (it adds its report address to `_dmarc`).
- [ ] Optional: enable DNSSEC in Cloudflare and add the DS record at Vodien.

Rollback: set the nameservers back to `ns1.vodien.com` and `ns2.vodien.com`.

## Steps (zero-downtime switch)
1. Shop owner creates a Cloudflare account with the shop's email.
2. Add `coralfanatics.com.sg` to Cloudflare (Free plan). Compare the imported records with the table above. Add anything missing, especially the SPF, DKIM, SRV and DCV records. Delete `localhost`.
3. Set **every** imported record to **DNS only (grey cloud)**. Day one then behaves exactly like today.
4. In Vodien, replace the nameservers with the two Cloudflare nameservers shown.
5. Wait for activation (usually a few hours; allow up to 24–48h for .sg).
6. Test: send and receive an email, and open webmail.
7. Later phases: add `staging.` (an A record to the droplet, proxied) and the Resend records (no `media.`: photos are served by the shop). The step-by-step sheet with every value: `docs/runbooks/cloudflare-setup.md`. On launch day, point `@` and `www` to the DigitalOcean server and turn the proxy on for those two names only.

## Staging and launch on one server (decided 7 Dec 2026)

The developer created the shop's droplet on 7 Dec 2026 (Ubuntu 24.04, SGP1, 2 GB) and decided, to keep the cost to that one server, that it runs first as the pre-launch site at `staging.coralfanatics.com.sg` (Cloudflare Access, not indexable, HitPay sandbox) and becomes the live shop on launch day with the same database, photo bucket and data. DNS on launch day: the apex and `www` become proxied A records to the droplet (the preview Worker's custom domain and its Access application come off the apex first), and the `staging` record is deleted. The droplet's IP address is kept out of this repository. Steps: `docs/runbooks/launch-switch.md`; the records: `docs/runbooks/cloudflare-setup.md`, section 2.
