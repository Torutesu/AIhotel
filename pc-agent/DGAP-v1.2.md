# DGAP v1.2 日別差分連携

## 初回準備

- 本番と検証の設定ファイル、Windows 汎用資格情報の登録名を分ける。本番用の登録名の例は `revst-haimurubushi-prod`。端末設定の credential.type は windows、credential.target は登録名と完全一致させる。
- 施設管理者が対象施設の「連携キー」で発行する。本人が DGAP 実行ユーザーで Windows の「資格情報マネージャー」→「Windows 資格情報」→「汎用資格情報の追加」を開き、アドレスに登録名、ユーザー名に revst、パスワード欄にキーを直接入力。既存登録があれば上書きせず確認。メール、チャット、JSON、ログにキーを残さない。
- 現行エージェントは読み取り時に Windows PowerShell を内部で起動する。端末ポリシーが禁止する場合は管理者に相談。Codex による手動操作は不要。
- 本番ホストの GET /api/v1/integrations/status で expectedHotelId と返却施設を照合する。検証用の設定で代用しない。TLの施設コードは hotelId に使わない。
- 施設の有効な客室コードと、今日受付リストの ReservationRoute の実値に対する個人・団体の対応を確認する。運用者が対象 tenantId と hotelId の DGAP_SETTINGS にのみ nightlyRoutes を設定する。未登録値は区分不明で個人推奨から除外。過去予約がある場合は切替前に初期残高と予約日を照合し、旧形式の自動送信を止める。全件と差分の併用不可。

## 送信担当向け

既存の全件CSVモードとは別の形式。毎営業日、予約番号と宿泊日ごとに確定した最終残高を送る。取得時刻はタイムゾーン付き。下記の施設、経路、部屋、予約番号は架空。

POST /api/v1/integrations/imports/reservation-snapshots

```json
{
  "hotelId":"example","format":"DGAP_V12","runId":"example-01",
  "capturedAt":"2026-12-02T02:00:00+09:00","stayFrom":"2026-12-20","stayTo":"2026-12-20",
  "expectedChunks":1,"chunkIndex":0,
  "rows":[{"operation":"NEW","reservationCode":"R001","recordedOn":"2026-12-01",
    "stayDate":"2026-12-20","roomTypeCode":"TWIN","rooms":1,"guests":2,
    "roomRevenueNet":20000,"mealRevenueNet":4000,"reservationRoute":"DIRECT"}]
}
```

POST /api/v1/integrations/imports/reservation-snapshots/commit

```json
{"hotelId":"example","format":"DGAP_V12","runId":"example-01","expectedRows":1,"complete":true}
```

- 同一取得の全分割で共通の runId と取得時刻、期間、分割総数を使う。0始まりで最大24分割、各1万行まで。再試行は同じ内容と同じ runId。全件確定後の APPLIED と再計算完了は別に確認する。
- NEW は新規、CHANGE は変更後の全額を正で送る。税抜円の整数。室料と食事は分離。部屋振替のマイナス側はサーバーで生成する。CANCEL は直前残高の室数、人数、室料、食事をすべて符号反転。前日以前の予約で同日に変更と取消があれば CHANGE と CANCEL の組で送る。同日新規取消とメモだけの変更は送信しない。行の欠落は取消扱いにしない。
- 氏名、備考、メール、電話番号は送らない。任意の channelCode、accountCode は英数字・下線・ハイフンの管理コードのみ。groupType は団体のみ。1予約の同じ宿泊日に複数の部屋タイプがある場合、泊数の短縮、日付移動、端数、取消料の扱いは運用合意まで送信を保留する。
- 認証済みの GET /api/v1/dashboard/dgap/rm?hotelId=example&recordedOn=2026-12-01 で宿泊日・部屋・区分別の movements（符号付き）と cancellations（分析用の正数）を別々に確認。金額は10進文字列。取消実績を再度差し引かない。
