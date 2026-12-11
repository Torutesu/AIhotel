# CLIENT-Q12 追加QA: Excel・AWS実環境のMFA／通知／復旧

## 対象と境界

2026-12-11 JST。main `114546d` 後の追加調査。アプリコード・アカウント・MFA鍵・データ・AWS構成は変更していない。AWS MCPを使用し、Secrets Managerの秘密値は取得していない。

`GetCallerIdentity` のAccountは `255378883650`。ローカル `revenewstream` プロファイルのlogin_sessionも同アカウントの同じロールを参照していた。リージョンは指定の `ap-northeast-1`。今回見つかった対象はタグ `Environment=stg` のステージングであり、本番prodと呼ばない。調査はこのアカウント・東京・下記リソースに限定し、他リージョン／他アカウント／未照会の保存先に存在しないとは断定しない。

## Excel再試行

`cua.getApp('Microsoft Excel')` は `Computer Use server error -10005: timeoutReached`。続くアプリ一覧ではMicrosoft Excelの `isRunning=true` を確認。アプリ起動と操作接続成功は別であり、CSV/XLSXのセル表示・文字化け・日付型の受入は未確認。未保存ブックを失わないよう強制終了していない。

再開条件: 利用者側でExcelのモーダル／応答状態を確認し、操作接続復旧後に検証CSVを開く。正常なら日本語ヘッダー、10列の分離、年付き日付、0と空欄、数値、サンプル表記を確認。月次XLSXは別にシート・数値・印刷表示を確認する。ファイル形式の自動検査を実Excelの確認に置き換えない。

## AWSで確認した証拠

| 検査 | 結果 | 解釈 |
| --- | --- | --- |
| EC2 DescribeInstances | `i-06ba3ad5babadb971`: State.Name=`running`, Environment=`stg`, Name=`revest-stg-web` | ステージングの稼働を確認 |
| ELB DescribeTargetHealth | `revest-stg-web` / 上記EC2:3000: TargetHealth.State=`healthy` | `/` のHTTP200〜399チェック。DBやMFAの動作証明ではない |
| SSM DescribeInstanceInformation | PingStatus=`Online` | RunCommand実行可能とは限らない |
| SSM診断コマンド | CommandId=`78bb3a8d-0b84-41c1-a658-fb16adf95351`, Status=`Failed`, StatusDetails=`AccessDenied`, ResponseCode=`-1`, stdout/stderr空 | Docker稼働一覧・バックアップサービス名の読み取りコマンドが実行できず、ホスト内調査を阻止 |
| CloudFormation DescribeStacks | `revest-stg-health`: StackStatus=`ROLLBACK_COMPLETE` | 監視構築が完了したと扱わない |
| 同StackEventsのPublishHealthMetric | 12:25:29.507 JST, CREATE_FAILED, `The security token included in the request is invalid`, IAM HTTP403, Error Code=`InvalidClientTokenId` | 失敗イベント全フィールドを読んで確認した、当該リソース作成失敗の理由 |
| 同StackEventsの監視2項目 | HostHealthCheckFailed/NoHealthyAlbTarget: CREATE_FAILED=`Resource creation cancelled`、後にDELETE_COMPLETE | IAMの失敗とは区別。試行定義のActionsEnabled=`false`は稼働中アラームの設定ではない |

SSMのAccessDeniedを別の成功APIで否定しない。権限変更、再起動、強制復元、通知テスト送信は行っていない。別作業が進行している可能性がある監視スタックも再作成していない。

### 限定範囲の一覧結果

東京のAPI応答に継続トークンなし。以下は取得範囲そのものの値であり、全AWSでの不存在を示さない。

- ECS ListClusters: `clusterArns=[]`、RDS DescribeDBInstances: `DBInstances=[]`。
- CloudWatch DescribeAlarms: `MetricAlarms=[]`, `CompositeAlarms=[]`, `LogAlarms=[]`。
- SNS ListTopics: `Topics=[]`。
- AWS Backup ListBackupVaults: `BackupVaultList=[]`、ListRestoreJobs: `RestoreJobs=[]`。
- EC2 DescribeSnapshots（self所有、対象ルートvolume `vol-0a9289a79001e5a44`）: `Snapshots=[]`。

