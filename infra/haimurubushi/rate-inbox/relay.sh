#!/bin/bash
set -euo pipefail
umask 077
base=/usr/local/lib/revest/rate-inbox
cd /var/lib/revest-rate-inbox
exec 8>relay.lock
flock -n 8
day=$(TZ=Asia/Tokyo date +%Y%m%d)
run=(systemd-run --quiet --pipe --wait --collect -p MemoryMax=192M -p RuntimeMaxSec=90 -p ProtectSystem=strict -p NoNewPrivileges=yes -p PrivateTmp=yes -p ProtectHome=yes)
exchange(){
  "${run[@]}" -p DynamicUser=yes -p LoadCredential=identity:/var/lib/revest-rate-inbox/identity /bin/bash "$base/exchange.sh" "$@"
}
worker(){
  "${run[@]}" -p User=revest -p WorkingDirectory=/opt/revest/backend -p EnvironmentFile=/etc/revest/prod-api -p EnvironmentFile=/etc/revest/dgap-920a911 -p EnvironmentFile=/etc/revest/hm-tl-tap-1231 /usr/local/bin/node "$base/inbox.mjs" "$1"
}
case "$1" in
  plan)
    worker plan > plan.tmp
    python3 -c 'import json,sys; r=json.load(open("plan.tmp")); assert r["request"]==sys.argv[1] and len(r["tasks"])<=12; print("open",len(r["tasks"]))' "$day"
    exchange plan < plan.tmp
    mv plan.tmp request.json
    ;;
  receive)
    id=$(python3 -c 'import json,sys; r=json.load(open("request.json")); assert r["request"]==sys.argv[1]; print(r["request"] if r["tasks"] else "empty")' "$day")
    [[ "$id" != empty ]] || exit 0
    exchange receive "$id" > result.tmp
    python3 -c 'import json;print(json.dumps(dict(req=json.load(open("request.json")),result=json.load(open("result.tmp")))))' | worker receive
    ;;
  *) exit 2;;
esac
