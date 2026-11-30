# 0002: Better Auth, invite-only, with our own limiter and links

**Status:** accepted, 30 Nov 2026 (Phase 2)

## Context
Staff and owner logins need: no public sign-up, two-factor login for Owner and Developer, 12-hour idle and 7-day absolute sessions, a login limit of 5 tries per 15 minutes, and no email sending until Phase 6 (Deliverable 9 §3).

## Decision
- Better Auth 1.7.29 for passwords, sessions (httpOnly cookies) and TOTP (two-factor plugin, 10 backup codes). Sign-up is disabled. Role, status, grants and two-factor-required are user fields with `input: false`, so Better Auth's own endpoints can't change them.
- **Deny by default:** only the Better Auth endpoints the admin uses are reachable (`/get-session`, `/sign-out`, `/sign-in/email`, `/two-factor/enable`, `/two-factor/verify-totp`, `/two-factor/verify-backup-code`); every other endpoint answers 404, so users change only through our audited server actions.
- Our hooks around every password or code check (sign-in, two-factor setup, code verification) add: email normalisation, a Postgres-backed limiter (5 attempts per IP+email pair, 20 per IP, per 15 minutes, no account-wide lock) that records each attempt *before* the check so parallel requests can't slip under it, refusal of disabled users and of sessions older than 7 days, one audit row per block, and no "trust this device".
- The visitor's IP comes from `TRUSTED_IP_HEADER` when set (production behind Cloudflare: `cf-connecting-ip`), otherwise the right-most `X-Forwarded-For` entry, never the client-supplied first one.
- Better Auth's own two-factor lockout (10 wrong codes lock that account's code step for 15 minutes) is kept: only someone who already has the password can trigger it, and it stops code-guessing spread across many IPs.
- Invites and password resets are our own one-time links (`UserToken`, SHA-256 hashed, 72 h / 2 h), shown once to the Owner to send by hand. Reset links never clear two-factor login. Open links are revoked when the person's role or access changes, and links someone created are revoked when they lose the right to create them.
- The first Owner comes from `npm run admin:create-owner`; a lost Owner device and lost backup codes are recovered only with `npm run admin:reset-two-factor` on the server. Both are audited.
- The 7-day absolute limit and disabled-user check run in `getActor` on every request, from the database.

## Consequences
- Phase 6 can switch links to email without changing the token model.
- Better Auth's built-in limiter stays on (database storage) for other auth endpoints.
