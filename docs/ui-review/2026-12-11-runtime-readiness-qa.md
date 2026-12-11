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