ホスト内pg_dump、S3、別ボリューム、別リージョンなどは網羅していないため「バックアップがない」「復元不能」とは断定できない。今回、復旧実行やRTO/RPO達成は検証できていない。

## 次の実行手順と完了条件

| 対象 | 次に必要な作業 | 合格条件 |
| --- | --- | --- |
| ホスト診断 | 運用側でSSMのAccessDeniedの対象権限・実行経路を修復。同じ読み取りコマンドを再実行 | Status=Success、対象ホストとアプリの実行バージョンを特定 |
| MFA | 稼働アプリの設定で暗号鍵の有無・migration適用を秘密値なしで確認し、使い捨て検証アカウントでE2E | 登録→チャレンジ→回復コード一回限り→再読込。既存運営の鍵・設定は変更しない |
| 通知 | 監視スタックの実行認証を修復後、稼働アラームとアクション・宛先を確認 | テスト宛先への送信が許可された状態で、発火・受信・回復を追跡。設定だけで着信済みとしない |
| 復旧 | ホスト診断復旧後、実バックアップの保存先・時刻・整合性を確認し、隔離復元先を用意 | 実DBを上書きせず復元し、件数／整合性／ログイン／所要時間を検証してRTO/RPOと比較 |
| Excel | アプリ操作接続を復旧してCSV/XLSXをそれぞれ開く | 実Excelで内容・日付・数値・表示を確認 |

今回の到達点は「ステージングの入口の稼働確認と、監視作成失敗／SSM拒否の具体的な証拠取得」。実運用MFA・通知到達・復旧試験は未完了。現行Vercelデモと隔離実API環境の既存成功結果とは混同しない。

## 追記: 権限・監視の修復と隔離復元（2026-12-11 JST）

上記は修復前の観測を保存したもの。利用者から権限エラー・監視スタックの修正、MFA・通知・復旧の検証とmain反映を指示されたため、以下を追加実施した。

### SSM権限

直送RunCommandの `AccessDenied` は既出の失敗として残す。AWS MCPの委任セッションからのSendCommand受付と、ホスト実行成功は別だった。専用の `revest-stg-qa-automation` を作り、SSM Automationサービスが引き受ける経路へ変更した。SendCommandは対象EC2 1台とAWS-RunShellScriptだけ、信頼条件は当該アカウント・東京のAutomation executionに限定。既存ホスト・呼び出し元にAdministratorAccessを追加していない。

初回は専用ロールに `ssm:DescribeInstanceInformation` が不足し、明示的なAccessDeniedになった。読み取り権限を追加しIAM伝播後、execution `30b3152f-f1c8-4623-b0b3-81e9bf313036` / command `081fc0cb-0b56-4738-aae6-d1d7a6f059a2`: **Success / exit 0**。直接委任経路内部の拒否原因までは未確定で、ホスト全体の権限不足と断定しない。

### 監視スタック

元の `revest-stg-health` はRoleARNなしでIAM InvalidClientTokenIdにより失敗していた。証拠保持のため削除せず、専用実行ロール `revest-stg-health-cfn` で `revest-stg-health-repair` を追加した。初回変更セットは監視2件とnamespace限定のメトリクス権限のAddのみ。既存EC2・ALB・DBの削除／置換なし。

03:36:29 UTC（12:36:29 JST）にCREATE_COMPLETE。実メトリクスを受け取って `host-health-failed` と `no-healthy-target` の両アラームがOKへ遷移した。通知接続前のActionsEnabled=falseと、後続の通知検証を混同しない。

### 実行環境の確認

