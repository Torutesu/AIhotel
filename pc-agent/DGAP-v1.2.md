# DGAP v1.2 日別差分連携

## 初回準備

- 現地端末でのコマンド、スクリプト実行や手動の資格情報登録は前提にしない。既存の pc-agent の Windows 認証処理は PowerShell に依存するため、本手順の対象外。
- 施設管理者とDGAP提供元が、許可済みアプリのHTTPS送信可否、送信元、鍵の保管・更新方法を確認する。送信が許可されない場合は施設の承認済みファイル受け渡し経路を別途決める。鍵発行と本番送信は保留する。
- アプリ側の準備後、対象施設の管理者が「連携キー」で発行し、組織が承認した秘密情報の受け渡し経路で登録する。検証環境と共用しない。メール、チャット、JSON、ログにキーを残さない。
- 全リクエストで HTTPS と Authorization ヘッダーの Bearer 認証を使用。リダイレクトを追跡しない。POST は application/json。応答は HTTP 2xx と success=true の両方を確認する。
- 送信前に GET /api/v1/integrations/status の data.hotelId を照合。不一致、401、403 では送信停止。TL施設コードは hotelId に使わない。400、409 では上書きや自動再送をせず内容を照合する。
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

## 連携形式の明示と取消の復活

- 新規導入では、対象施設の DGAP_SETTINGS に reservationFormat を指定する。FULL は全件専用で nightlyRoutes と併用できない。DGAP_V12 は日別専用で nightlyRoutes に1件以上必要。既存の確定履歴と異なる形式には切り替えない。既存の形式未指定の監視は従来どおり DGAP_V12 を待つ。
- 明示設定では channelCodes に許可したコードだけを送る。マスタが空なら経路は省略する。全件は channel、日別は channelCode が対象。氏名による代替は禁止。日別の reservationRoute は分類表の値か空文字にし、不明を個人に分類しない。設定変更時は未確定分も再検査する。予約番号はPMS内部番号に限定する。
- reservationWatchFrom と形式を指定するときは施設の emails が必須。実際の受信と再計算完了、メール到達は別々に確認する。
- 取消済みの同一予約番号・宿泊日を後の営業日に復活させる場合のみ operation を REINSTATE にする。復活後の残高を正数で送り、元の予約日と過去の取消実績は保持する。NEW や CHANGE では復活させない。再送時は同じ runId を使う。同日中の複数変更は現地で最終状態を確定する。

### 初期残高に含まれる過去の予約
受信側の対応版を確認してから使用する。初回残高は宿泊日ごとの NEW とし、元の予約日は bookedDate（YYYY-MM-DD）で指定する。例として12月1日予約・12月20日残高作成・12月28日宿泊なら、bookedDate は 12月1日、recordedOn は 12月20日、stayDate は 12月28日。記録日または宿泊日より後の予約日は不可。変更・取消・復活には bookedDate を付けない。保存済みの予約日を維持する。

互換性のため省略時は初回の recordedOn が予約日になる。過去の初期残高で元の予約日を特定できなければ送信を保留する。初期投入日の増減を純粋な新規獲得として評価しない。集計帳票から予約番号や予約日を推定しない。

## TAP シナリオ v1.4 の階層経路

通信形式は引き続き DGAP_V12。施設の DGAP_SETTINGS で reservationFormat を DGAP_V12、channelMode を TAP_V14 に指定し、channelCodes に全経路とその親を文字列で登録する。例は ["001","001/02","001/02/ABC"]。旧版の未確定分を処理し、受信側更新後に送信側と同時に切り替える。切替後の全行で channelCode が必須になる。

料金設定の経路を / で分け、各階層の先頭のハイフンより左側のコードだけを取り、前後の空白を除く。第1階層は半角英数字3文字、第2・第3階層は各2〜3文字。先頭ゼロと大文字小文字を保持し、名称を送らない。下位階層がないときは末尾の / を付けない。途中の空欄、未登録経路、異なる親との組合せはエラーとして扱い、該当行を落として完了扱いにしない。

個人団体区分は予約受付リストの該当予約の先頭行から取得し、登録済みの reservationRoute または不明を示す空文字を送る。任意設定 channelSegments は第1階層すべてをキーとし、値は INDIVIDUAL または GROUP。指定すると登録済み区分との矛盾を拒否する。不明は経路で補完しない。前年実績への割当は別途承認された対応表を使う。

施設ごとに channelUsage で第1階層のうち COMP、HOUSE_USE の経路を指定する。未指定の経路は SALE。予約明細の販売室数ではハウスユースを除き、COMP は施設の算入設定に従う。日別増減記録は原票の変動を保持する。
