"""Remove only the disposable account identified by this run's protected file.
Audit history is retained. Existing accounts are compared, never updated.
"""
import json
import pathlib
import subprocess

directory = pathlib.Path('/var/tmp/revest-cross-host-qa-20261211')
user = json.loads((directory / 'qa-user.json').read_text())
assert user['email'].startswith('qa-public-mfa-') and user['email'].endswith('@example.invalid')
pid = subprocess.check_output(['systemctl', 'show', 'revest-backend.service', '-p', 'MainPID', '--value'], text=True).strip()
env = dict(v.split('=', 1) for v in pathlib.Path('/proc/' + pid + '/environ').read_text().split('\0') if '=' in v)
env['LOG_LEVEL'] = 'fatal'
cleanup = r'''
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { prisma } = await import('/opt/revest/backend/dist/lib/prisma.js');
const qa = JSON.parse(readFileSync('/var/tmp/revest-cross-host-qa-20261211/qa-user.json','utf8'));
const user = await prisma.user.findUnique({where:{id:qa.id},select:{id:true,email:true}});
assert.equal(user?.email, qa.email);
assert.match(qa.email,/^qa-public-mfa-[a-f0-9]+@example\.invalid$/);
await prisma.user.delete({where:{id:qa.id}});
assert.equal(await prisma.user.count({where:{id:qa.id}}),0);
await prisma.$disconnect();
'''
result = subprocess.run(['/usr/local/bin/node', '--input-type=module', '-e', cleanup], cwd='/opt/revest/backend', env=env, capture_output=True, text=True)
assert result.returncode == 0, 'QA account cleanup failed; no secret output emitted'
query = '''SELECT md5(coalesce(string_agg(row_to_json(u)::text, '' ORDER BY id), '')) FROM "User" u'''
after = subprocess.check_output(['runuser', '-u', 'postgres', '--', 'psql', '-XqAt', '-d', 'revest', '-c', query], text=True).strip()
unchanged = after == (directory / 'original-users.digest').read_text()
print(json.dumps({'temporaryPublicAccountRemoved':True,'originalUserRecordsUnchanged':unchanged}))
assert unchanged, 'Existing user records changed during QA; investigate concurrent activity'
for name in ['qa-user.json','original-users.digest','database.dump','manifest.json','runtime.json','dump.sha256']:
    (directory / name).unlink()
directory.rmdir()
