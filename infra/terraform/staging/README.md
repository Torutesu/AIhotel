# レブスト検証環境

東京のアプリ用。プロファイルは revenewstream、アカウントは 255378883650。既存の基盤用 state と別の application/stg/terraform.tfstate を使う。

2026-12-11 に staging.revenewstream.com と origin.staging.revenewstream.com の東京証明書を CloudFormation の revest-stg-certificate で発行した。Cloudflare の検証 CNAME 2件は DNS のみで登録済み。自動更新に必要なため維持する。Terraform は発行済み証明書を参照する。アプリの公開先を作る定義は含まない。

AccountFullAccessRole からの ACM RequestCertificate は Terraform と AWS MCP の両方で KMS AccessDeniedException。CloudTrail の記録は AccessDenied / An unknown error occurred。専用の CloudFormation 実行ロールでは RequestCertificate と KMS CreateGrant が成功。元のセッションに対する具体的な拒否条件は未確定。

CloudFront 用 us-east-1 の CloudFormation CreateStack は組織ポリシー p-3i1stvpa で明示的に拒否された。東京の失敗と同じ原因とは断定できない。管理アカウントで適用範囲の確認が必要。公開用の配信経路は未開通。
