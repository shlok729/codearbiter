# syntax=docker/dockerfile:1
# Production images, one target each: api, judge-worker, web and migrate.
# Build them all with scripts/build-images.sh. The sandbox images are separate
# (docker/sandboxes).
#
# The servers run their TypeScript sources directly (D20). Node does not do that
# below node_modules, so the images keep the workspace layout.

FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS base
WORKDIR /app

FROM base AS workspace
# The store is a cache mount, which leaves it out of the images. One install runs at
# a time: together they would each ask the registry about every package.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true \
    pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY --parents apps/*/package.json packages/*/package.json ./
# The database package generates its client when it is installed.
COPY packages/database/prisma.config.ts packages/database/
COPY packages/database/prisma/schema.prisma packages/database/prisma/

FROM workspace AS server-dependencies
# Installed only to generate the client, and as optional peers of it. Migrations
# have an image of their own.
ENV CLI_ONLY="prisma@* @prisma+engines@* @prisma+studio-core* @prisma+dev@* @prisma+query-plan-executor* \
    @electric-sql+pglite* effect@* typescript@* react-dom@* react@* elkjs@* remeda@*"

FROM server-dependencies AS api-dependencies
RUN --mount=type=cache,id=codearbiter-pnpm,target=/pnpm,sharing=locked \
    pnpm install --prod --frozen-lockfile --filter '@codearbiter/api...' \
 && cd node_modules/.pnpm && rm -rf $CLI_ONLY

FROM server-dependencies AS worker-dependencies
RUN --mount=type=cache,id=codearbiter-pnpm,target=/pnpm,sharing=locked \
    pnpm install --prod --frozen-lockfile --filter '@codearbiter/judge-worker...' \
 && cd node_modules/.pnpm && rm -rf $CLI_ONLY

FROM base AS api
ENV NODE_ENV=production
COPY --from=api-dependencies /app ./
COPY packages/shared/src packages/shared/src
COPY packages/database/src packages/database/src
COPY apps/api/src apps/api/src
WORKDIR /app/apps/api
USER node
CMD ["node", "src/main.ts"]

# The worker and the publisher (`node src/publisher.ts`).
FROM base AS judge-worker
ENV NODE_ENV=production
# The runner drives the host's Docker through its client (D21).
COPY --from=docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 \
    /usr/local/bin/docker /usr/local/bin/docker
COPY --from=worker-dependencies /app ./
# Read by the docker client, not by the daemon, so it is needed here.
COPY docker/sandbox-config/seccomp.json docker/sandbox-config/
COPY packages/shared/src packages/shared/src
COPY packages/database/src packages/database/src
COPY packages/judge-core/src packages/judge-core/src
COPY packages/runner/src packages/runner/src
COPY apps/judge-worker/src apps/judge-worker/src
WORKDIR /app/apps/judge-worker
USER node
CMD ["node", "src/worker.ts"]

# Applies migrations, and creates the first admin with `node prisma/seed.ts`.
FROM workspace AS migrate
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,id=codearbiter-pnpm,target=/pnpm,sharing=locked \
    pnpm install --prod --frozen-lockfile --filter '@codearbiter/database...'
COPY packages/shared/src packages/shared/src
COPY packages/database packages/database
WORKDIR /app/packages/database
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM workspace AS web-build
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_OUTPUT=standalone
RUN --mount=type=cache,id=codearbiter-pnpm,target=/pnpm,sharing=locked \
    pnpm install --frozen-lockfile --filter '@codearbiter/web...'
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @codearbiter/web build

FROM base AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=web-build /app/apps/web/.next/standalone ./
COPY --from=web-build /app/apps/web/.next/static apps/web/.next/static
USER node
CMD ["node", "apps/web/server.js"]
