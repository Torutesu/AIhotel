#!/bin/sh
# Backend container entrypoint.
#
#   （引数なし）       API サーバーを起動する
#   migrate            マイグレーションを適用して終了する（リリース時に別ジョブで1回だけ実行 — #86）
#   job <name>         dist/jobs/<name>.js を1回実行して終了する（例: job daily — #83）
#
# MIGRATE_ON_START=true のときだけ、API サーバーの起動前にマイグレーションを適用する。
# 複数レプリカ構成では、マイグレーションは別ジョブで 1 回だけ実行し、この変数は未設定にする。
set -eu

# 「sh /app/backend/entrypoint.sh job daily」のようにコマンド全体を渡すスケジューラ（Render の Cron Job など）でも
# 「job daily」だけを渡すスケジューラでも同じに動くよう、先頭のスクリプト呼び出しを読み飛ばす
if [ "${1:-}" = "sh" ] && [ "${2:-}" = "/app/backend/entrypoint.sh" ]; then
  shift 2
fi

# DB の接続情報を分けて渡されたとき（AWS の RDS — パスワードの自動ローテーションに追従するため #139）は、
# ここで DATABASE_URL を組み立てる。DATABASE_URL が設定されていればそちらを使う。
# 組み立てに失敗したら（必須の値が無い）、set -e でここで止まる
if [ -z "${DATABASE_URL:-}" ] && [ -n "${DB_HOST:-}" ]; then
  DATABASE_URL="$(node /app/backend/database-url.mjs)"
  export DATABASE_URL
fi

if [ "${1:-}" = "migrate" ]; then
  exec npx prisma migrate deploy
fi

if [ "${1:-}" = "job" ]; then
  name="${2:-}"
  case "$name" in
    ''|*[!a-z0-9-]*)
      echo "[entrypoint] usage: job <name>（英小文字・数字・ハイフンのみ）" >&2
      exit 64
      ;;
  esac
  if [ ! -f "dist/jobs/${name}.js" ]; then
    echo "[entrypoint] job not found: ${name}" >&2
    exit 64
  fi
  # ジョブの終了コードをそのまま返す（1 = いずれかのホテルで失敗。スケジューラ側で検知する）
  exec node "dist/jobs/${name}.js"
fi

if [ "${MIGRATE_ON_START:-false}" = "true" ]; then
  echo "[entrypoint] applying migrations (MIGRATE_ON_START=true)"
  npx prisma migrate deploy
fi

exec node dist/index.js
