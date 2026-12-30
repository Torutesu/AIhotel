# はいむるぶしの本番環境

2026-12-11に東京で構築。施設管理者の初回確認用。現地の取得端末・データ取込は未開通。

- 専用ホストは haimurubushi.revenewstream.com。検証環境へのフォールバックは設けない。Cloudflare Tunnel → ループバックのnginx → Next.js → Express → PostgreSQL 16。nginxとテナントの両方に管理回線3件を設定。現地回線は対象外。
- host.yaml は EC2 とネットワーク、インスタンス状態アラームの定義。東京の専用インスタンスプロファイルが前提。S3、アプリ監視、Tunnel、OS内の構成は別管理。EC2は単一AZ構成、同居DB。削除保護あり。ホスト廃棄時に暗号化ルートボリュームを保持する。
- 本番の初回作成は空の revest_hm_prod に migrate deploy してから bootstrap.cjs を一度だけ実行する。入力は標準入力の email、passwordHash（bcrypt cost 12）、ips（承認済みの管理IPv4を3件）。平文パスワードは保存先から外に出さない。ステージングのDB、JWT鍵、取得キー、デモseedは流用しない。既存の施設・利用者を検出したら中止する。
- サービスは revest-backend、revest-frontend、nginx、hm-tunnel、postgresql。revest-backup.timer は毎時13分に pg_dump をS3の db/ へ保存。現行版は30日、旧版は非現行化から2日。hm-health.timer は5分ごとにDB/API、UI、Tunnel、nginx、バックアップ鮮度とディスクを検査。CloudWatch Revest/Haimurubushi の Ready が1で正常。外部通知先は別途設定する。
- 復旧時は復元対象を1つに限定して一時的な読取権限を与え、SHA-256を照合し、隔離DBで pg_restore --no-owner --no-privileges --exit-on-error を実行。テナント・施設・利用者・受信日時を照合し、復元試験用DBと一時権限を除去する。稼働DBへの上書きは禁止。
- 156室は仮値。ホテルのマスタ確認まで全館指標の判断に使わない。連携はPLANNED。TLはV68075の対象グループ1プランのみ。TAPの経路別室数表は予約明細へ変換しない。試験後に取得元、権限、送信データ、監視通知、販売ランクの照合を確認し、運用移行を判断する。

再配備のときは backup.sh の REVEST_BACKUP_BUCKET を専用バケット名に設定。稼働版はこの変数を展開したファイル。root の systemd から実行する。アプリのOSユーザーにバックアップ読取・削除権限を与えない。health.sh は同じホストの監視用。監視の値には施設の予約数や顧客情報を含めない。

## 帳票の配備確認

切替前に backend/assets/fonts/NotoSansJP-Regular.ttf を含む backend/assets を配備し、API実行ユーザーで `sh infra/haimurubushi/check-report-font.sh /配備候補/backend` を実行する。失敗時は切替を止める。切替後は施設画面のレポートから月次PDFを出力し、完了通知とファイルの日本語を確認する。
