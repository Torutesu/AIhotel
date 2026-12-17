"""Failure-path tests with no AWS calls or database writes."""
import contextlib
import importlib.util
import io
import json
import pathlib
import tempfile
import tarfile
import unittest
from unittest.mock import Mock, patch
import fcntl

spec=importlib.util.spec_from_file_location('backup',pathlib.Path(__file__).with_name('backup.py'))
backup=importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)
restore_spec=importlib.util.spec_from_file_location('restore',pathlib.Path(__file__).with_name('restore.py'))
restore=importlib.util.module_from_spec(restore_spec)
restore_spec.loader.exec_module(restore)


class BackupSafetyTests(unittest.TestCase):
    def main_fixture(self, root):
        config=root/'config.json'
        config.write_text(json.dumps({'region':'ap-northeast-1','bucket':'test','keyArn':'test'}))
        stack=contextlib.ExitStack()
        stack.enter_context(patch.object(backup,'ROOT',root))
        stack.enter_context(patch.object(backup,'CONFIG',config))
        cw=Mock();s3=Mock()
        stack.enter_context(patch.object(backup.boto3,'client',side_effect=[s3,cw]))
        return stack,cw

    def test_failure_never_reports_success_or_secret(self):
        with tempfile.TemporaryDirectory() as directory:
            stack,cw=self.main_fixture(pathlib.Path(directory))
            with stack,patch.object(backup,'backup',side_effect=RuntimeError('SECRET-MUST-NOT-LOG')),contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(backup.main(),1)
            self.assertNotIn('SECRET-MUST-NOT-LOG',output.getvalue())
            self.assertEqual(cw.put_metric_data.call_args.kwargs['MetricData'][0]['Value'],0)

    def test_success_reports_success_metric(self):
        with tempfile.TemporaryDirectory() as directory:
            stack,cw=self.main_fixture(pathlib.Path(directory))
            with stack,patch.object(backup,'backup'):
                self.assertEqual(backup.main(),0)
            self.assertEqual(cw.put_metric_data.call_args.kwargs['MetricData'][0]['Value'],1)

    def test_concurrent_job_does_not_run_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory);stack,cw=self.main_fixture(root)
            with (root/'lock').open('a') as lock,stack,patch.object(backup,'backup') as job,contextlib.redirect_stdout(io.StringIO()):
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                self.assertEqual(backup.main(),0)
                job.assert_not_called();cw.put_metric_data.assert_not_called()

    def test_artifact_key_is_stable_while_content_is_unchanged(self):
        self.assertEqual(backup.artifact_storage_key('abc123'),'artifacts/abc123.tar.gz')
        self.assertEqual(backup.artifact_storage_key('abc123'),backup.artifact_storage_key('abc123'))
        self.assertNotEqual(backup.artifact_storage_key('abc123'),backup.artifact_storage_key('def456'))

    def test_artifact_is_refreshed_before_lifecycle_expiry_but_not_daily(self):
        import datetime
        now=datetime.datetime(2026,12,17,tzinfo=datetime.timezone.utc)
        fresh={'LastModified':now-datetime.timedelta(days=24)}
        stale={'LastModified':now-datetime.timedelta(days=25)}
        self.assertFalse(backup.artifact_is_stale(fresh,now))
        self.assertTrue(backup.artifact_is_stale(stale,now))

    def test_artifact_includes_runtime_assets_and_fingerprint_covers_them(self):
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)/'opt/revest'
            node=pathlib.Path(directory)/'node'
            files={
                'backend/dist/app.js':'app',
                'backend/assets/fonts/NotoSansJP-Regular.ttf':'font-v1',
                'backend/prisma/migrations/001_init/migration.sql':'create table t(id int)',
                'shared/dist/index.js':'shared',
                'frontend/.next/BUILD_ID':'build-v1',
                'frontend/public/logo.svg':'logo-v1',
                'backend/package.json':'{}',
                'shared/package.json':'{}',
                'frontend/package.json':'{}',
                'frontend/next.config.mjs':'export default {}',
                'package.json':'{}',
                'pnpm-lock.yaml':'lock-v1',
            }
            for relative,content in files.items():
                path=root/relative;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(content)
            node.write_text('node-v1')

            first=backup.artifact_fingerprint(root,node)
            (root/'backend/prisma/migrations/001_init/migration.sql').write_text('create table t(id bigint)')
            after_migration=backup.artifact_fingerprint(root,node)
            (root/'backend/assets/fonts/NotoSansJP-Regular.ttf').write_text('font-v2')
            after_asset=backup.artifact_fingerprint(root,node)

            self.assertIn('opt/revest/backend/assets',backup.ARTIFACT_PATHS)
            self.assertNotEqual(first,after_migration)
            self.assertNotEqual(after_migration,after_asset)

    def test_table_digest_sql_scans_rows_without_concatenating_table(self):
        query=backup.table_digest_sql('"DailyData"')
        self.assertNotIn('string_agg',query)
        self.assertNotIn('ORDER BY',query)
        self.assertIn('bit_xor',query)
        self.assertIn('xor-md5-v1',query)
        self.assertIn('FROM "DailyData" t',query)

    def test_backup_state_json_is_replaced_atomically(self):
        with tempfile.TemporaryDirectory() as directory:
            path=pathlib.Path(directory)/'artifact.json'
            backup.write_json_atomic(path,{'key':'first'})
            backup.write_json_atomic(path,{'key':'second'})
            self.assertEqual(json.loads(path.read_text()),{'key':'second'})
            self.assertEqual([p for p in pathlib.Path(directory).iterdir() if p.name.startswith('artifact.json.tmp')],[])

    def test_pg_dump_is_not_cut_off_before_the_service_time_budget(self):
        import inspect
        self.assertNotIn('timeout=300',inspect.getsource(backup.backup))

    def test_restore_extracts_archives_without_python312_tar_filter_and_rejects_escape(self):
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            archive_path=root/'archive.tar.gz'
            with tarfile.open(archive_path,'w:gz') as archive:
                data=b'ok'
                info=tarfile.TarInfo('database/manifest.json')
                info.size=len(data)
                archive.addfile(info,io.BytesIO(data))
                link=tarfile.TarInfo('database/bin/tool')
                link.type=tarfile.SYMTYPE
                link.linkname='../lib/tool'
                archive.addfile(link)
            target=root/'target'; target.mkdir()
            with tarfile.open(archive_path) as archive:
                restore.extract_tar_safely(archive,target)
            self.assertEqual((target/'database/manifest.json').read_bytes(),b'ok')
            self.assertEqual((target/'database/bin/tool').readlink(),pathlib.Path('../lib/tool'))

            evil_path=root/'evil.tar.gz'
            with tarfile.open(evil_path,'w:gz') as archive:
                data=b'evil'
                info=tarfile.TarInfo('../evil')
                info.size=len(data)
                archive.addfile(info,io.BytesIO(data))
            with tarfile.open(evil_path) as archive, self.assertRaises(AssertionError):
                restore.extract_tar_safely(archive,root/'evil-target')
            self.assertFalse((root/'evil').exists())

    def test_restore_digest_hashes_files_without_python311_file_digest(self):
        import hashlib
        with tempfile.TemporaryDirectory() as directory:
            path=pathlib.Path(directory)/'backup.tar.gz'
            data=b'a'*(1024*1024+17)
            path.write_bytes(data)
            self.assertEqual(restore.digest(path),hashlib.sha256(data).hexdigest())

    def test_restore_accepts_new_digest_and_keeps_legacy_manifest_readable(self):
        self.assertEqual(restore.table_digest_sql('"DailyData"','xor-md5-v1'),backup.table_digest_sql('"DailyData"'))
        legacy=restore.table_digest_sql('"DailyData"',None)
        self.assertIn('string_agg',legacy)
        with self.assertRaises(ValueError):restore.table_digest_sql('"DailyData"','unknown')

    def test_upload_rejects_checksum_metadata_mismatch(self):
        with tempfile.TemporaryDirectory() as directory:
            path=pathlib.Path(directory)/'data';path.write_bytes(b'backup')
            s3=Mock();s3.head_object.return_value={'ContentLength':6,'Metadata':{'sha256':'wrong'},'ServerSideEncryption':'aws:kms','VersionId':'v1'}
            with self.assertRaises(AssertionError):backup.upload(s3,{'bucket':'test','keyArn':'test'},path,'key')


if __name__=='__main__':
    unittest.main()
