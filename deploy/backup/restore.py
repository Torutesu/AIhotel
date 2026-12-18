"""Recover only on a disposable host using versioned S3 backups, not the source."""
import hashlib
import json
import os
import pathlib
import posixpath
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import boto3
from botocore.config import Config

STAGE='initialize'


def run(args, **kw):
    return subprocess.check_output(args,text=True,stderr=subprocess.PIPE,**kw)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def sql(db, query):
    return run(['runuser','-u','postgres','--','psql','-XqAt','-v','ON_ERROR_STOP=1','-d',db,'-c',query]).strip()


def tar_path_inside(name):
    return not posixpath.isabs(name) and name != '..' and not name.startswith('../')


# Python 3.9系には tarfile の data filter が無い。バックアップのtarは自分で作るが、
# S3側の改ざんや将来の作成方法の変更に備えて、展開前にパスとリンク先を検査する
def extract_tar_safely(archive, target):
    target = pathlib.Path(target)
    target.mkdir(parents=True, exist_ok=True)
    members = []
    for member in archive.getmembers():
        name = posixpath.normpath(member.name)
        assert tar_path_inside(name), 'Unsafe path in backup archive'
        if member.issym():
            assert not posixpath.isabs(member.linkname), 'Unsafe symlink in backup archive'
            link_target = posixpath.normpath(posixpath.join(posixpath.dirname(name), member.linkname))
            assert tar_path_inside(link_target), 'Unsafe symlink in backup archive'
        elif member.islnk():
            link_name = posixpath.normpath(member.linkname)
            assert tar_path_inside(link_name), 'Unsafe hard link in backup archive'
        else:
            assert member.isdir() or member.isreg(), 'Unsupported member in backup archive'
        member.name = name
        member.mode = (member.mode or 0) & 0o777
        member.uid = member.gid = 0
        member.uname = member.gname = ''
        members.append(member)
    archive.extractall(target, members=members)


def legacy_table_digest_sql(quoted):
    return "SELECT json_build_object('rows',count(*),'digest',md5(coalesce(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),''))) FROM "+quoted+' t'


# backup.py と同じ集計。全行を連結・ソートせず、行ごとの md5 を 32bit×4 の XOR にする
def xor_table_digest_sql(quoted):
    row_hash = "md5(row_to_json(t)::text)"
    chunks = []
    for start in (1, 9, 17, 25):
        expr = f"bit_xor(('x'||substr({row_hash},{start},8))::bit(32)::int)"
        chunks.append(f"lpad(to_hex({expr}),8,'0')")
    digest = 'concat(' + ','.join(chunks) + ')'
    return "SELECT json_build_object('rows',count(*),'algorithm','xor-md5-v1','digest',coalesce(" + digest + ",'')) FROM " + quoted + ' t'


def table_digest_sql(quoted, algorithm):
    if algorithm == 'xor-md5-v1': return xor_table_digest_sql(quoted)
    if algorithm is None: return legacy_table_digest_sql(quoted)
    raise ValueError('Unknown manifest digest algorithm')


