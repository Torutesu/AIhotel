#!/bin/bash
set -eu
ok=1
for path in 3001/readyz 3000/ 20241/ready;do
 curl -fsS --max-time 8 -o /dev/null "http://127.0.0.1:$path" || ok=0
done
systemctl is-active --quiet nginx || ok=0
test -n "$(find /var/lib -maxdepth 1 -name revest-backup-ok -mmin -90 -print)" || ok=0
test "$(df --output=pcent /opt | tail -1 | tr -dc '0-9')" -lt 85 || ok=0
/snap/bin/aws cloudwatch put-metric-data --region ap-northeast-1 --namespace Revest/Haimurubushi --metric-name Ready --value "$ok"
echo "Ready=$ok"
