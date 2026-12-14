# 定期バックアップ・隔離復元QA（2026-12-11 JST）

## 対象と決定

対象はAWS東京の公開ステージング（EC2 PostgreSQL）、元ホスト `i-06ba3ad5babadb971`。利用者は当初別リージョン復旧も依頼したが、後に「東京だけでいい」と指示したため、大阪・海外へのコピーとリージョン全体の障害復旧は保留。東京内の別AZ・別ホストへの隔離復元を行い、既存アカウント・DB・ALBを切り替えない。

調査時、AWS BackupのListBackupPlans、DLMのGetLifecyclePoliciesは東京で成功し、各リストは空だった。他リージョンの多くはSCP `p-3i1stvpa` のexplicit deny。大阪も拒否され、組織のDescribePolicyはAccessDeniedで内容を取得できなかった。アクセスできなかった範囲にバックアップが存在しないとは判定しない。SCPは変更していない。東京のホストで確認したtimerはrecompute、monitor、OSパッケージ用backupで、`/var/backups` の対象範囲にDBバックアップはなかった。S3の既存2バケットではTerraform stateと取り込み用ZIPを確認。これをアカウント全体の全バックアップ不存在の証明にはしない。

## 追加構成

CloudFormation `revest-stg-backup` はCREATE_COMPLETE。追加リソースはS3・KMS・bucket policy・専用writer inline policy・成功欠落アラーム。既存のIAM policyを置換していない。

- 非公開S3 `revest-stg-backup-255378883650-ap-northeast-1`、SSE-KMS、バージョン管理、TLS必須。
- KMS `f784f2cf-75c9-47ea-820f-07145060c751`、自動ローテーション、削除／置換時Retain。
- DBアーカイブは14日、アプリ一式は30日のlifecycle。旧バージョンにも保持期間があるため厳密な物理消去期限ではない。
- backup.pyは同一exported snapshotからpg_dumpと全テーブルmanifestを取得。DBとMFA復号鍵を暗号化保存し、成功記録completed.jsonを最後に作成。
- 実行はsystemd毎時05分UTC（日本時間でも毎時05分）、最大30秒分散。CPUQuota=25%、低優先I/O、30分タイムアウト、多重起動防止。
- `Revest/Backup` の成功メトリクス欠落を監視し、既存SNSに接続。既存バックアップの削除・アプリ再起動は実施しない。

専用CloudFormationロール作成直後の変更セット作成は「invalid or cannot be assumed」で停止。伝播待ち後、同じ信頼ポリシー・権限で成功した。拒否を無視して別権限経路へ切り替えたものではない。

## 初回バックアップと削除防止

導入execution `70568294-9ea9-4ce5-8516-20372f23e5c7`: Success。既存アプリを再起動せず、専用serviceだけ開始。

- sourceSnapshotAt: 2026-12-11 14:31:06.606 JST。
- completedAt: 14:31:07.647 JST。
- 48テーブル、1210行。
- 初回全体294.65秒（アプリ一式の圧縮・保存を含む）。DB snapshotからS3完了までは約1.04秒。
- DBアーカイブ74719 bytes、SHA256 `3a46fda751d5101ed64093384ac87ce10468f58c82f57e1f6efb801974381e66`。
- アプリ一式368695740 bytes、SHA256 `04b2a2a25ead4d7576d4ac399a6e3351113c7d6ecec7dac49f230b555a788d6f`。
- 完了記録: `database/20261211T052612-3f5e6371/completed.json`。関連ファイルのversionIdを参照する。

execution `e88871f1-f8cf-4038-87bd-cba549b6909b`: 初回成功を確認後timerを有効化。実行ロールでランダムな未使用キーへのDeleteObjectを試し、`AccessDenied` を確認した（既存バックアップへの削除試験ではない）。初回timer予定は14:35:10 JST。予定表示だけで自動実行成功とは判定しない。

## RPO/RTO案

[運用手順](../../deploy/backup/README.md) に提案と条件を記載。現ステージングはRPO目標90分、RTO目標4時間。成功し続けることを前提とした目標であり、障害・連続失敗時の保証ではない。既存の本番RDS案（RPO5分・RTO4時間）は維持し、今回の毎時dumpで5分RPOを満たしたとは扱わない。東京リージョン全体の障害は今回の対象外。

## 定期実行の確認

タイマーの自動発火は14:35:33 JST。手動service起動とは別に `database/20261211T053535-b64364c8/completed.json` が保存された。snapshot 14:35:35.323、保存完了14:35:35.969、全体0.89秒。48テーブル1210行。次回毎時予定は15:05:14 JST、timerは `ActiveState=active`, `UnitFileState=enabled`。serviceは `Result=success`, `ExecMainStatus=0`。この確認では初回OnActiveSecによる自動発火を観測し、翌時05分のcalendar発火そのものはまだ観測していない。

## S3から別AZへの隔離復元

復元先 `i-0cee7526ba5ca535a` はap-northeast-1c、元ホストはap-northeast-1a。受信ポートなし、暗号化root、IMDSv2必須。原本EBSを接続せず、S3の保存物だけからDB・アプリ一式を復元した。DNS／ALB切替・元サービスの停止はしていない。