def restore(bucket, receipt_key):
    global STAGE
    assert bucket.startswith('revest-stg-backup-') and receipt_key.startswith('database/') and receipt_key.endswith('/completed.json')
    assert not pathlib.Path('/opt/revest').exists(), 'Only a fresh isolated host is allowed'
    assert not pathlib.Path('/etc/systemd/system/revest-backend.service').exists()
    started=time.monotonic()
    s3=boto3.client('s3',region_name='ap-northeast-1',config=Config(retries={'mode':'standard','total_max_attempts':4}))
    with tempfile.TemporaryDirectory(prefix='revest-restore-') as temp:
        root=pathlib.Path(temp)
        STAGE='download_and_verify'
        with s3.get_object(Bucket=bucket,Key=receipt_key)['Body'] as body: receipt=json.loads(body.read())
        for kind in ['database','artifact']:
            info=receipt[kind]
            path=root/(kind+'.tar.gz')
            s3.download_file(bucket,info['key'],str(path),ExtraArgs={'VersionId':info['versionId']})
            assert path.stat().st_size==info['bytes'] and digest(path)==info['sha256']
            target=root/kind; target.mkdir()
            with tarfile.open(path) as archive: extract_tar_safely(archive, target)
        artifact=root/'artifact'
        shutil.copytree(artifact/'opt/revest','/opt/revest',symlinks=True)
        shutil.copy2(artifact/'usr/local/bin/node','/usr/local/bin/node')
        data=root/'database'
        assert json.loads((data/'artifact.json').read_text())==receipt['artifact']
        target='revest_qa_restore_20261211_3'
        assert sql('postgres',"SELECT count(*) FROM pg_database WHERE datname='"+target+"'")=='0'
        STAGE='restore_database'
        password=secrets.token_hex(32)
        subprocess.run(['runuser','-u','postgres','--','psql','-Xq','-v','ON_ERROR_STOP=1','-d','postgres'],input="CREATE ROLE revest_qa_restore_app LOGIN PASSWORD '"+password+"';",text=True,capture_output=True,check=True)
        run(['runuser','-u','postgres','--','createdb','--owner=revest_qa_restore_app',target])
        restore_started=time.monotonic()
        with (data/'database.dump').open('rb') as stream:
            subprocess.run(['runuser','-u','postgres','--','pg_restore','--exit-on-error','--no-owner','--no-acl','--role=revest_qa_restore_app','-d',target],stdin=stream,capture_output=True,check=True)
        restore_seconds=round(time.monotonic()-restore_started,2)
        manifest=json.loads((data/'manifest.json').read_text())
        for table,expected in manifest.items():
            quoted='"'+table.replace('"','""')+'"'
            actual=json.loads(sql(target,table_digest_sql(quoted,expected.get('algorithm'))))
            assert actual==expected, 'Restored table content mismatch'
        env=dict(os.environ)
        env.update(json.loads((data/'runtime.json').read_text()))
        env.update(DATABASE_URL='postgresql://revest_qa_restore_app:'+password+'@127.0.0.1:5432/'+target,
                   JWT_SECRET=secrets.token_hex(48),NODE_ENV='production',LOG_LEVEL='fatal',MAIL_DRIVER='none',
                   FRONTEND_URL='http://127.0.0.1:3000',BACKEND_URL='http://127.0.0.1:3001',NEXT_PUBLIC_DEMO_MODE='')
        STAGE='restored_mfa_api'
        mfa=subprocess.run(['/usr/local/bin/node','/var/tmp/verify-restored-mfa.mjs'],cwd='/opt/revest/backend',env=env,capture_output=True,text=True,timeout=120)
        assert mfa.returncode==0,'Restored MFA failed'
        checks=json.loads(mfa.stdout.strip().splitlines()[-1])['passed']
        STAGE='restored_frontend'
        backend=subprocess.Popen(['/usr/local/bin/node','--input-type=module','-e',"import {app} from '/opt/revest/backend/dist/app.js'; app.listen(3001,'127.0.0.1');"],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        cli=next(pathlib.Path('/opt/revest/node_modules/.pnpm').glob('next@*/node_modules/next/dist/bin/next'))
        frontend=subprocess.Popen(['/usr/local/bin/node',str(cli),'start','-H','127.0.0.1','-p','3000'],cwd='/opt/revest/frontend',env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for attempt in range(30):
                try:
                    with urllib.request.urlopen('http://127.0.0.1:3000',timeout=3) as response:
                        assert response.status==200
                    break
                except Exception:
                    if attempt==29: raise
                    time.sleep(1)
            browser=subprocess.run(['/usr/local/bin/node','/var/tmp/verify-restored-ui.mjs'],env=env,capture_output=True,text=True,timeout=120)
            if browser.returncode:
                print(browser.stdout.strip())
                raise AssertionError('Restored browser acceptance failed')
            ui=json.loads(browser.stdout.strip().splitlines()[-1])
        finally:
            for process in [frontend,backend]:
                process.terminate(); process.wait(timeout=15)
        print(json.dumps({'s3Restore':'passed','tables':len(manifest),'rows':sum(x['rows'] for x in manifest.values()),
                          'sourceSnapshotAt':receipt['sourceSnapshotAt'],'restoreDatabaseSeconds':restore_seconds,
                          'recoveryExecutionSeconds':round(time.monotonic()-started,2),'artifactAndDatabaseSha256Verified':True,
                          'browserChecks':ui['checks'],'mfaChecks':checks}))


def main():
    os.umask(0o077)
    try:
        restore(sys.argv[1],sys.argv[2]); return 0
    except Exception as error:
        print(json.dumps({'s3Restore':'failed','stage':STAGE,'errorType':type(error).__name__})); return 1


if __name__=='__main__':
    sys.exit(main())
