#!/bin/bash
set -euo pipefail
test "${CODEBUILD_PROJECT_NAME:-}" = revest-stg-ingest || [[ "$CODEBUILD_BUILD_ID" == revest-stg-ingest:* ]]
pgbin=$(dirname "$(find /tmp/pg -name initdb -type f -print -quit)")
useradd -m smokeuser
chmod +x "$pgbin"/*
runuser -u smokeuser -- "$pgbin/initdb" -D /home/smokeuser/db -A trust -U smoke -E UTF8 --locale=C
runuser -u smokeuser -- "$pgbin/pg_ctl" -D /home/smokeuser/db -o '-h 127.0.0.1 -p 55479' -l /home/smokeuser/pg.log -w start
trap 'runuser -u smokeuser -- "$pgbin/pg_ctl" -D /home/smokeuser/db -m fast stop' EXIT
export DATABASE_URL='postgresql://smoke@127.0.0.1:55479/postgres?schema=public'
pnpm --filter backend db:generate
pnpm --filter backend db:migrate:prod
REQUIRE_DB_TESTS=1 pnpm --filter backend exec vitest run src/integration/reservationCapture.integration.test.ts --reporter=verbose
pnpm --filter backend build
cp infra/staging-smoke/send.mjs backend/staging-send.mjs
export NODE_ENV=test MAIL_DRIVER=memory LOG_LEVEL=fatal
JWT_SECRET=$(openssl rand -hex 32)
export JWT_SECRET
node backend/staging-send.mjs