初回execution `c5325596-1739-4feb-a616-94a181942e32` はDB復元・内容照合・MFA APIを通過後、HTML中に「ログイン」が含まれるという試験側assertで停止した。検証execution `97e64eb9-1fe1-4f8e-9f7f-bc89165c9b6b` は `httpStatus=200`, `rawHtmlContainsLogin=false`, 描画後のheading「ログイン」、メール／パスワード入力各1個を確認。クライアント描画の画面を静的HTML文字列だけで判定したハーネスの誤りと切り分け、実ブラウザの受入へ修正した。アプリの変更は不要だった。

試験先に作成した正確な名前のDB・role・アプリコピーだけを取り除き、**タイマーが保存した2回目のバックアップ**で再実行。execution `e68e03a6-1352-4728-b431-27edd2070863` / command `d66def38-b361-4ca7-aaa9-9cdbac340867`: **Success / exit 0**。

- DBとアプリの指定S3バージョンをダウンロードし、実ファイルのSHA256一致を確認。
- 全48テーブル・1210行の件数と内容ダイジェストが一致。
- pg_restore部分1.34秒、ダウンロード・展開・復元・受入試験を合わせ77.95秒。
- MFA API8項目: 登録、パスワード単独拒否、TOTPログイン／再利用拒否、回復コードログイン／再利用拒否、refreshと認証付き読み取りなど。
- Chromium4項目: 描画後ログイン画面、frontend→実APIログイン、再読込後の維持、frontendを経由したDBヘルス200。
- メール送信・外部連携・ジョブtimerは復元先で起動していない。認証テストユーザーは復元先だけで作成。

77.95秒はEC2新設・ブラウザ準備・初回の試験修正・切替を含まない。今回4時間RTOを障害検知から実切替まで測定・保証したとは扱わない。

## 通知・保護・既存環境

試験専用 `revest-stg-health-repair-backup-qa` に0→1のメトリクスを入れ、メトリクス評価により14:34:11 JSTにALARM、14:36:11 JSTにOK。両SNSアクションは `actionState=Succeeded`。手動SetAlarmStateや元の稼働アラームの偽装はしていない。今回のメールボックス着信は未確認（同じ通知先の障害・復旧メールは前回利用者が着信確認済み）。

バックアップ監視は初回成功後にActionsEnabled=true。成功欠落の監視に加え、Success=0の明示的な処理失敗を1分評価する別アラームを追加。実サービス停止で90分の欠落を作る試験は行っていない。

GetBucketEncryption、GetBucketVersioning、GetPublicAccessBlock、GetBucketLifecycleConfiguration、GetKeyRotationStatusを読み戻し、aws:kms、Versioning Enabled、公開遮断4設定true、14日／30日のlifecycle、KeyRotationEnabled=trueを確認。

source最終確認execution `4d06c150-2eff-4a9c-bff2-13483a5bb7aa`: Success。`sourceUserRecordsUnchanged=true`、既存backend/frontend/PostgreSQLはすべてactive。元アカウントのパスワード・MFA・データは変更していない。

## 後片付けと検証結果

復元用スタック `revest-stg-s3-restore-qa-20261211` と通知試験用 `revest-stg-backup-notification-qa` はDELETE_COMPLETE。復元先EC2はterminated、root volume `vol-023431d9a28dc04f9` は正確なIDでDescribeVolumesして `Volumes=[]`。一時復元用CloudFormation roleとinline policyを削除し、SSM Automationから試験ホストARNだけ除去。通知試験専用ARNの追加権限も除去した。**定期バックアップのS3、KMS、service/timer、監視2件は稼働用として保持**。

最終 `revest-stg-backup` はUPDATE_COMPLETE。backup-failed、backup-missing、host-health-failedはStateValue=OK / ActionsEnabled=true。元EC2はrunning。

旧ALBについては、最終照合で旧target groupが `State=unused`, `Reason=Target.NotInUse` を返した。東京のDescribeLoadBalancersは空で、CloudTrailのDeleteLoadBalancerは14:03:44 JST（本作業開始前）、対象ARNは旧revest-stg-web。今回のバックアップ作業による削除ではなく、旧ALBのhealthyという前回結果を現在の入口の証拠として再利用しない。現在のstaging公開DNSはCloudflareのIPを返し、この実行環境からのHTTPSは403だった。公開経路の利用者アクセス可否は今回確認していない。既存ホスト内サービスと隔離復元先でのブラウザ受入は前記のとおり合格。

- backup異常系unit: 4 pass（execution `1b3cdcf5-6ff8-466f-a414-6de1bb4c6ab6`）。AWS・元DBへの呼び出しなしで、処理失敗→失敗メトリクス、秘密を含む例外文の非出力、多重実行の抑止、checksum不一致の拒否を確認。
- cfn-lint 1.40.4、cfn-guard 3.2.1、Python/Node/JSON構文、systemd-analyze verify、git diff --check: pass。Guardの鍵ローテーションをfalseにする負例は拒否。
- backend/frontend/shared type-check、backend/frontend lint、backend/frontend build: pass。
- backend unit 473 pass、DB統合389 skip（ローカルDATABASE_URLなし）。frontend 460 pass。今回は実S3復元先の実DB・実ブラウザ受入を別に実施。
- 既存Next.jsのworkspace root警告は残る。依存インストール／lockfile変更なし。

本番RDSのPITR、Vercel/Redis、実公開入口の切替、東京全体の障害復旧、長期の毎時成功率・14日経過の実削除は未検証。今回の実装・QAをそれらの完了とはしない。
