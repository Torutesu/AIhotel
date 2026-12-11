# レブスト検証環境

東京のアプリ用。プロファイルは revenewstream、アカウントは 255378883650。既存の基盤用 state と別の application/stg/terraform.tfstate を使う。

2026-12-11 に staging.revenewstream.com と origin.staging.revenewstream.com の東京証明書を CloudFormation の revest-stg-certificate で発行した。Cloudflare の検証 CNAME 2件は DNS のみで登録済み。自動更新に必要なため維持する。Terraform は発行済み証明書を参照する。アプリの公開先を作る定義は含まない。

AccountFullAccessRole からの ACM RequestCertificate は Terraform と AWS MCP の両方で KMS AccessDeniedException。CloudTrail の記録は AccessDenied / An unknown error occurred。専用の CloudFormation 実行ロールでは RequestCertificate と KMS CreateGrant が成功。元のセッションに対する具体的な拒否条件は未確定。

CloudFront 用 us-east-1 の CloudFormation CreateStack は組織ポリシー p-3i1stvpa で明示的に拒否された。東京の失敗と同じ原因とは断定できない。管理アカウントで適用範囲の確認が必要。公開用の配信経路は未開通。

## 東京単独の実機検証（2026-12-11）

上記のCloudFront経由の構成とは別に https://staging.revenewstream.com/ を開通した。Cloudflare DNSのみ → 東京のALB revest-stg-web（HTTPS 443、TLS 1.2以上）→ EC2上のNext.js（3000）→ 同一ホスト内のExpress・PostgreSQL 16。ALBのリスナーはスタック revest-stg-listener で管理。ALB本体・ターゲットグループ・セキュリティグループ・EC2はTerraformの管理外。AWS側の Project タグは revest-stg-web。アクセスは検証時の送信元IPv4 3件の /32 に限定し、EC2への着信はALBからの3000のみ。送信元回線が変わった場合は許可範囲を確認する。

アプリの初回配備はコミット 6d45bda。検証専用のテナントと50室の施設を作成し、デモモード無効をビルド後に確認。専用キーは作成後7日で失効。合成データだけを使う。EC2は t3.micro（CPUクレジット Standard、1 GiB RAM）、暗号化された24 GiBのルートボリューム上にDBを保存する。インスタンスを終了するとボリュームは削除される。常時課金がある。RDS・多重化・バックアップは未構成。本番利用不可。

このPCから公開DNSとHTTPSを使い、前日履歴をAPIで登録後、pc-agentで当日予約とTLのCSVを送信。別施設IDは403。画面の予約比較で2室泊→4室泊、4人泊→8人泊、2万円→4万円を確認。12月21日の日別料金カレンダーは8.0%、4万円、TL-A17。これはAWS内で完結するCodeBuild試験とは別の結果。

### 受信後の自動再計算とチャット

東京のEC2上で [systemd ユニット](../../staging-smoke/systemd) を有効にした。約30秒ごとに確定した予約の取得を確認し、対象施設で未処理の取得を再計算する。Claudeキーが未設定の環境に、単日の予約・ランクを施設内のDBから回答する処理を配備した。

- 2026-12-21の合成予約を4室から48室へ更新。受信後の計算待ちはチャットに表示し、完了後は料金カレンダーとチャットに予約48室、残り2室、売上480,000円、TL現在ランクAS、推奨R01を反映。予測稼働率96.4%。計算根拠では稼働率からR02を算出し、前回との差が1段階のため既存設定によりR01を維持した。
- 2026-12-22は別の合成画面データを、TL照合コマンドでCSV化して送信。この端末から公開DNSのHTTPSで取り込み、料金カレンダーAPIとチャットにATが表示された。施設ID不一致の観測ではCSV生成が止まり、連携キーと異なるレブスト施設IDの送信はAPIで403となった。
- 取得・送信の接続は検証用施設で確認した。現地Windowsのブラウザ、朝のスケジュール、TLへの反映、二段階認証メールは現地での疎通を要する。
- 合成の認証待ちを送信し、連携履歴で `TL_LINCOLN AUTH_REQUIRED` を確認した。停止中のCSV生成は拒否され、再開操作後に新たに取得したデータを取り込めた。ステージングの通知宛先は未設定。

