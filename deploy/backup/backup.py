"""Hourly consistent PostgreSQL backup. No source data writes or secret output."""
import datetime
import fcntl
import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid
import boto3
from botocore.config import Config
from boto3.s3.transfer import TransferConfig

ROOT = pathlib.Path('/var/lib/revest-backup')
CONFIG = pathlib.Path('/etc/revest-backup.json')
STAGE = 'initialization'


def run(args, **kw):
    return subprocess.check_output(args, stderr=subprocess.PIPE, **kw)


def update_hash(h, path):
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)


def sha(path):
    h = hashlib.sha256()
    update_hash(h, path)
    return h.hexdigest()


def write_json_atomic(path, value):
    tmp = path.with_name(path.name + '.tmp-' + uuid.uuid4().hex)
    try:
        tmp.write_text(json.dumps(value))
        tmp.chmod(0o600)
        os.replace(tmp, path)
    finally:
        if tmp.exists(): tmp.unlink()


# artifact として保存する実行物。backend/assets には PDF の日本語フォントがあり、
# 欠けると復元後の PDF 生成ができない
ARTIFACT_PATHS = [
    'opt/revest/package.json','opt/revest/pnpm-lock.yaml','opt/revest/node_modules',
    'opt/revest/backend/dist','opt/revest/backend/package.json','opt/revest/backend/node_modules',
    'opt/revest/backend/assets','opt/revest/backend/prisma',
    'opt/revest/shared/dist','opt/revest/shared/package.json','opt/revest/shared/node_modules',
    'opt/revest/frontend/.next','opt/revest/frontend/public','opt/revest/frontend/package.json',
    'opt/revest/frontend/node_modules','opt/revest/frontend/next.config.mjs',
    'usr/local/bin/node'
]


def artifact_fingerprint(root=pathlib.Path('/opt/revest'), node_path=pathlib.Path('/usr/local/bin/node')):
    entries = []
    for relative in [
        'package.json','pnpm-lock.yaml',
        'backend/package.json','shared/package.json','frontend/package.json','frontend/next.config.mjs',
        'frontend/.next/BUILD_ID',
    ]:
        path = root / relative
        if path.is_file(): entries.append((relative, path))
    for directory in ['backend/dist', 'backend/assets', 'backend/prisma', 'shared/dist', 'frontend/public']:
        base = root / directory
        if base.exists():
            entries += [
                (str(path.relative_to(root)), path)
                for path in sorted(base.rglob('*'))
                if path.is_file()
            ]
    if node_path.is_file(): entries.append(('usr/local/bin/node', node_path))
    h = hashlib.sha256()
    for label, path in sorted(entries):
        h.update(label.encode()); h.update(b'\0'); update_hash(h, path); h.update(b'\0')
    return h.hexdigest()


# manifest の内容ダイジェスト。string_agg で全行を連結・ソートすると大きい表でDBのメモリと時間を使うため、
# 行ごとの md5 を 32bit×4 に分けて XOR で集計する。全表に一意の主キーがあり同一行の重複が無い前提で、
# 順序に依らず一定になる
def table_digest_sql(quoted):
    row_hash = "md5(row_to_json(t)::text)"
    chunks = []
    for start in (1, 9, 17, 25):
        expr = f"bit_xor(('x'||substr({row_hash},{start},8))::bit(32)::int)"
        chunks.append(f"lpad(to_hex({expr}),8,'0')")
    digest = 'concat(' + ','.join(chunks) + ')'
    return "SELECT json_build_object('rows',count(*),'algorithm','xor-md5-v1','digest',coalesce(" + digest + ",'')) FROM " + quoted + ' t'


# artifact のキーは内容の fingerprint だけにする。日付を入れると同じ実行物でも日またぎで複製され、
# node_modules を含む大きい artifact が際限なく増える。内容が変われば fingerprint が変わり別キーになる
def artifact_storage_key(fingerprint):
    return 'artifacts/' + fingerprint + '.tar.gz'


# artifact のライフサイクルは30日。最新のDBバックアップ（14日保持）から参照できるよう、
# 同じ内容でも期限が近づけば同じキーへ置き直す。毎日は置き直さず、重複版の増加を抑える
ARTIFACT_REFRESH_DAYS = 25


def artifact_is_stale(head, now):
    return now - head['LastModified'] >= datetime.timedelta(days=ARTIFACT_REFRESH_DAYS)


def head_version_or_none(s3, bucket, key, version_id):
    try:
        return s3.head_object(Bucket=bucket, Key=key, VersionId=version_id)
    except Exception as error:
        code = getattr(error, 'response', {}).get('Error', {}).get('Code')
        if code in ('404', 'NoSuchKey', 'NotFound'):
            return None
        raise


def upload(s3, config, path, key):
    digest = sha(path)
    s3.upload_file(str(path), config['bucket'], key,
                   ExtraArgs={'ServerSideEncryption':'aws:kms','SSEKMSKeyId':config['keyArn'],
                              'Metadata':{'sha256':digest}},
                   Config=TransferConfig(max_concurrency=2))
    head = s3.head_object(Bucket=config['bucket'], Key=key)
    assert head['ContentLength'] == path.stat().st_size
    assert head['Metadata']['sha256'] == digest
    assert head['ServerSideEncryption'] == 'aws:kms' and head.get('VersionId')
    return {'key':key,'versionId':head['VersionId'],'sha256':digest,'bytes':head['ContentLength']}


