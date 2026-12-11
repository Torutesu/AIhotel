# レブスト検証環境

`revenewstream` プロファイル・東京アプリ環境用。基盤の `envs/stg/terraform.tfstate` は別作業で管理されているため変更しない。
このディレクトリは `application/stg/terraform.tfstate` を使う。対象アカウントは provider の `allowed_account_ids` で固定。

現在はHTTPSの前提となるACM証明書の定義。**ECS・RDS・画面が起動する定義ではない。**

- 画面/API: `https://staging.revenewstream.com`。取り込みも同じホストの `/api/v1/integrations/…` を使う。
- CloudFront用証明書は us-east-1、ALB用は東京。アプリとDBは東京。
- DNSはCloudflareでDNSのみ（プロキシ無効）。Terraformの `dns_validation` 出力をCNAME登録する。
- 既存のルートドメイン・メールのDNSを変更しない。
- PCに渡すのはURL・割り当て済み施設ID・その施設だけの連携キー。

2026-12-11: `init` とAWS認証は成功。両証明書の作成は ACM からの KMS `AccessDeniedException` で失敗。証明書発行・公開API稼働は未達。
`AccountFullAccessRole` は AdministratorAccess を持つが、KMSエラーの具体的な拒否元は未確定。権限追加で解決すると断定しない。
CLIのlogin_sessionをTerraform SDKが直接読めない環境では、`aws configure export-credentials --profile revenewstream --format process` を
credential_processとしてプロセス間で渡す。認証値を表示・設定ファイル保存しない。

次の構築単位は issue #135/#136 に沿った private ECS/backend/RDS、HTTPS ALB+CloudFront、ジョブ、監視、バックアップ。
証明書エラーの解消前に、保護を外したHTTP公開先を本番データ用として作らない。
受信完了後の再計算は `job integration-recompute` を毎分〜5分おきに実行する。
本番用のメール・LLM・MFA暗号鍵の設定と外部送信条件の確認も必要。
