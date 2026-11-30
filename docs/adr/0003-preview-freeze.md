# 0003: Freeze the Cloudflare preview at the approved design

**Status:** accepted, 30 Nov 2026 (developer's choice, "approach A")

## Context
The owner approved the Phase 1 design as shown on the Cloudflare preview (a static export). From Phase 2 the app needs a server and a database, which a static export can't provide.

## Decision
- The preview branch `claude/coral-fanatics-planning-6vlqq6` stays at commit `6220c0c` (tag/release `Phase1-Approved`) until the Phase 7 staging server. Phase 2 work goes only to the work branch.
- The static export (`build:preview`, image variants, `_headers` writer, static server, custom image loader) is retired on the work branch. Security headers are sent by `next.config.ts`; the journeys check them on live responses.
- The real admin is shown locally and through screenshots, so there are no new running costs before Phase 7.

## Consequences
- If Cloudflare builds non-production branches, those builds fail; the live preview is unaffected. The owner can turn those builds off.
