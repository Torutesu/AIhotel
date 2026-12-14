"""Restore only into a fresh database on the disposable EC2, then run API MFA.
Requires the snapshot copy mounted read-only at /mnt/qa-backup.
"""
import hashlib
import json
import os
import pathlib
import secrets
import subprocess
import time

backup = pathlib.Path('/mnt/qa-backup/var/tmp/revest-cross-host-qa-20261211')
target = 'revest_qa_restore_20261211_2'

def run(args, **kwargs):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, **kwargs)

def sql(db, query):
    return run(['runuser', '-u', 'postgres', '--', 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', query]).strip()

assert ',ro,' in ',' + run(['findmnt', '-n', '-o', 'OPTIONS', '/mnt/qa-backup']).strip() + ','
assert sql('postgres', "SELECT count(*) FROM pg_database WHERE datname='" + target + "'") == '0'
dump = backup / 'database.dump'
assert hashlib.sha256(dump.read_bytes()).hexdigest() == (backup / 'dump.sha256').read_text()
password = secrets.token_hex(32)
# Feed SQL on stdin so the generated password never enters command arguments/logs.
subprocess.run(['runuser', '-u', 'postgres', '--', 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres'],
               input="CREATE ROLE revest_qa_restore_app LOGIN PASSWORD '" + password + "';\n", text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
run(['runuser', '-u', 'postgres', '--', 'createdb', '--owner=revest_qa_restore_app', target])
started = time.monotonic()
with dump.open('rb') as inp:
    subprocess.run(['runuser', '-u', 'postgres', '--', 'pg_restore', '--exit-on-error', '--no-owner', '--no-acl', '--role=revest_qa_restore_app', '-d', target], stdin=inp, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
restore_seconds = round(time.monotonic() - started, 2)
manifest = json.loads((backup / 'manifest.json').read_text())
for name, expected in manifest.items():
    quoted = '"' + name.replace('"', '""') + '"'
    actual = json.loads(sql(target, "SELECT json_build_object('rows',count(*),'digest',md5(coalesce(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),''))) FROM " + quoted + ' t'))
    assert actual == expected, 'Restored table differs: ' + name
env = dict(os.environ)
env.update(json.loads((backup / 'runtime.json').read_text()))
env.update(DATABASE_URL='postgresql://revest_qa_restore_app:' + password + '@127.0.0.1:5432/' + target,
           JWT_SECRET=secrets.token_hex(48), NODE_ENV='production', LOG_LEVEL='fatal',
           MAIL_DRIVER='none', FRONTEND_URL='https://staging.revenewstream.com')
result = subprocess.run(['/usr/local/bin/node', '/var/tmp/verify-restored-mfa.mjs'], cwd='/opt/revest/backend', env=env, capture_output=True, text=True, timeout=120)
if result.returncode:
    diagnostic = {}
    for line in result.stdout.splitlines():
        try:
            item = json.loads(line)
            if 'failedStage' in item:
                diagnostic = item
        except ValueError:
            pass
    print(json.dumps({'restore':'passed','mfa':'failed','diagnostic':diagnostic}))
    raise SystemExit(1)
checks = json.loads(result.stdout.strip().splitlines()[-1])
print(json.dumps({'crossHostRestore':'passed','matchedTables':len(manifest),'matchedRows':sum(t['rows'] for t in manifest.values()),'restoreSeconds':restore_seconds,'backupSha256Verified':True,**checks}))
