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
| AWS通知メール到達 | SNS購読は確認済み。ALARM/OK受信の利用者確認を待つ | 利用者の受信確認が必要 |
| 公開URLのMFAブラウザE2E | 今回は稼働dist＋隔離DBのHTTP API試験。既存運営アカウントにMFAを設定していない | 開発側で隔離ブラウザ受入環境を用意して継続 |
| SMTPによる招待・アプリ内連携通知 | runtime MAIL_DRIVER=none。今回のCloudWatch→SNSとは別経路 | 送信ドメイン／SMTP方式確定後に設定・受信確認 |
| オフサイト・ホスト全損復旧 | 同一ホストの論理復元のみ合格。定期バックアップ・保存先／保持・RPO/RTOは未確定 | 運用条件確定と別ホスト復元試験が必要 |
| Excel実アプリ | 前記の接続timeoutから未再開 | 接続復旧後に開発側でCSV/XLSX表示確認 |

障害の修復完了と、運用全体の全項目合格は区別する。AWSで確認できた対象はステージングであり、本番prodやVercel/Redisの既存ログイン資格情報の検証に置き換えない。