runtime inspection execution `57e50422-890e-4702-9ef9-c33ca6b7fc21`: Success。systemd `revest-backend.service` の稼働プロセスで確認した設定は `mfaKeyConfigured=true`, `mailDriver=none`, `smtpConfigured=false`, `alertEmailsConfigured=false`, `alertWebhookConfigured=false`。秘密値は取得結果・ログ・リポジトリへ出力していない。

元DB Userは1件、mfaEnabledは0件。適用済みmigrationは45件。既存運営アカウントにMFAを強制有効化したり、パスワード／鍵／セッションを変更していない。メール未設定をMFA障害の原因とは扱わない。

### 隔離復元・MFA API受入

execution `19be72a8-ed05-4851-9a3d-e1eb359e21e8` / command `44c9b399-dd28-47d3-bc2b-38dca9121586`: **Success / exit 0**。12:44:36〜12:45:04 JST。

- `pg_dump -Fc` を新規 `revest_qa_restore_20261211_034436` に `pg_restore --exit-on-error`。既存DBを上書きしていない。
- 48テーブル、復元時1131行、dump 342985 bytes、dump SHA256 `bef3d406793a46842070893572131f5c43a9c35ab8b98121ade14795600c5045`。
- dump作成から復元完了まで1.89秒。試験全体28.139秒。これは小規模ステージングでの計測で、本番RTO保証ではない。
- 稼働中と同じbackend distを使い、同一MFA鍵をホスト内だけで引き継いだ隔離APIを127.0.0.1一時ポートで起動。JWTは検証用に新規生成、メール／webhookは無効。
- APIで検証アカウントのログイン、MFA登録／有効化、パスワードだけの401拒否、次の時間帯のTOTPログイン、同TOTPの401拒否、回復コードログイン、同回復コードの401拒否、残数9、refresh後の `/auth/me` 成功を確認。
- 元DBのUser全行（パスワード・MFA列を含む）の集約ハッシュを前後比較して一致。ハッシュ自体や認証値は出力していない。変更は復元先の検証アカウントだけ。

先行試行3回は復元成功後、検証用プロセスの設定検証で停止。試験ハーネスの `LOG_LEVEL=silent`（許容値外）、空文字のURL設定を修正した。実アプリの認証不具合として集計しない。元User一致は各試行で確認した。

この試験は実行アーティファクトと実DBの隔離復元によるHTTP API試験。公開URLのブラウザMFA、スマートフォン認証アプリ、オフサイト復元、ホスト全損、定期バックアップのRPOは未検証。

後片付けexecution `dbfb2fda-cc2b-4a8c-90eb-9bf98e33ccfd` / command `a64b15a6-1cc0-4b2c-9244-823bdca921e2`: Success。今回作成した正確な名前の隔離DB 4個とdump 4個だけを削除。既存DBや既存バックアップは削除していない。backend/frontend/PostgreSQLのサービスは全てactive。

### 通知構成の修復

専用KMSキー（自動ローテーション）、SNS、SQS検証キュー、試験専用アラームをCloudFormationに追加した。通知先はユーザーの最新指定を使用し、メールアドレスは本記録・テンプレートには保存しない。両実監視アラームのAlarmActions/OKActionsをSNSへ接続。

追加時の1回目はSNS TopicPolicyの各StatementにSidがなく、`Invalid parameter: Every policy statement must have a unique ID` でロールバックした。全Statementに一意のSidを設定し再適用。`qa-notifications-v2-20261211` 変更セットは追加とアラームの置換なし変更だけで、最終 **UPDATE_COMPLETE**。失敗時に保持された今回新規の未使用KMSキー `b154ae34-d955-47d4-a7d8-f9833fd84ee6` は、現行SNS/SQSが別キーを参照することを確認し、12/18 UTCまでの削除予約（PendingDeletion、7日猶予）。既存アプリのキーを削除していない。

### 通知の到達検証

通知試験: 試験専用アラームをSetAlarmStateでALARM→OKにし、CloudWatch Action履歴がSucceeded、SNS経由SQSで両方を受信。障害message `1d3d69d3-0541-4bcd-83f8-a6d59ed8d5f0`（03:51:11.135 UTC）、復旧message `c231f452-ba33-402f-b74c-478bf241a5ce`（03:51:35.419 UTC）。実稼働アラームの状態を手で変更していない。

