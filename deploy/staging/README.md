# ステージング監視・復旧QA

対象は AWS account `255378883650` / Tokyo / `revest-stg-web`。本番prod、Vercelデモ、既存の失敗スタックを変更する手順ではない。

## 監視

`health-repair.yaml` は `revest-stg-health-repair` の宣言。既存EC2・ALB・DBは参照のみ。専用CloudFormation実行ロールを指定して変更セットを作成し、削除・置換がないことを確認して適用する。アラームは実ALBのHealthyHostCountとホストのHostHealthyを監視する。

通知はCloudWatch → カスタマー管理KMSキーで暗号化したSNS → 暗号化SQS検証キュー。メール購読は利用者指定の宛先にのみ追加し、宛先をリポジトリに保存しない。SNSのAWS管理キーではCloudWatchの暗号化権限を追加できないため専用キーを使う。KMSキー・アラーム・SNS/SQSにはAWSの利用料金が発生する。無料とは扱わない。

検証キューは24時間保持。`qa-notification` アラームだけで合成障害／復旧を発生させ、稼働アプリのアラームを偽装しない。メールの購読確認と、実メール到達確認はキュー受信とは別の完了条件。

```sh
cfn-lint deploy/staging/health-repair.yaml
cfn-guard validate -r deploy/staging/monitoring.guard -d deploy/staging/health-repair.yaml
```

検証版: cfn-lint 1.40.4 / cfn-guard 3.2.1。独自Guardルールは暗号化・キーローテーション・通知接続・監視以外のリソース混入を検査する。これだけで包括的なセキュリティ認証とはしない。

## SSM実行権限

`iam-roles.json` は修復時に作成した専用ロールの定義。SSMは `revest-stg-qa-automation`、CloudFormationは `revest-stg-health-cfn` を使用する。既存ホストロールや呼び出し元へ管理者権限を追加しない。SSMのSendCommandは対象EC2 1台とAWS-RunShellScriptに限定する。

公開版ではなくホストの実行アプリを検証する場合、まず `inspect-runtime.sh` を静的なAutomationドキュメントから実行する。コマンドを自由入力する公開ドキュメントは作らない。環境変数は値を出力せず有無だけ確認する。

## 復旧・MFA検証

`restore-qa.py` と `verify-restored-mfa.mjs` を対象ホストのrootだけ読める作業ディレクトリに配置し、専用SSM Automation経由で実行する。

- sourceがローカル `revest` であることを検証し、毎回新しい `revest_qa_restore_<UTC timestamp>` DBだけを作成する。既存DB名があれば停止する。
- pg_dumpの一貫したスナップショットをpg_restoreする。元DBには読み取りのみ。dumpは0600、ディレクトリ0700。
- 稼働中のbackendの設定をホスト内メモリだけで引き継ぐ。検証用JWT鍵は新規生成し、メール／webhookは無効。MFA暗号鍵やDB接続値を出力しない。
- 実行中と同じ `/opt/revest/backend/dist` のAPIを127.0.0.1の一時ポートで起動する。検証アカウントは隔離DBだけに作成する。
- MFA登録、TOTPログイン、TOTP再利用拒否、回復コード利用／再利用拒否、refreshと認証付き読み取りを確認する。
- 元DBのUserレコード全体の集約ハッシュを前後比較し、値は出力せず一致だけ記録する。既存のパスワード・MFA・セッションを更新しない。
- これは同一ホスト内の論理復元試験。オフサイトバックアップ、ホスト全損、ブラウザMFA E2E、定期バックアップRPO/RTOを証明しない。

失敗時は診断を秘匿した段階名だけ返す。実施者は検証後に今回作成した正確なDB名・dumpパスを記録し、それらだけを削除する。ワイルドカードでDBを削除しない。既存DB、既存バックアップ、稼働サービスには触れない。

## ロールバック