### CloudWatch監視とコスト

CloudFormationスタック `revest-stg-observability` で、東京のステージングに次の2件を管理する。

| アラーム | 判定 |
| --- | --- |
| `revest-stg-observability-no-healthy-target` | ALB対象グループの正常ホスト数が0か、メトリクスが欠落 |
| `revest-stg-observability-host-health-failed` | APIとDBの準備状態、再計算タイマー・最近の実行、30分超の適用済み未処理予約を1分ごとに確認。異常または報告が途切れた場合に検知 |

判定は各アラームとも1分間隔の直近3点中2点。監視はCloudWatchコンソールに表示される。外部配信と自動停止は設定していない。

再配備時は [監視定義](../../staging-smoke/monitoring) の `stack.yaml` を使用し、ALBと対象グループのARN末尾およびEC2 IDを渡す。EC2の既存専用ロールには `instance-policy.json` を付ける。CloudFormationの専用ロールは `cloudformation-role-*.json` の信頼・権限定義を使う。アラーム操作対象はこのスタックの2件に限る。レポーターには施設名、件数、予約内容を送らせず、成功を1、異常を0で発行する。

EC2には `health.py` を `/opt/revest-monitor/health.py` に置き、`/etc/revest-monitor` に `MONITOR_AWS_REGION`、`MONITOR_INSTANCE_ID` を設定する。[systemdユニット](../../staging-smoke/systemd) の `revest-monitor.timer` と `revest-monitor.service` を配置し、タイマーを有効化する。Python 3とAWS SDKが必要。

2026-12-11の公開従量単価で、月730時間稼働時はEC2 $9.93、ALB $17.74、パブリックIPv4 3件 $10.95、gp3 24 GiB $2.30、CloudWatchの標準アラーム2件とカスタムメトリクス1件 $0.50、固定相当額は月約$41.42。ALBのLCU、転送、無料枠を超えたAPI利用、税、他のリソースは別。AWS Budgetsの `hotel-revenue-stg-monthly` は月$150で、このAWSアカウント全体が対象。実績80%・100%、予測100%でメール通知する。強制停止は行わないため、通知後の累積額も確認する。

変更後にこの端末から再度合成CSVをHTTPS送信し、別施設IDは403、検証施設の再計算は `SUCCEEDED` を確認した。新しい計算時刻で予約48室と推奨R01をチャットから取得できた。CloudWatchでは、報告開始直後のサンプル不足によるホストアラームと、正常な報告が揃ったあとの `OK` への復帰を確認した。ALBアラームも `OK`。


#### ステージング最小構成の動作確認

2026-12-11に2 GiBのt3.smallで疎通・取り込みを試した後、1 GiBのt3.microへ縮小した。CPUクレジットはStandard。ストレージ割り当ては24 GiBのままで、暗号化されたルートEBS内に1 GiBのスワップ `/revest-stg.swap` を確保した。スワップはrootのみ読み書きでき、`/etc/fstab` に登録されている。`/etc/sysctl.d/90-revest-stage-swap.conf` で `vm.swappiness = 10` を設定した。

再起動直後にALBの応答タイムアウトとホスト監視の単発エラーを確認した。復帰後のHTTPS確認5回はすべて200、ALBとCloudWatchアラーム2件は正常だった。1 GiB構成で予約751行とTL料金1行のHTTPS送信、施設違いの403、予約の解析とチャットからの照会を確認した。実データの長期・同時負荷は未検証。メモリ不足や継続的な応答遅延が出た場合はt3.smallへ戻せる。

固定費をさらに削る場合、大きい項目はALB本体とALBの公開IPv4 2件（計月約$25.04）。Cloudflare Tunnelに置き換えて既存の接続元制限を実装・検証できれば、EC2側IPv4 1件を残してAWS固定相当額は月約$16.28。切り替えにはCloudflareの管理接続が必要。現行DNS・アクセス制限・ALBアラームはそのまま稼働中。