利用者がメール購読を確認後、GetSubscriptionAttributesの `PendingConfirmation=false` を再取得した。03:52 UTCのNotificationCanary=0により03:53:09.006 UTCに **Threshold Crossed** でALARMへ遷移し、SNS ActionがSucceeded。これにより手動状態変更だけでなくメトリクス評価からの発火も確認。後に1を投入し、03:53:34.741 UTCにメール確認用のOK復旧通知を送った。SNSアクション成功・キュー受信と、メールボックス到達は別に判定する。

最終AWSヘルス読み戻し: 実監視2件・検証1件がOK、ActionsEnabled=true、対象ALB targetはhealthy、AdministrativeOverride=no_override。

### リポジトリ検証

- cfn-lint 1.40.4: pass。
- CloudFormation ValidateTemplateと変更セット作成: pass。
- cfn-guard 3.2.1: 暗号化、ローテーション、Alarm/OK actions、監視専用リソースの5ルールpass。ローテーションを無効にした負例は拒否。
- Python構文、Node構文、IAM JSON、git diff --check: pass。
- backend/frontend/shared type-check、backend/frontend lint、backend/frontend build: pass。
- backend unit: 473 pass。DATABASE_URL未設定のためDB統合389件は今回のローカル再実行ではskip（過去の実行記録と混同しない）。frontend: 460 pass。
- pnpmのグローバル版はpackageManager指定10.12.1と異なり、pnpm.overrides無視の警告が出た。依存インストール・lockfile変更は実施せず既存node_modulesで検証。Nextの既存workspace root/metadataBase警告も残る。

今回のアプリソース差分はなし。インフラ定義・検証手順・QA記録を変更したため、Vercelの公開UIを再ビルド／再デプロイする必要はない。

### 未検証項目と次の担当

| 項目 | 状態・次の作業 | 誰が進めるか |
| --- | --- | --- |
| AWS通知メール到達 | **合格**。利用者からALARM/OK両方のメール到達確認を受領 | 完了 |
| 公開URLのMFAブラウザE2E | **合格**。下記追記の公開ステージングで9項目成功。既存運営アカウントのMFAは変更なし | 完了。スマートフォン実認証アプリは別検証 |
| SMTPによる招待・アプリ内連携通知 | runtime MAIL_DRIVER=none。今回のCloudWatch→SNSとは別経路 | 送信ドメイン／SMTP方式確定後に設定・受信確認 |
| 別ホスト復旧 | **合格**。下記追記の新規EC2で48テーブルの内容一致、MFA API成功 | 完了 |
| オフサイト・リージョン全損・定期バックアップ | 今回は同じリージョン・AZ。保存先／保持・RPO/RTO、DNS切替は未確定・未検証 | 運用条件確定後に別途受入 |
| Excel実アプリ | 前記の接続timeoutから未再開 | 接続復旧後に開発側でCSV/XLSX表示確認 |

障害の修復完了と、運用全体の全項目合格は区別する。AWSで確認できた対象はステージングであり、本番prodやVercel/Redisの既存ログイン資格情報の検証に置き換えない。

## 追記: 公開画面MFA・別ホスト復旧（2026-12-11 JST）

### 検証範囲と保護

ユーザーから障害・復旧の通知メールが両方届いたとの確認を受領。公開画面は `https://staging.revenewstream.com` の実API接続を対象とし、既存運営アカウントではなく今回だけのランダムな検証アカウントを使用する。Vercelデモの認証や本番prod全体を検証したという意味ではない。

復旧元は `i-06ba3ad5babadb971`、復旧先は新設の `i-0bb59f109625268ff`。既存サービスの停止・再起動、DBの上書き、ALBの切替は行わない。復旧先は同じ東京リージョン・AZの別EC2で、受信ポートなし、IMDSv2必須、ディスク暗号化。原本ディスクを直接接続せず、暗号化スナップショットから作ったコピーだけを読み取り専用で使用する。