監視の変更に問題がある場合は直前の成功テンプレートへの変更セットを適用する。アプリの再デプロイやDB復元は不要。障害通知を止める場合は該当アラームのアクションだけを無効化する。KMSキーは運用開始後の削除・置換では保持し、既存通知を読めなくしない。初回作成の失敗で残る検証専用キーは、未使用を確認して削除予約する。

実行結果・未検証範囲は `docs/ui-review/2026-12-11-runtime-readiness-qa.md` に記録する。

## 別ホストへの復旧と公開MFA

`cross-host-qa.yaml` は試験専用の新しいEC2・SG・バックアップコピーだけを作る。既存ホストのAMIを起動する方法は、コピーされた監視・取り込みtimerまで動く可能性があるため使用しない。元と同じUbuntu公式AMIの新規OSへ、バックアップを読み取り専用の追加ディスクとして接続する。SGは受信ルールなし、外向き80/443だけ。公開IPv4はSSMとブラウザから公開URLへ到達するためで、Web/SSH/DBを外部公開しない。

1. `prepare-cross-host.py`: 既存Userの照合値を保存し、ランダムな資格情報の `qa-public-mfa-*@example.invalid` だけを新規作成。元の運営資格情報に触れない。pg_export_snapshotで保持した同じ読み取り専用トランザクションからpg_dumpと全テーブルの件数・行ハッシュを取得する。秘密値はroot専用ディレクトリ内だけに保存。
2. 作成完了後、元の暗号化EBSのスナップショットを作成する。DB復旧には生のPostgresデータ領域ではなく、完了済み論理dumpを使う。
3. cfn-lint・`cross-host.guard`・CloudFormation検証と変更セットを確認し、新規ホストだけを追加する。BackupSnapshotIdが空の初回はホスト準備のみ。snapshot完了後に値を入れる更新は、BackupCopy/BackupAttachmentの追加だけ。既に接続済みの値を空へ戻す操作は、試験コピーを削除するため検証途中では行わない。
4. `bootstrap-cross-host.py <コピーのVolumeId>` でディスクのシリアルと `cloudimg-rootfs` ラベルを照合し、未マウントのrootパーティションだけを `ro,noload` でmountする。boot用ext4と混同しない。元ホストのvolumeをdetach/attachしない。コピー側のsystemdユニットやtimerは開始しない。
5. bootstrapは `/opt/revest` とNode実行ファイルだけを新ホストへコピーし、Playwright ChromiumとOS依存を新ホストにインストールする。`verify-cross-host.py` で新規DBへ復元し、全テーブルのハッシュと件数を比較してから同じbackend distのMFA API試験を実行する。復旧先のDB資格情報とJWT鍵は新規生成する。
6. ステージングALBがIP制限されている場合だけ、PublicAlbSecurityGroupIdを指定する。PublicMfaAccessが検証ホストのpublic IPv4 1個（/32）の443を一時許可する。既存ルールを変更せず、スタック削除時にこの1件だけ撤去する。`public-mfa-qa.mjs` は別ホストのChromiumから実際の公開HTTPS URLにアクセスする。録画・trace・スクリーンショット・HTTP本文を記録しない。試験専用アカウント以外を拒否し、通常のレート制限内で実行する。
7. 終了後、`cleanup-public-mfa.py` で正確なIDとメールを照合した試験アカウントのみ削除し、元User全行が一致することを確認。監査履歴は保持。今回の秘密ファイルを削除する。
8. QA用スタックと今回のsnapshot、追加した実行権限だけを片付ける。原本EBS・元ホスト・既存アカウント・既存バックアップは削除しない。試験コピーは一時資源なのでDeletionPolicy=Delete。処理前後のIDを記録し、名前prefixだけで一括削除しない。

EC2・EBS・snapshotは試験時間分の従量費用が発生する。この検証は別ホストへの復元と公開画面の操作を対象とし、リージョン全損・DNS切替・運用のRPO/RTO保証は別の受入条件。
