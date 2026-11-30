# 0001: Prisma 7 with the pg driver adapter

**Status:** accepted, 30 Nov 2026 (Phase 2)

## Context
The agreed stack uses PostgreSQL and Prisma (Deliverable 9). Prisma 7 is the current stable line; it moves database URLs into `prisma.config.ts`, generates the client into the repo (`src/generated/prisma`, gitignored) and connects through a driver adapter instead of a bundled query engine. Some of Deliverable 8's rules (CHECK constraints) can't be written in the Prisma schema.

## Decision
- Prisma 7.10.1, pinned, with `@prisma/adapter-pg` (node-postgres). One client per process in `src/lib/db.ts`, marked `server-only`.
- Schema v1 in `prisma/schema.prisma` covers every Deliverable 8 entity plus the Better Auth tables, `LoginFailure` and `UserToken`.
- Integrity rules Prisma can't express live in the hand-written `*_integrity` migration (CHECKs and starting sequence rows). Indexes Prisma can express (GIN, trigram) stay in the schema so later diffs don't try to drop them. "A specimen is sold at most once" is a unique `soldOrderItemId` (Postgres allows many NULLs, so it equals the partial index in Deliverable 8 §4).
- Tests use `prisma migrate deploy` and empty tables only in a database whose name ends in `_test`. Prisma refuses `migrate reset` when an AI agent runs it, so the repo has no reset script.

## Consequences
- `npm install` runs `prisma generate`. `DATABASE_URL` must be set for Prisma commands (`.env` locally, env vars in CI and production).
- `npm audit` currently reports a dev-only issue in the Prisma CLI's `effect` dependency; recheck on each Prisma update.