def backup(config, s3):
    global STAGE
    started = time.monotonic()
    now = datetime.datetime.now(datetime.timezone.utc)
    run_id = now.strftime('%Y%m%dT%H%M%S') + '-' + uuid.uuid4().hex[:8]
    with tempfile.TemporaryDirectory(prefix='work-', dir=ROOT) as temp:
        tmp = pathlib.Path(temp)
        STAGE = 'artifact_backup'
        fingerprint = artifact_fingerprint()
        artifact_key = artifact_storage_key(fingerprint)
        state = ROOT / 'artifact.json'
        artifact = json.loads(state.read_text()) if state.exists() else {}
        reuse = False
        if artifact.get('key') == artifact_key:
            head = head_version_or_none(s3, config['bucket'], artifact['key'], artifact['versionId'])
            if head is not None:
                assert head['Metadata']['sha256'] == artifact['sha256']
                reuse = not artifact_is_stale(head, now)
        if not reuse:
            paths = [x for x in ARTIFACT_PATHS if pathlib.Path('/' + x).exists()]
            path = tmp / 'artifact.tar.gz'
            run(['tar','--exclude=*/.next/cache','--exclude=*/node_modules/.cache','-czf',str(path),'-C','/',*paths])
            assert artifact_fingerprint() == fingerprint, 'Deployment changed during artifact backup'
            artifact = upload(s3, config, path, artifact_key)
            write_json_atomic(state, artifact)
            path.unlink()
        STAGE = 'consistent_database_dump'
        pid = run(['systemctl','show','revest-backend.service','-p','MainPID','--value'],text=True).strip()
        env = dict(x.split('=',1) for x in pathlib.Path('/proc/'+pid+'/environ').read_text().split('\0') if '=' in x)
        url = urllib.parse.urlsplit(env['DATABASE_URL'])
        assert url.path == '/revest' and url.hostname in ('localhost','127.0.0.1')
        assert env.get('MFA_ENCRYPTION_KEY')
        source_time = datetime.datetime.now(datetime.timezone.utc).isoformat()
        p = subprocess.Popen(['runuser','-u','postgres','--','psql','-XqAt','-v','ON_ERROR_STOP=1','-d','revest'],
                             stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1)
        def send(sql):
            p.stdin.write(sql+'\n'); p.stdin.flush()
        try:
            send('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();')
            snapshot = p.stdout.readline().strip()
            assert snapshot and all(c in '0123456789ABCDEF-' for c in snapshot.upper())
            with (tmp/'database.dump').open('xb') as out:
                # systemd の TimeoutStartSec=1800 が上限。ここで短く切ると、データ量の増加後は完了できるdumpも毎回失敗する
                subprocess.run(['runuser','-u','postgres','--','pg_dump','-Fc','--snapshot='+snapshot,'revest'],stdout=out,stderr=subprocess.PIPE,check=True)
            send("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename; SELECT '__END__';")
            tables=[]
            for line in p.stdout:
                if line.strip() == '__END__': break
                tables.append(line.strip())
            manifest={}
            for table in tables:
                quoted='"'+table.replace('"','""')+'"'
                send(table_digest_sql(quoted)+';')
                manifest[table]=json.loads(p.stdout.readline())
            send('COMMIT;'); p.stdin.close()
            assert p.wait(timeout=30)==0
        finally:
            if p.poll() is None: p.terminate(); p.wait(timeout=10)
        (tmp/'manifest.json').write_text(json.dumps(manifest))
        (tmp/'runtime.json').write_text(json.dumps({'MFA_ENCRYPTION_KEY':env['MFA_ENCRYPTION_KEY']}))
        (tmp/'artifact.json').write_text(json.dumps(artifact))
        for path in tmp.iterdir(): path.chmod(0o600)
        run(['tar','-czf',str(tmp/'backup.tar.gz'),'-C',str(tmp),'database.dump','manifest.json','runtime.json','artifact.json'])
        assert artifact_fingerprint() == fingerprint, 'Deployment changed during database backup'
        STAGE='upload_backup'
        prefix='database/'+run_id+'/'
        data=upload(s3,config,tmp/'backup.tar.gz',prefix+'backup.tar.gz')
        completed={'schemaVersion':1,'sourceSnapshotAt':source_time,'completedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),
                   'database':data,'artifact':artifact,'tables':len(manifest),'rows':sum(x['rows'] for x in manifest.values()),
                   'elapsedSeconds':round(time.monotonic()-started,2)}
        (tmp/'completed.json').write_text(json.dumps(completed))
        receipt=upload(s3,config,tmp/'completed.json',prefix+'completed.json')
        write_json_atomic(ROOT/'last-success.json', {**completed,'receipt':receipt})
        print(json.dumps({'backup':'passed','receipt':receipt,'tables':completed['tables'],'rows':completed['rows'],'elapsedSeconds':completed['elapsedSeconds']}),flush=True)


def main():
    os.umask(0o077)
    ROOT.mkdir(mode=0o700,exist_ok=True)
    config=json.loads(CONFIG.read_text())
    sdk=Config(retries={'mode':'standard','total_max_attempts':4},connect_timeout=10,read_timeout=60)
    s3=boto3.client('s3',region_name=config['region'],config=sdk)
    cw=boto3.client('cloudwatch',region_name=config['region'],config=sdk)
    def metric(value):
        cw.put_metric_data(Namespace='Revest/Backup',MetricData=[{'MetricName':'Success','Dimensions':[{'Name':'Environment','Value':'stg'}],'Value':value,'Unit':'Count'}])
    with (ROOT/'lock').open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            print(json.dumps({'backup':'skipped','reason':'already_running'})); return 0
        try:
            backup(config,s3); metric(1); return 0
        except Exception as error:
            detail={'backup':'failed','stage':STAGE,'errorType':type(error).__name__}
            if hasattr(error,'response'): detail['awsErrorCode']=error.response.get('Error',{}).get('Code')
            print(json.dumps(detail),flush=True)
            try: metric(0)
            except Exception: print('{"failureMetric":"failed"}',flush=True)
            return 1


if __name__ == '__main__':
    sys.exit(main())
