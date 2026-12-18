# Frontend production image (multi-stage build).
#
# This is a pnpm monorepo, so the build context MUST be the repository root:
#   docker build -f docker/frontend.Dockerfile -t hotel-revenue-frontend .
#
# This image builds with NEXT_STANDALONE=true, so the runtime image ships only
# the traced production dependencies and runs the generated server.js. The
# full workspace node_modules (including devDependencies) stays in the build stage.
#
# Environment variables:
#   BACKEND_URL           (runtime, server-side) origin that the /api/* route
#                         handler (app/api/[...path]/route.ts) proxies to, e.g.
#                         http://backend:3001. Read on every request, so one image
#                         works for every environment. Browser code always calls
#                         same-origin /api/*, so no CORS configuration is needed.
#   TRUSTED_PROXY_HOPS    (runtime, optional) number of trusted proxies in front of
#                         Next.js, used to resolve the client IP sent to the backend
#                         (default 1). See README "クライアント IP の扱い".
#   BACKEND_PROXY_SECRET  (runtime, optional) shared secret sent only by this proxy
#                         to backend /api/v1 (must match backend — R-2-3).
#   NEXT_PUBLIC_DEMO_MODE (build-time, optional) "true" enables the demo fallback
#                         that shows sample data when the backend is unreachable.
#                         Leave unset for real deployments.

# ---------------------------------------
# Stage 1: install workspace dependencies
# ---------------------------------------
FROM public.ecr.aws/docker/library/node:22-slim AS deps
RUN corepack enable
WORKDIR /app

# pnpm-workspace.yaml lists frontend/backend/shared, so all three
# package.json files must be present for the workspace install to resolve,
# even though this image only ships the frontend.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY frontend/package.json ./frontend/package.json
COPY shared/package.json ./shared/package.json
COPY backend/package.json ./backend/package.json

RUN pnpm install --frozen-lockfile

# ---------------------------------------
# Stage 2: build frontend (next build)
# ---------------------------------------
FROM deps AS build
WORKDIR /app

COPY frontend ./frontend
COPY shared ./shared

ARG NEXT_PUBLIC_DEMO_MODE
ENV NEXT_PUBLIC_DEMO_MODE=${NEXT_PUBLIC_DEMO_MODE}
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_STANDALONE=true

RUN pnpm --filter frontend build

# ---------------------------------------
# Stage 3: runtime image
# ---------------------------------------
FROM public.ecr.aws/docker/library/node:22-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# standalone の server.js は HOSTNAME を listen アドレスに使う。Docker がコンテナ名を入れると
# ループバックのヘルスチェックに応答しなくなるため、明示的に全インターフェースで待つ
ENV HOSTNAME=0.0.0.0

# standalone には server.js と、Next.js が本番実行に必要と判断した最小限の
# node_modules だけが入る（devDependencies は入らない）。静的アセットと public は
# standalone に含まれないため、Next.js の公式手順どおり別途コピーする。
COPY --from=build --chown=node:node /app/frontend/.next/standalone ./
COPY --from=build --chown=node:node /app/frontend/.next/static ./frontend/.next/static
COPY --from=build --chown=node:node /app/frontend/public ./frontend/public

WORKDIR /app/frontend
USER node

EXPOSE 3000

# ページを描画しない軽いパス（#139）。ALB のヘルスチェックも同じ /livez を使う
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/livez').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# BACKEND_URL is read at runtime by the /api/* route handler (not by rewrites(),
# which would bake the build-time value into routes-manifest.json).
CMD ["node", "server.js"]
