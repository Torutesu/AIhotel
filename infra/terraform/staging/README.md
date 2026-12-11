# レブスト検証環境

東京のアプリ用。プロファイルは revenewstream、アカウントは 255378883650。既存の基盤用 state と別の application/stg/terraform.tfstate を使う。

2026-12-11 に staging.revenewstream.com と origin.staging.revenewstream.com の東京証明書を CloudFormation の revest-stg-certificate で発行した。Cloudflare の検証 CNAME 2件は DNS のみで登録済み。自動更新に必要なため維持する。Terraform は発行済み証明書を参照する。アプリの公開先を作る定義は含まない。

AccountFullAccessRole からの ACM RequestCertificate は Terraform と AWS MCP の両方で KMS AccessDeniedException。CloudTrail の記録は AccessDenied / An unknown error occurred。専用の CloudFormation 実行ロールでは RequestCertificate と KMS CreateGrant が成功。元のセッションに対する具体的な拒否条件は未確定。

CloudFront 用 us-east-1 の CloudFormation CreateStack は組織ポリシー p-3i1stvpa で明示的に拒否された。東京の失敗と同じ原因とは断定できない。管理アカウントで適用範囲の確認が必要。公開用の配信経路は未開通。

## 東京単独の実機検証（2026-12-11）

上記のCloudFront経由の構成とは別に https://staging.revenewstream.com/ を開通した。Cloudflare DNSのみ → 東京のALB revest-stg-web（HTTPS 443、TLS 1.2以上）→ EC2上のNext.js（3000）→ 同一ホスト内のExpress・PostgreSQL 16。ALBのリスナーはスタック revest-stg-listener で管理。ALB本体・ターゲットグループ・セキュリティグループ・EC2はTerraformの管理外。AWS側の Project タグは revest-stg-web。アクセスは検証時の送信元IPv4 3件の /32 に限定し、EC2への着信はALBからの3000のみ。送信元回線が変わった場合は許可範囲を確認する。

アプリはコミット 6d45bda。検証専用のテナントと50室の施設を作成し、デモモード無効をビルド後に確認。専用キーは作成後7日で失効。合成データだけを使う。EC2は t3.large、暗号化された24 GiBのルートボリューム上にDBを保存する。インスタンスを終了するとボリュームは削除される。常時課金がある。RDS・多重化・バックアップ・再計算の定期実行は未構成。本番利用不可。

このPCから公開DNSとHTTPSを使い、前日履歴をAPIで登録後、pc-agentで当日予約とTLのCSVを送信。別施設IDは403。画面の予約比較で2室泊→4室泊、4人泊→8人泊、2万円→4万円を確認。12月21日の日別料金カレンダーは8.0%、4万円、TL-A17。これはAWS内で完結するCodeBuild試験とは別の結果。
