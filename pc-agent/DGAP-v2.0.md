# DGAP v2.0 日次連携の受信仕様案

既存の予約履歴分割POSTと確定POSTを使用する。接続と認証は [v1.2](./DGAP-v1.2.md) と同じ。現地端末に新たなコマンド実行は要求しない。施設の送信アプリと匿名化した見本を照合するまで切り替えない。

## 施設ごとの有効化

DGAP_SETTINGS の対象テナント・施設に限り reservationFormat を DGAP_V20 とし、既存の TAP_V14 階層コードマスタ、channelSegments、nightlyRoutes と照合済みの routeMap を設定する。例は架空値。

```json
{
  "reservationFormat":"DGAP_V20","channelMode":"TAP_V14",
  "channelCodes":["001","001/02","001/02/03"],
  "channelSegments":{"001":"INDIVIDUAL"},"nightlyRoutes":{"FIT":"INDIVIDUAL"},
  "routeMap":[{"path":["個人","OTA","国内"],"channelCode":"001/02/03","segmentKey":"FIT"}]
}
```

区分は端末の推測を採用しない。原文を半角ハイフンで分けて各要素をtrimし、1〜3階層すべてが一致した表だけを使用する。未登録・曖昧な場合はバッチを保留する。表を変更したら古い分割を混ぜずに別runIdで再提出する。V12からの移行前に最新残高を照合する。V20受信後の旧形式再開は自動化しない。

## 電文

分割と確定に共通で format に DGAP_V20 を渡す。expectedRows は料金行数ではなく送信した宿泊日行数。各行は次の形。

```json
{"operation":"NEW","reservationCode":"SAMPLE-1","recordedOn":"2027-01-02",
 "checkInDate":"2027-01-10","stayDate":"2027-01-11","stayNightNo":2,
 "reservationRoute":"個人 - OTA - 国内","rooms":1,"roomTypeCode":"TWN",
 "charges":[{"chargeSeq":1,"unitPrice":11000,"guests":2,"roomGross":11000,"roomTax":1000,"mealGross":0,"mealTax":0}]}
```

- チェックイン日を1泊目として1泊1行。明細は1始まりの連番。室料と食事の税込額および各内税を整数円で指定。合算税しかない場合は按分せず保留。人数は大人～子供D合計を指定し、単価0の行は人数に含めない。
- CHANGE は変更後の全明細。減泊等でなくなった日は旧残高の CANCEL を明示する。省略した宿泊日は削除されない。日中の変更は最終状態にまとめ、同日新規・取消は送信対象外。CANCEL は旧残高の絶対値を送り、受信側で一度だけ負数にする。取消料は含めない。復活は REINSTATE。
- 複数室は仕様確定まで拒否。予約番号に氏名を含めない。ルート名自体に半角ハイフンがある場合、複数室、取消料、抽出時間帯、夜間締め後時刻は送信元と別途照合。
- APIの適用後に受信記録、再計算、施設画面の日別室数と室料を確認。誤りがある場合は送信を止めて調査する。全件形式への置換やDB初期化は行わない。

## 経路検算

リポジトリ直下で `node scripts/check-channel.mjs HOTEL REV < report.json` を使う。DBへ書き込まない。0は一致、1は差額または負値あり、2は入力不備。親が内数込みなら inclusive、純額なら exclusive。子がない親も master に登録する。単位は室と円。入力例は以下のとおり。

```json
{"hotelId":"HOTEL","version":"REV","master":[{"parent":"001/01","children":["01","02"]}],
 "days":[{"hotelId":"HOTEL","version":"REV","date":"2027-01-01","total":{"rooms":100,"revenue":1200000},
 "groups":[{"parent":"001/01","mode":"inclusive","rooms":100,"revenue":1200000,
 "children":[{"code":"01","rooms":50,"revenue":500000},{"code":"02","rooms":40,"revenue":600000}]}]}]}
```
