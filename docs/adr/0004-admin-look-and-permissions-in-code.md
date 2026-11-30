# 0004: Admin in Deep sea; permissions in code, checked on the server

**Status:** accepted, 30 Nov 2026 (admin look approved by the owner from screenshots)

## Context
The admin kept its rev 2 light look through Phase 1. Deliverable 6 §10 fixes three roles with a few configurable Staff permissions, and the ownership rules (the Owner is the top authority).

## Decision
- **Look:** every admin screen uses the storefront's Deep sea tokens (Hanken body, Newsreader titles, gold primary buttons, `field` borders), with small shadcn/ui-style components in `src/components/ui/` written by hand (running the shadcn installer would rewrite the shared stylesheet). Prototype screens show which phase builds them.
- **Permissions:** `src/modules/auth/permissions.ts` holds the role matrix and `canManageUser` (pure, unit-tested against the §10 table). Staff toggles live in `Setting['staffPermissions']` (publish on; revenue and price changes off by default).
- **Enforcement:** every page under `src/app/admin/(app)/` calls `requirePermission` (refused URLs are 404); every server action resolves the actor and calls a service function that re-checks the rules inside a transaction and writes the audit log. A unit test fails the build if a page or action skips its guard. Menu visibility is cosmetic only.
- **Who manages whom:** only an Owner manages Owner and Developer accounts; a Developer can be granted Staff management only; there is always one active Owner; nobody changes their own role; an Owner's two-factor login is reset only on the server.

## Consequences
- Adding an admin page means adding its permission check (the guard test enforces it).
- The Phase 6 Settings screen edits `staffPermissions`; no schema change is needed.