### バックアップ作成と権限の補正

準備execution `85fb11f5-32ea-4308-9c8e-4008bd19c44b` はSuccess。PostgreSQLのexported snapshotを保持し、同じ整合点でpg_dumpと全テーブルの件数・行内容ダイジェストを作成。48テーブル、1132行（一時検証ユーザー1件を含む）、343150 bytes。SHA256 `b4e055bd282b7729bae5c9b5cf0fda0b430ea50e62518cff0c3ca71c97ffae56`。認証情報とMFA鍵はホスト内の0700ディレクトリ／0600ファイルだけで扱い、SSM出力・QA記録には載せない。

スナップショット `snap-07c7707497c7b33fa` はcompleted / 100%。新しい復旧先のcloud-initとPostgreSQL起動はexecution `4e2e312d-cf96-424b-b522-727a7fd04164` でSuccess。

検証用CloudFormationの初回作成では専用実行ロールに `ec2:DescribeAvailabilityZones` が不足しており、リソース作成前にROLLBACK_COMPLETE。読み取り権限を追加してv2スタックを作成した。バックアップコピーの初回追加では `ec2:CreateVolume` の許可対象に元スナップショットARNが不足しAccessDenied。今回のスナップショット1個に限定して追加した。いずれも復旧試験用の権限不足で、既存アプリの障害ではない。失敗履歴を残し、修正後の実行結果を別に記録する。

### 別ホスト復旧の結果

`attach-backup-v2` はBackupCopy/BackupAttachmentのみAddし、スタックUPDATE_COMPLETE。コピーは `vol-02072273d3983a0f4`。bootstrap初回はext4パーティションがrootとbootの2個あり、安全側の一意性チェックで停止した。全パーティションのラベル・mount状態を確認し、volumeシリアル＋`cloudimg-rootfs`＋未マウントを条件に補正。再実行 `35d018a7-9a2c-4b8a-94b6-a9a8e200e6e0` はSuccess。

復旧execution `1499ed32-0dc0-4455-9910-a3b0e4b0c9c0` / command `1afd1cdf-8792-4678-b0e6-c31b174fbbe5`: **Success / exit 0**。

- `backupSha256Verified=true`。
- `matchedTables=48`, `matchedRows=1132`。件数と各テーブルの全行内容ダイジェストが同一snapshotのmanifestと一致。
- 新規DB `revest_qa_restore_20261211_2` のpg_restore部分は2.47秒。EC2準備、snapshot作成、ブラウザ準備を含む総復旧時間ではなく、RTO保証ではない。
- 復旧先の隔離APIでログイン、MFA登録、有効化後のパスワード単独拒否、TOTPログイン、TOTP再利用拒否、回復コードログイン、回復コード再利用拒否、refresh→認証付き読み取りの8項目合格。
- 元のOSサービス・timerを新ホストで起動していない。検証APIは127.0.0.1の一時ポートだけで、メール送信は無効。

### 公開画面MFAの結果

公開HTTPSをChromiumから操作したexecution `f46f31e0-c737-4320-b471-5f32a6fe1af9` / command `b7c170df-13ae-4649-af7c-18e1b802bb91`: **Success / exit 0**。モック・route interceptionなし、稼働フロントエンドと実APIで9項目合格。

1. 一時アカウントのパスワードログイン。
2. 設定画面からQR表示、TOTP入力、MFA有効化、回復コード10個の発行。
3. パスワードだけでは401、MFA確認画面を表示し、mainを開かない。
4. 実際の次の30秒ステップのTOTPでログイン。
5. TOTPログイン後、再読込してmainを維持。`/auth/me` は200。
6. 回復コードでログイン。
7. 回復コードログイン後、再読込してmainを維持。
8. 同じ回復コードの再使用は401。mainを開かない。
9. 別の回復コードでログイン、残数8を表示、検証ユーザーだけMFA無効化してログアウト。

