# レブスト検証環境

東京のアプリ用。プロファイルは revenewstream、アカウントは 255378883650。既存の基盤用 state と別の application/stg/terraform.tfstate を使う。

2026-12-11 に staging.revenewstream.com と origin.staging.revenewstream.com の東京証明書を CloudFormation の revest-stg-certificate で発行した。Cloudflare の検証 CNAME 2件は DNS のみで登録済み。自動更新に必要なため維持する。Terraform は発行済み証明書を参照する。アプリの公開先を作る定義は含まない。

AccountFullAccessRole からの ACM RequestCertificate は Terraform と AWS MCP の両方で KMS AccessDeniedException。CloudTrail の記録は AccessDenied / An unknown error occurred。専用の CloudFormation 実行ロールでは RequestCertificate と KMS CreateGrant が成功。元のセッションに対する具体的な拒否条件は未確定。

CloudFront 用 us-east-1 の CloudFormation CreateStack は組織ポリシー p-3i1stvpa で明示的に拒否された。東京の失敗と同じ原因とは断定できない。管理アカウントで適用範囲の確認が必要。公開用の配信経路は未開通。

## 東京単独の実機検証（2026-12-11）

上記のCloudFront構成とは別に、[staging.revenewstream.com](https://staging.revenewstream.com/) を東京で運用する。Cloudflareのプロキシ付きCNAMEから `revest-staging-tyo` のCloudflare Tunnelへ接続し、EC2のループバックプロキシ → Next.js → 同一ホストのExpress・PostgreSQL 16へ転送する。旧ALBで使っていた送信元IPv4 3件の制限を、Cloudflareのホスト名限定ルールとEC2側で維持する。EC2セキュリティグループの着信はゼロ。旧ALB・HTTPSリスナーは削除済み。[Tunnelの手順と検証](../../staging-smoke/tunnel/README.md)

アプリの初回配備はコミット 6d45bda。検証専用のテナントと50室の施設を作成し、デモモード無効をビルド後に確認。専用キーは作成後7日で失効。合成データだけを使う。EC2は t3.micro（CPUクレジット Standard、1 GiB RAM）、暗号化された24 GiBのルートボリューム上にDBを保存する。インスタンスを終了するとボリュームは削除される。常時課金がある。RDS・DB多重化は未構成。ステージングのS3バックアップは設定済み。本番利用不可。

このPCから公開DNSとHTTPSを使い、前日履歴をAPIで登録後、pc-agentで当日予約とTLのCSVを送信。別施設IDは403。画面の予約比較で2室泊→4室泊、4人泊→8人泊、2万円→4万円を確認。12月21日の日別料金カレンダーは8.0%、4万円、TL-A17。これはAWS内で完結するCodeBuild試験とは別の結果。

### 受信後の自動再計算とチャット

東京のEC2上で [systemd ユニット](../../staging-smoke/systemd) を有効にした。約30秒ごとに確定した予約の取得を確認し、対象施設で未処理の取得を再計算する。Claudeキーが未設定の環境に、単日の予約・ランクを施設内のDBから回答する処理を配備した。

- 2026-12-21の合成予約を4室から48室へ更新。受信後の計算待ちはチャットに表示し、完了後は料金カレンダーとチャットに予約48室、残り2室、売上480,000円、TL現在ランクAS、推奨R01を反映。予測稼働率96.4%。計算根拠では稼働率からR02を算出し、前回との差が1段階のため既存設定によりR01を維持した。
- 2026-12-22は別の合成画面データを、TL照合コマンドでCSV化して送信。この端末から公開DNSのHTTPSで取り込み、料金カレンダーAPIとチャットにATが表示された。施設ID不一致の観測ではCSV生成が止まり、連携キーと異なるレブスト施設IDの送信はAPIで403となった。
- 取得・送信の接続は検証用施設で確認した。現地Windowsのブラウザ、朝のスケジュール、TLへの反映、二段階認証メールは現地での疎通を要する。
- 合成の認証待ちを送信し、連携履歴で `TL_LINCOLN AUTH_REQUIRED` を確認した。停止中のCSV生成は拒否され、再開操作後に新たに取得したデータを取り込めた。ステージングの通知宛先は未設定。

### CloudWatch監視とコスト

CloudWatchは、APIとDBの準備状態、再計算タイマーと適用済み未処理予約、Cloudflare Tunnelの接続状態を1分ごとに監視する。旧ALB専用のアラームは、`revest-stg-observability` と `revest-stg-health-repair` の各スタックから除去した。既存のホストアラーム、SNS通知、通知確認用の資産は保持した。

再配備では [監視定義](../../staging-smoke/monitoring) の `stack.yaml` にEC2 IDを渡す。既存専用ロールには `instance-policy.json` を使い、CloudFormationの専用ロールは `cloudformation-role-*.json` で限定する。ホスト監視は1と0だけを発行し、施設・予約情報をメトリクスに含めない。

EC2上の `/opt/revest-monitor/health.py` と `/etc/revest-monitor` を使用する。Tunnelに切り替えた環境は `MONITOR_CLOUDFLARE_TUNNEL=1` で、ループバックのTunnel準備状態を確認する。

2026-12-11の東京の公開従量単価で、月730時間稼働時はEC2 $9.93、公開IPv4 1件 $3.65、gp3 24 GiB $2.30。ホストのカスタムメトリクス1件 $0.30と基本アラーム1件 $0.10を含め、基本固定相当額は約$16.28/月。保持した通知用のKMSキーと追加アラーム2件を含むと約$17.48/月。SNS・SQS・メトリクスの従量課金、転送、税、他のリソースの利用料は別。旧ALBの削除後、旧ALB用ネットワークインターフェースが0件になったことをAWS APIで確認した。

AWS Budgetsの `hotel-revenue-stg-monthly` は月$150で、このAWSアカウント全体が対象。実績80%・100%、予測100%でメール通知し、強制停止は行わない。

#### ステージング最小構成の動作確認

2026-12-11に2 GiBのt3.smallで疎通・取り込みを試した後、1 GiBのt3.microへ縮小した。CPUクレジットはStandard。ストレージ割り当ては24 GiBのままで、暗号化されたルートEBS内に1 GiBのスワップ `/revest-stg.swap` を確保した。スワップはrootのみ読み書きでき、`/etc/fstab` に登録されている。`/etc/sysctl.d/90-revest-stage-swap.conf` で `vm.swappiness = 10` を設定した。

再起動直後にALBの応答タイムアウトとホスト監視の単発エラーを確認した。復帰後のHTTPS確認5回はすべて200、ALBとCloudWatchアラーム2件は正常だった。1 GiB構成で予約751行とTL料金1行のHTTPS送信、施設違いの403、予約の解析とチャットからの照会を確認した。実データの長期・同時負荷は未検証。メモリ不足や継続的な応答遅延が出た場合はt3.smallへ戻せる。

Cloudflare Tunnel切り替えと旧ALBの撤去後にも、合成予約751行とTL料金1行を従来のURLへ送信し、取り込みを確認した。

### 連携の受信監視と復元

- 東京のS3バックアップは毎時05分。本番相当の階層とは分け、ステージング用の非公開バケットにKMS暗号化・バージョン管理付きで保存する。DBの保持設定は14日。別AZの隔離EC2で、S3からDB・アプリを復元した検証記録が main の `docs/ui-review/2026-12-11-scheduled-backup-qa.md` にある。本番のRDS PITRや東京リージョン全体の障害復旧は対象外。
- `revest-integration-watch.timer` を東京のEC2で毎時25分（JST）に設定した。現段階はTLの料金データだけを監視する。設定でサイトコントローラー「TLリンカーン」を「運用中」にした施設について、表示対象料金グループの最新取得日時を確認する。
- 最後の取得から30時間を超えた場合は施設の画面に警告をひとつ表示し、新しい取得が届いたら次回チェックで解消する。「運用中」の初回取得は設定更新から30時間を待つ。別施設・別グループの取得、PMSの受信、古い取得の再送はTLの鮮度を更新しない。料金グループ未設定も警告する。
- ステージングの合成施設で、警告の作成・再チェック時の重複抑制・取得後の解消を確認し、試験施設を除去した。運用開始前の施設には警告を出さない。監視ジョブはAPIを再起動せずに配備し、外部のアプリ連携通知先は変更していない。
