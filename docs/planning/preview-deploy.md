# Private client preview on Cloudflare Pages

> **Note (3 Dec 2026):** the preview was in the end hosted as a Cloudflare **Worker** named `coralfanatics` with `coralfanatics.com.sg` as its custom domain (`docs/HANDOVER.md`), not the Pages project described below. Removing it from the apex at launch: `docs/runbooks/cloudflare-setup.md`, section 2.
>
> **Frozen (30 Nov 2026):** the preview shows the owner-approved Phase 1 design, commit `6220c0c` (tag `Phase1-Approved`). Phase 2 work is not pushed to the preview branch, and the static export (`npm run build:preview`) is retired on the work branch. The preview is replaced by the staging server in Phase 7.

**Goal:** the clickable prototype at `https://coralfanatics.com.sg`, visible only to approved people (owner, developer), redeployed automatically on every push. **Cost: S$0** (Cloudflare Pages Free and Zero Trust Free, up to 50 users). Production later moves to the DigitalOcean server per Deliverable 9; this preview is for review only.

The repo builds a static version with `npm run build:preview` (output in `out/`). Every page is pre-rendered, photos are pre-resized to WebP, and search, bag, checkout and confirmation run in the browser with sample data.

## 1. Create the Pages project (can be done before the domain is Active)
1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** → **Import an existing Git repository** (Connect to Git).
2. Authorise GitHub and give access **only** to `coralfanatics`.
3. Settings:
   | Setting | Value |
   |---|---|
   | Project name | `coral-fanatics-preview` |
   | Production branch | `claude/coral-fanatics-planning-6vlqq6` (change to `main` later) |
   | Framework preset | **None** (not "Next.js") |
   | Build command | `npm run build:preview` |
   | Build output directory | `out` |
   | Environment variable | `NODE_VERSION` = `22` |
4. **Save and Deploy.** The first build takes a few minutes and gives a `…pages.dev` address.

## 2. Lock it down with Cloudflare Access (before adding the domain)
1. Dashboard → **Zero Trust**. The first time, pick a team name and the **Free** plan (Cloudflare may ask for a card; the Free plan is S$0).
2. **Access → Applications → Add an application → Self-hosted.**
   - Name: `Coral Fanatics preview`
   - Domains: `coralfanatics.com.sg`, `www.coralfanatics.com.sg` and `coral-fanatics-preview.pages.dev`
   - Policy: **Allow**, Include → **Emails**: the owner's email and the developer's email
   - Login method: **One-time PIN** (default). Visitors type their email and get a code.
3. In the Pages project → **Settings → General**, also turn on the **access policy for preview deployments**.

## 3. Point the domain at the preview (after the domain shows Active)
1. **First, tidy SPF.** The record contains `+a`, which authorises "whatever the main domain points to" to send email. Once the domain points to Cloudflare Pages, that would include Cloudflare's servers. Edit the root TXT record to:
   `v=spf1 ip4:101.100.228.12 +mx +ip4:101.100.211.41 include:_spf.vodien.com ~all`
   (the same as before minus `+a`; the mail server is still covered by `+mx` and its explicit IP).
2. Pages project → **Custom domains → Set up a custom domain** → `coralfanatics.com.sg`. Cloudflare replaces the old root A record (`101.100.211.41`, no website) with the Pages record. Then add `www.coralfanatics.com.sg` the same way.
3. **Do not touch** `mail`, `webmail`, `autoconfig`, `autodiscover`, the MX, SRV or other TXT records. Email stays on Vodien.

## 4. Check
- In a private browser window, open `coralfanatics.com.sg`. You should see the Cloudflare Access sign-in, not the site.
- Sign in with an allowed email and the one-time PIN. The prototype loads.
- Send and receive a test email to confirm mail is unaffected.

## Updating
Every push to the production branch rebuilds and redeploys automatically (Free plan: 500 builds/month). To add a reviewer, add their email to the Access policy.
