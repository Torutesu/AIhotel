"""Run on the staging host as root. Never restore into an existing database.

Secrets stay in process memory; only assertions and aggregate results are emitted.
The dump and isolated database remain for diagnosis; no automatic DROP is used.
"""
import datetime
import hashlib
import json
import os
import pathlib
import subprocess
import time
import urllib.parse

def run(args, **kwargs):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, **kwargs)

def sql(db, query):
    return run(['runuser', '-u', 'postgres', '--', 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', query]).strip()

pid = run(['systemctl', 'show', 'revest-backend.service', '-p', 'MainPID', '--value']).strip()
env = dict(v.split('=', 1) for v in pathlib.Path('/proc/' + pid + '/environ').read_text().split('\0') if '=' in v)
source = urllib.parse.urlsplit(env['DATABASE_URL'])
assert source.path == '/revest', 'Unexpected source DB'
assert source.hostname in ('localhost', '127.0.0.1'), 'Expected local staging Postgres'
assert env.get('MFA_ENCRYPTION_KEY'), 'MFA key is required'
stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d_%H%M%S')
target = 'revest_qa_restore_' + stamp
assert sql('postgres', "SELECT count(*) FROM pg_database WHERE datname='" + target + "'") == '0'
directory = pathlib.Path('/var/tmp') / target
directory.mkdir(mode=0o700)
dump = directory / 'database.dump'
fingerprint_query = '''SELECT md5(coalesce(string_agg(row_to_json(u)::text, '' ORDER BY id), '')) FROM "User" u'''
before = sql('revest', fingerprint_query)
started = time.monotonic()
with dump.open('xb') as out:
    subprocess.run(['runuser', '-u', 'postgres', '--', 'pg_dump', '-Fc', 'revest'], stdout=out, stderr=subprocess.PIPE, check=True)
dump.chmod(0o600)
run(['runuser', '-u', 'postgres', '--', 'createdb', target])
with dump.open('rb') as inp:
    subprocess.run(['runuser', '-u', 'postgres', '--', 'pg_restore', '--exit-on-error', '-d', target], stdin=inp, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
restore_seconds = round(time.monotonic() - started, 2)
assert sql(target, fingerprint_query) == before, 'Restored user records differ'
table_query = "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
tables = sql(target, table_query).splitlines()
counts = {}
for name in tables:
    quoted = '"' + name.replace('"', '""') + '"'
    counts[name] = int(sql(target, 'SELECT count(*) FROM ' + quoted))
assert counts.get('_prisma_migrations') == 45
env.update(DATABASE_URL=urllib.parse.urlunsplit(source._replace(path='/' + target)),
           MAIL_DRIVER='none', LOG_LEVEL='fatal', NODE_ENV='production')
env.pop('INTEGRATION_ALERT_EMAILS', None)
env.pop('INTEGRATION_ALERT_WEBHOOK_URL', None)
# New signing secret only for the isolated process; live sessions are unaffected.
env['JWT_SECRET'] = os.urandom(48).hex()
test = subprocess.run(['/usr/local/bin/node', str(pathlib.Path(__file__).with_name('verify-restored-mfa.mjs'))],
                      cwd='/opt/revest/backend', env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=120)
assert sql('revest', fingerprint_query) == before, 'Live user records changed during test'
if test.returncode:
    # Do not leak possible tokens/passwords from runtime error output.
    diagnostic = {}
    for line in test.stdout.splitlines():
        try:
            item = json.loads(line)
            if 'failedStage' in item:
                diagnostic = item
        except ValueError:
            pass
    print(json.dumps({'restore': 'passed', 'mfa': 'failed', 'exitCode': test.returncode, 'diagnostic': diagnostic,
                      'liveUsersUnchanged': True, 'database': target, 'restoreSeconds': restore_seconds}))
    raise SystemExit(1)
checks = json.loads(test.stdout.strip().splitlines()[-1])
print(json.dumps({'restore': 'passed', 'database': target, 'tablesRestored': len(tables),
                  'rowsRestored': sum(counts.values()), 'dumpBytes': dump.stat().st_size,
                  'dumpSha256': hashlib.sha256(dump.read_bytes()).hexdigest(),
                  'restoreSeconds': restore_seconds, 'liveUsersUnchanged': True, **checks}))
