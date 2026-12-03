# syntax=docker/dockerfile:1
# Coral Fanatics production images (Phase 7). Built in CI or on a build machine, never on the 2 GB droplet
# (a Next.js build can need more memory than the server has). Two targets:
#   docker build --target app    -t coralfanatics-app .      the shop (Next.js standalone server), the default
#   docker build --target worker -t coralfanatics-worker .   the background worker, and the tools for one-off jobs
#                                                            (prisma migrate deploy, admin:create-owner, admin:reset-two-factor)
# SITE_INDEXABLE is read when the shop is built (the robots header is fixed in the build): pass
#   --build-arg SITE_INDEXABLE=true   for the launch build only.
# CF_ANALYTICS_TOKEN (optional, Cloudflare Web Analytics) is read then too: the CSP allows Cloudflare's beacon only
# when it is set. It is a public site token (it is written into every shop page), so a build argument is fine.
# Both images run as the unprivileged "node" user (uid 1000) and hold no secrets: settings come from
# deploy/.env.production at run time (deploy/docker-compose.prod.yml).

# Pinned to a minor version, so a rebuild (a rollback, a fix) gets the same Node. Raise it on purpose, e.g. monthly.
ARG NODE_IMAGE=node:22.23-bookworm-slim

# ── base: Node 22 (the version in .node-version and CI) on Debian bookworm, glibc linux-x64 ──
FROM ${NODE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# ── deps: every dependency from the lockfile ──
# openssl first: Prisma's migration engine links libssl, and the engine download picks its build by the openssl it finds.
# postinstall then runs prisma generate (into src/generated) and fetches that engine and sharp's linux-x64 binary.
# prisma.config.ts insists on a DATABASE_URL to load: a placeholder that is never connected to, set for this one
# command only, so it is in no image. (The app image needs neither openssl nor the engine: Prisma 7 talks to
# PostgreSQL through pg, and Node has its own certificate roots for HitPay, Resend and R2.)
FROM base AS deps
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN DATABASE_URL=postgresql://build@localhost:5432/build npm ci --no-audit --no-fund

# ── builder: next build with output "standalone" (next.config.ts) ──
# src/env.ts needs these three to load while pages are collected. They are placeholders for this command only:
# nothing connects to the database during the build (every database page is dynamic), and no secret is baked in.
FROM deps AS builder
ARG SITE_INDEXABLE=false
ARG CF_ANALYTICS_TOKEN=
COPY . .
RUN DATABASE_URL=postgresql://build@localhost:5432/build \
    BETTER_AUTH_SECRET=build-time-placeholder-not-used-at-run-time \
    BETTER_AUTH_URL=http://localhost:3000 \
    SITE_INDEXABLE=${SITE_INDEXABLE} \
    CF_ANALYTICS_TOKEN=${CF_ANALYTICS_TOKEN} \
    npm run build \
  && find .next -name "*.map" -delete

# ── worker: the background worker, plus the tools for one-off jobs ──
# It keeps the full node_modules from deps: the worker runs TypeScript through tsx, and migrations need the Prisma CLI
# and its engine, which are dev dependencies. It serves no web traffic and publishes no port.
FROM deps AS worker
ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
USER node
# tsx passes SIGTERM on, so the worker finishes its run and stops (stop_grace_period in the compose file).
CMD ["node_modules/.bin/tsx", "--require", "./scripts/server-only-shim.cjs", "scripts/worker.ts"]

# ── app: the shop, last so a plain docker build makes it ──
# Only the standalone server (its own pruned node_modules, with the Prisma client, pg and sharp's linux-x64 binary),
# the browser files and public/. No dev dependencies, no source maps, no source. The files are owned by root and
# read-only to the app; only .next/cache is writable.
FROM base AS app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
RUN mkdir -p .next/cache && chown node:node .next/cache
USER node
EXPOSE 3000
# /api/health answers 200 when the database is up, 503 when it isn't, 429 when its rate limit is reached (still alive).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/health`).then((r) => process.exit(r.status === 200 || r.status === 429 ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.js"]
