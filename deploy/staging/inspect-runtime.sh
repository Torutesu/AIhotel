set -eu
python3 - <<'PY'
import subprocess,json,pathlib
pid=subprocess.check_output(['systemctl','show','revest-backend.service','-p','MainPID','--value'],text=True).strip()
env=dict(x.split('=',1) for x in pathlib.Path('/proc/'+pid+'/environ').read_text().split('\0') if '=' in x)
print(json.dumps({'source':'running backend process','mfaKeyConfigured':bool(env.get('MFA_ENCRYPTION_KEY')),'mailDriver':env.get('MAIL_DRIVER','unset'),'smtpConfigured':bool(env.get('SMTP_HOST')),'alertEmailsConfigured':bool(env.get('INTEGRATION_ALERT_EMAILS')),'alertWebhookConfigured':bool(env.get('INTEGRATION_ALERT_WEBHOOK_URL'))}))
print('env_file_references='+subprocess.check_output(['systemctl','show','revest-backend.service','-p','EnvironmentFiles','--value'],text=True).strip())
PY
runuser -u postgres -- psql -qAt -d revest -c 'SELECT count(*) AS users, count(*) FILTER (WHERE "mfaEnabled") AS mfa_enabled FROM "User";'
runuser -u postgres -- psql -qAt -d revest -c 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;'
systemctl list-timers --all --no-pager | grep -E 'revest|backup' || true
find /var/backups /opt/revest -maxdepth 3 -type f \( -name '*.dump' -o -name '*.sql.gz' -o -name '*backup*.sh' \) -printf '%p %s bytes\n'

