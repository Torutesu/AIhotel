# Backend production image (multi-stage build).
#
# This is a pnpm monorepo, so the build context MUST be the repository root:
#   docker build -f docker/backend.Dockerfile -t hotel-revenue-backend .
#
# Data storage is intentionally cloud-agnostic: the app only reads
# DATABASE_URL at runtime (see backend/.env.example) and does not depend on
# any AWS/GCP SDK, so the same image works against AWS RDS, GCP Cloud SQL,
# or any other managed/self-hosted PostgreSQL instance.
#
# Runtime environment variables (all read via backend/src/lib/config.ts):
#   DATABASE_URL, JWT_SECRET (>= 32 chars), FRONTEND_URL (comma separated),
#   TRUST_PROXY (e.g. 1 behind a single load balancer), PORT (default 3001),
#   BACKEND_PROXY_SECRET (optional shared secret with the Next.js proxy — R-2-3)
#   MIGRATE_ON_START=true  -> run `prisma migrate deploy` before starting.
#                             Leave unset when migrations are applied by a
#                             separate job (recommended with multiple replicas).

# ---------------------------------------
# Stage 1: install workspace dependencies
# ---------------------------------------
FROM public.ecr.aws/docker/library/node:22-slim AS deps
RUN corepack enable
WORKDIR /app

# Prisma's query engine needs openssl on Debian-based images.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

# Only copy manifests first so `pnpm install` is cached unless deps change.
# pnpm-workspace.yaml lists frontend/backend/shared, so all three
# package.json files must be present for the workspace install to resolve,
# even though this image only ships the backend.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY backend/package.json ./backend/package.json
COPY shared/package.json ./shared/package.json
COPY frontend/package.json ./frontend/package.json

RUN pnpm install --frozen-lockfile

# ---------------------------------------
# Stage 2: build backend (prisma generate + tsc)
# ---------------------------------------
FROM deps AS build
WORKDIR /app

COPY backend ./backend
COPY shared ./shared

# `pnpm --filter backend build` builds shared (dist/), then runs `prisma generate && tsc -p tsconfig.build.json`
RUN pnpm --filter backend build

# ---------------------------------------
# Stage 3: production-only deployment
# ---------------------------------------
FROM build AS deploy
WORKDIR /app

# backend と workspace 依存（shared）だけを production dependencies で固める。
# frontend・e2e・pc-agent、テスト・lint 用の devDependencies は入れない。
# prisma CLI は `migrate deploy` で使うため backend の production dependency に置く。
RUN rm -rf /app/.deploy \
  && pnpm --filter @hotel-revenue-system/backend deploy /app/.deploy --prod --legacy \
  && cd /app/.deploy \
  && ./node_modules/.bin/prisma generate

# ---------------------------------------
# Stage 4: runtime image
# ---------------------------------------
FROM public.ecr.aws/docker/library/node:22-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

# pnpm deploy の出力は backend/node_modules の中に shared も含めて自己完結している。
# ルートの node_modules・frontend の依存はコピーしない。prisma/ は schema + migrations、
# assets/ は PDF の日本語フォントに使う。
COPY --from=deploy --chown=node:node /app/.deploy/package.json ./backend/package.json
COPY --from=deploy --chown=node:node /app/.deploy/node_modules ./backend/node_modules
COPY --from=deploy --chown=node:node /app/.deploy/dist ./backend/dist
COPY --from=deploy --chown=node:node /app/.deploy/prisma ./backend/prisma
COPY --from=deploy --chown=node:node /app/.deploy/assets ./backend/assets
COPY --chown=node:node docker/backend-entrypoint.sh /app/backend/entrypoint.sh
COPY --chown=node:node docker/database-url.mjs /app/backend/database-url.mjs

# Local report storage (STORAGE_DRIVER=local) must be writable by the app user.
RUN mkdir -p /app/backend/storage && chown -R node:node /app/backend/storage \
  && chmod +x /app/backend/entrypoint.sh

WORKDIR /app/backend
USER node

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/livez').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# DATABASE_URL, JWT_SECRET etc. are supplied at deploy time via the
# platform's secret manager / env injection — no cloud SDK is baked in.
ENTRYPOINT ["sh", "/app/backend/entrypoint.sh"]
