#!/bin/bash
set -euo pipefail
umask 077
export PATH=/snap/bin:/usr/local/bin:$PATH
f=$(mktemp /var/tmp/revest.XXXXXXXX)
trap 'unlink "$f"' EXIT
runuser -u postgres -- pg_dump -Fc --no-privileges --no-owner revest_hm_prod > "$f"
pg_restore --list "$f" >/dev/null
sha=$(sha256sum "$f"|cut -d' ' -f1)
aws s3 cp "$f" "s3://${REVEST_BACKUP_BUCKET:?dedicated bucket required}/db/$(date -u +%Y%m%dT%H%M%SZ).dump" --region ap-northeast-1 --sse AES256 --metadata sha256="$sha" --only-show-errors
touch /var/lib/revest-backup-ok
