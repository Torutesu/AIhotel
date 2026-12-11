"""Prepare a consistent logical backup and one disposable public-MFA user.
Run as root on the known staging host. Never prints credentials or user rows.
"""
import hashlib
import json
import os
import pathlib
import subprocess
import urllib.parse

directory = pathlib.Path('/var/tmp/revest-cross-host-qa-20261211')
directory.mkdir(mode=0o700)  # fail rather than overwrite a previous run

def run(args, **kwargs):
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, **kwargs)

pid = run(['systemctl', 'show', 'revest-backend.service', '-p', 'MainPID', '--value']).strip()
env = dict(v.split('=', 1) for v in pathlib.Path('/proc/' + pid + '/environ').read_text().split('\0') if '=' in v)
url = urllib.parse.urlsplit(env['DATABASE_URL'])
assert url.path == '/revest' and url.hostname in ('localhost', '127.0.0.1')
assert env.get('MFA_ENCRYPTION_KEY')
assert env['FRONTEND_URL'] == 'https://staging.revenewstream.com'

baseline_sql = '''SELECT md5(coalesce(string_agg(row_to_json(u)::text, '' ORDER BY id), '')) FROM "User" u'''
baseline = run(['runuser', '-u', 'postgres', '--', 'psql', '-XqAt', '-d', 'revest', '-c', baseline_sql]).strip()
(directory / 'original-users.digest').write_text(baseline)
env['LOG_LEVEL'] = 'fatal'
create = r'''
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const { prisma } = await import('/opt/revest/backend/dist/lib/prisma.js');
const { hashPassword } = await import('/opt/revest/backend/dist/lib/auth.js');
const password = randomBytes(24).toString('base64url') + 'Aa1!';
const email = 'qa-public-mfa-' + randomBytes(8).toString('hex') + '@example.invalid';
const user = await prisma.user.create({data:{email,password:await hashPassword(password),name:'Temporary public MFA QA',role:'PLATFORM_ADMIN'}});
writeFileSync('/var/tmp/revest-cross-host-qa-20261211/qa-user.json', JSON.stringify({id:user.id,email,password,url:'https://staging.revenewstream.com'}), {mode:0o600});
await prisma.$disconnect();
'''
subprocess.run(['/usr/local/bin/node', '--input-type=module', '-e', create], cwd='/opt/revest/backend', env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)

# Hold the same exported read-only snapshot for pg_dump and table fingerprints.
psql = subprocess.Popen(['runuser', '-u', 'postgres', '--', 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', 'revest'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
def send(command):
    psql.stdin.write(command + '\n')
    psql.stdin.flush()
send('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();')
snapshot = psql.stdout.readline().strip()
assert snapshot and all(c in '0123456789ABCDEF-' for c in snapshot.upper())
dump = directory / 'database.dump'
with dump.open('xb') as out:
    subprocess.run(['runuser', '-u', 'postgres', '--', 'pg_dump', '-Fc', '--snapshot=' + snapshot, 'revest'], stdout=out, stderr=subprocess.PIPE, check=True)
send("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename; SELECT '__END_TABLES__';")
tables = []
for line in psql.stdout:
    if line.strip() == '__END_TABLES__':
        break
    tables.append(line.strip())
manifest = {}
for name in tables:
    quoted = '"' + name.replace('"', '""') + '"'
    send("SELECT json_build_object('rows',count(*),'digest',md5(coalesce(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),''))) FROM " + quoted + ' t;')
    manifest[name] = json.loads(psql.stdout.readline())
send('COMMIT;')
psql.stdin.close()
assert psql.wait(timeout=30) == 0
(directory / 'manifest.json').write_text(json.dumps(manifest))
(directory / 'runtime.json').write_text(json.dumps({'MFA_ENCRYPTION_KEY':env['MFA_ENCRYPTION_KEY']}))
digest = hashlib.sha256(dump.read_bytes()).hexdigest()
(directory / 'dump.sha256').write_text(digest)
for file in directory.iterdir():
    file.chmod(0o600)
os.sync()
print(json.dumps({'backupPrepared':True,'publicQaAccountCreated':True,'tables':len(manifest),'rows':sum(x['rows'] for x in manifest.values()),'dumpBytes':dump.stat().st_size,'dumpSha256':digest}))
