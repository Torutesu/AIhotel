# 競合料金の追加取得

対象は大人2名、1室、1泊。JTBは最大3ページから食事なしの税込合計の最安値を使う。シギラ公式はベストレートの朝食付き通常価格だけを公式参考欄に表示する。部屋タイプは固定しない。未取得日は満室とみなさない。

1. node --test scripts/other-rates.test.mjs を実行。公式参考値を除外する representative と期間集計 API を先に配備する。古い集計処理に戻す場合も official-breakfast の除外を維持する。
2. scripts/other-rates.mjs を /usr/local/lib/revest/、ユニットを /etc/systemd/system/ に配置。/etc/revest/識別名-alternate.json は root 所有、revest グループ読み取りのみ。tenantId、hotelId、days（例 [3,8,21,42]）、targets を指定する。targets.jtb と targets.official はそれぞれ競合の id、空白なしの正規化済み施設名 title、宿コード code、管理画面に登録した url を持つ。JTBは https://www.jtb.co.jp/kokunai-hotel/htl/宿コード/plan/ 、公式は https://rsv.shigira.com/booking/result?code=宿コード を使用。ほかの競合に同じ取得元を設定する前に対象判定を拡張する。
3. systemctl daemon-reload 後、revest-alternate@識別名.service を単発実行。取得履歴と日別・期間集計、公式の参考欄を照合してから同名の timer を有効にする。施設別の既存単独ユニットとは併用しない。毎日日本時間3・9・15・21時。停止は timer を止め、実行中の処理が終わったことを確認する。