先行のブラウザ起動ではe2e/node_modulesが配布物に存在せずMODULE_NOT_FOUND。配布物内のpnpm storeにある固定版Playwright 1.64.1へ参照を修正した。次の試行はログインAPI以前、page.gotoの20秒timeout。ALBの443が既存3つの/32に制限され、新設ホストのIPが含まれていなかった。CloudFormationのPublicMfaAccessだけを追加して新設ホスト1個の/32・443を一時許可した後、上記全試験が成功した。0.0.0.0/0への開放や既存許可リストの置換は行っていない。このネットワーク条件は今回の新設検証ホストの原因であり、過去の利用者ログイン不一致の原因と断定しない。

### 後片付け・既存環境の最終確認

削除execution `a56f286c-c933-4a7d-b90a-1ef0d1dd7c30` / command `533dfee0-b0a2-4fc5-8767-04bb9bdfb4b6`: **Success / exit 0**。`temporaryPublicAccountRemoved=true`, `originalUserRecordsUnchanged=true`。パスワード・MFA列を含む元User全行の検証前後一致を確認。一時ファイル6個と作業ディレクトリを削除し、監査履歴は残した。backend/frontend/PostgreSQLはすべてactive。

コピーのunmount execution `ba2a92d4-f457-40cc-841f-465f4a71b0ef` はSuccess。その後、今回のv2 QAスタックとリソース未作成の初回失敗スタックはともにDELETE_COMPLETE。

- 復旧先 `i-0bb59f109625268ff`: terminated。元ホスト `i-06ba3ad5babadb971`: running。
- 今回のroot `vol-095ab86d581fb58f2` とbackup copy `vol-02072273d3983a0f4` を正確なIDでDescribeVolumes: `Volumes=[]`。
- 今回のsnapshot `snap-07c7707497c7b33fa` を正確なIDでDescribeSnapshots: `Snapshots=[]`。
- 一時ALB ingress `sgr-02ac0ad30a991ab62` はスタックとともに削除。ALBの443は検証前の3つの/32と一致。
- 今回だけの `revest-stg-restore-cfn` とinline policyを削除。既存QA Automationロールから新ホストARNだけを削除し、元ホストとAWS-RunShellScriptの対象指定へ戻した。
- 元ALB targetは `State=healthy`, `AdministrativeOverride.State=no_override`。対象監視スタックのアラーム3件はすべて `StateValue=OK`, `ActionsEnabled=true`。

### 今回の検証とmain反映範囲

新しいCloudFormation定義・専用IAM policy・bootstrap/復元/公開MFA/後片付けスクリプト・運用手順・本QA記録を追加。アプリソース／依存関係／既存デプロイは変更していない。

- Python構文、Node構文、IAM JSON、git diff --check: pass。
- cfn-lint 1.40.4、cfn-guard 3.2.1: pass。新ホストの暗号化・IMDSv2・受信禁止、追加ALB許可の443・単一/32を検査。許可範囲を0.0.0.0/0へ広げる負例は拒否。
- CloudFormation変更セット・実作成・実削除、公開ブラウザ9項目、別ホストMFA API8項目、48テーブルの復元照合を実行済み。
- アプリのtype/lint/build/unitは上記82d9709時点と同じソースの既存結果を参照し、今回再実行したとは扱わない。

残る範囲は、スマートフォン実認証アプリ、SMTPの招待／連携通知、定期バックアップの運用要件とオフサイト／リージョン障害・DNS切替、Excel実アプリの接続復旧後の確認。今回の公開ステージングMFA、別EC2への復元、AWS障害／復旧メール到達は完了。


## 後続: 定期バックアップ・東京内の復旧

利用者の追加指示により、東京の定期S3バックアップ、別AZからの復元、RPO/RTO案を追加検証した。[定期バックアップQA](2026-12-11-scheduled-backup-qa.md)を最新の結果として参照。別リージョン保管は利用者判断で保留し、東京リージョン全体の障害復旧を完了扱いにしていない。
