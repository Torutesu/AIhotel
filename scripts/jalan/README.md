# じゃらんの素泊まり料金

ホテル別に1つのタイマーを使用する。対象は大人2名、1室、1泊。検索結果にある食事なしの税込合計の最安値。部屋タイプ別の比較には使えない。食事付きや日付の異なるプランは採用せず、空欄を満室に置き換えない。

## 導入

1. backend をビルドし、リポジトリ直下で `node --test scripts/jalan-room-only.test.mjs` を実行する。
2. 設定で施設名と宿番号を照合し、各競合に `https://www.jalan.net/yad宿番号/` を登録する。再開対象だけを有効にする。
3. scripts/jalan-room-only.mjs を /usr/local/lib/revest/ に、テンプレート2点を /etc/systemd/system/ に配置する。/etc/revest/識別名-jalan.json は root 所有、実行グループだけ読み取り可能とする。DB 接続は既存のサービス環境を使用する。
4. 同じ施設を対象にする別タイマーや通常のじゃらんジョブと重複させない。systemctl daemon-reload 後、revest-jalan@識別名.service を単発実行し、設定の取得履歴と分析の競合比較で「2名利用」を確認してから対応する .timer を有効化する。毎日日本時間3・9・15・21時に実行。既存の施設別単独ユニットがある場合はそちらを維持する。
5. 停止は競合ごとの収集停止、全体は対応する .timer の停止。実行中の処理は別途確認する。失敗時は CompetitorFetchRun の status と errorMessage を併せて確認する。部分成功は succeeded でもエラーが残る。アクセス制限の検知時は再試行せず停止期間を守る。

設定例（架空）。days は日本時間の当日から数える宿泊日。title は掲載ページのタイトルで宿を一意に識別できる文字列。URLや宿を変更するときは必ず両方を再照合する。

```json
{"tenantId":"example","hotelId":"example-hotel","days":[3,8,21,42],"targets":{"example-competitor":{"number":123456,"title":"見本ホテル"}}}
```
