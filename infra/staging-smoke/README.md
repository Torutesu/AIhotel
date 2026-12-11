# AWS東京で合成CSVを取り込む

CodeBuild の revest-stg-ingest はビルドごとに PostgreSQL 16 と API を起動する。インターネットから API への着信は受け付けない。DBは実行後に消える。現地PCから常設APIへのHTTPS送信、画面の表示、本番データはこの試験の対象外。

1. リポジトリ直下で mkdir -p .local を実行し、python3 infra/staging-smoke/sample.py で合成データを作成する。
2. git archive --format=zip -o .local/source.zip HEAD .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml backend shared pc-agent infra/staging-smoke を実行する。
3. 東京の非公開バケット revest-stg-ingest-255378883650 に source.zip と sample.zip を同名でアップロードし、上記プロジェクトを実行する。プライマリは source.zip、セカンダリの識別子 CSV は sample.zip。オブジェクトは3日で期限切れ。実データを入れない。
4. CloudWatch Logs で 8 passed と STAGING_CSV_VERIFIED の両方を確認する。出力順は予約室数、宿泊人数、売上、TL現在ランク。ログの保持は7日。

2026-12-11 のビルド 5d5d9597-0900-4a4c-9712-4dd63b995ae8 が成功。12月21日の検証結果は4室、8人、40,000円、TL-A17。APIは実際の送信プログラムからHTTPで呼び出し、表示用の値は料金カレンダーのサービスで照合した。

certificate.json は東京の CloudFormation 用。certificate-policy.json と build-policy.json はそれぞれ専用実行ロールのインラインポリシーの記録。作成済みのプロジェクトと証明書を重複作成しない。
