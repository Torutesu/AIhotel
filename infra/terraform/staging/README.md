# レブスト検証環境

東京のアプリ用。プロファイルは revenewstream、アカウントは 255378883650。既存の基盤用 state と別の application/stg/terraform.tfstate を使う。

2026-12-11 に staging.revenewstream.com と origin.staging.revenewstream.com の東京証明書を CloudFormation の revest-stg-certificate で発行した。Cloudflare の検証 CNAME 2件は DNS のみで登録済み。自動更新に必要なため維持する。Terraform は発行済み証明書を参照する。アプリの公開先を作る定義は含まない。

AccountFullAccessRole からの ACM RequestCertificate は Terraform と AWS MCP の両方で KMS AccessDeniedException。CloudTrail の記録は AccessDenied / An unknown error occurred。専用の CloudFormation 実行ロールでは RequestCertificate と KMS CreateGrant が成功。元のセッションに対する具体的な拒否条件は未確定。

CloudFront 用 us-east-1 の CloudFormation CreateStack は組織ポリシー p-3i1stvpa で明示的に拒否された。東京の失敗と同じ原因とは断定できない。管理アカウントで適用範囲の確認が必要。公開用の配信経路は未開通。

## 東京単独の実機検証（2026-12-11）

上記のCloudFront経由の構成とは別に https://staging.revenewstream.com/ を開通した。Cloudflare DNSのみ → 東京のALB revest-stg-web（HTTPS 443、TLS 1.2以上）→ EC2上のNext.js（3000）→ 同一ホスト内のExpress・PostgreSQL 16。ALBのリスナーはスタック revest-stg-listener で管理。ALB本体・ターゲットグループ・セキュリティグループ・EC2はTerraformの管理外。AWS側の Project タグは revest-stg-web。アクセスは検証時の送信元IPv4 3件の /32 に限定し、EC2への着信はALBからの3000のみ。送信元回線が変わった場合は許可範囲を確認する。

アプリの初回配備はコミット 6d45bda。検証専用のテナントと50室の施設を作成し、デモモード無効をビルド後に確認。専用キーは作成後7日で失効。合成データだけを使う。EC2は t3.large、暗号化された24 GiBのルートボリューム上にDBを保存する。インスタンスを終了するとボリュームは削除される。常時課金がある。RDS・多重化・バックアップは未構成。本番利用不可。

このPCから公開DNSとHTTPSを使い、前日履歴をAPIで登録後、pc-agentで当日予約とTLのCSVを送信。別施設IDは403。画面の予約比較で2室泊→4室泊、4人泊→8人泊、2万円→4万円を確認。12月21日の日別料金カレンダーは8.0%、4万円、TL-A17。これはAWS内で完結するCodeBuild試験とは別の結果。

### 受信後の自動再計算とチャット

東京のEC2上で [systemd ユニット](../../staging-smoke/systemd) を有効にした。約30秒ごとに確定した予約の取得を確認し、対象施設で未処理の取得を再計算する。Claudeキーが未設定の環境に、単日の予約・ランクを施設内のDBから回答する処理を配備した。

- 2026-12-21の合成予約を4室から48室へ更新。受信後の計算待ちはチャットに表示し、完了後は料金カレンダーとチャットに予約48室、残り2室、売上480,000円、TL現在ランクAS、推奨R01を反映。予測稼働率96.4%。計算根拠では稼働率からR02を算出し、前回との差が1段階のため既存設定によりR01を維持した。
- 2026-12-22は別の合成画面データを、TL照合コマンドでCSV化して送信。この端末から公開DNSのHTTPSで取り込み、料金カレンダーAPIとチャットにATが表示された。施設ID不一致の観測ではCSV生成が止まり、連携キーと異なるレブスト施設IDの送信はAPIで403となった。
- 取得・送信の接続は検証用施設で確認した。現地Windowsのブラウザ、朝のスケジュール、TLへの反映、二段階認証メールは現地での疎通を要する。
- 合成の認証待ちを送信し、連携履歴で `TL_LINCOLN AUTH_REQUIRED` を確認した。停止中のCSV生成は拒否され、再開操作後に新たに取得したデータを取り込めた。ステージングの通知宛先は未設定。
