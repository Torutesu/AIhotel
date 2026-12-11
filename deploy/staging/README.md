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
