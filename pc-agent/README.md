# DGAP（Data Gatherer APp）

レブストのPMS・CMデータ自動取得アプリです。既存の実行ファイル名、タスク名、資格情報名は互換性のため維持します。設定と未ログオン監視は [DGAP運用手順](DGAP.md) を参照してください。

はいむるぶしの専用 PC（Windows・24時間）で動かす。Codex ＋ PC USE が TAP から出した CSV を、
列の対応表（`config.json`）どおりに当社の形式へ直し、連携キーの受け口（`/api/v1/integrations/*`）へ送る。

- 数字は CSV から変換するだけ。AI に数字を作らせない（導入計画 §2.1）
- 対応表に書いた列しか読まない。氏名・住所・電話番号・メール・OTA の予約番号・備考の列を対応表に書くと、設定の誤りとして止まる（連携規約 第3条）
- 送った CSV は消す。送れなかった分は**暗号化して最大14日ためて**、次の実行で古い順に送り直す（台風で回線が止まる — #144、連携規約 第9条）
- PMS の業務日付が切り替わっていなければ（夜間バッチが終わっていなければ）送らずに中断し、レブストに「中断」と報告する（要件書 III 3.2・3.4）
- 実行のたびに結果をレブストに報告する。設定タブ「受信の記録」に出て、失敗・中断・届かないときは運用担当に通知が届く
- ログは `state\logs` に1日1ファイル、400日保持（要件書 III 3.5）。予約の中身・個人情報は書かない
- 依存パッケージ無し。Node.js 20 以上だけで動く（Codex を入れた PC には Node.js がある）

関係する資料: `docs/はいむるぶし導入計画.md`（§2・§3・§6）、`docs/はいむるぶし_TAPのCSV項目.md`（送る項目の一覧）、`docs/運用手順書.md` §9。

## 現地での手順（12/9〜14）

### 1. 置く

1. このフォルダ（`pc-agent`）を PC の `C:\revst\agent` にコピーする
2. `C:\revst\work`（Codex が CSV を置く）と `C:\revst\state`（ログ・未送信のデータ）を作る。
   **`C:\revst` は、PC の担当者と、タスクを動かすユーザーだけが読めるようにする**
3. `node -v` が 20 以上か確かめる

### 2. 連携キー

1. レブストの設定タブ「連携キー」で、はいむるぶしのホテルの鍵を発行する（管理者か運営）。鍵は1回しか表示されない
2. PC で `powershell -ExecutionPolicy Bypass -File windows\set-credential.ps1` を実行し、鍵を入力する（メール・チャットに貼らない）
3. `config.example.json` を `config.json` にコピーし、`apiBaseUrl` を検証環境の URL にする
4. `node revst-agent.mjs status` → 「接続できました: （ホテル名）」が出れば OK。
   401 は鍵の誤り、403 は IP 制限（設定タブ「IP アドレス制限」に PC の回線の IP を入れる）

### 3. CSV の列を対応表に書く

1. Codex（か人）が TAP から CSV を1回出し、`C:\revst\work` に置く。ファイル名は `config.json` の `file`（`reservations*.csv` など）に合わせる
2. `node revst-agent.mjs inspect C:\revst\work\reservations_xxxx.csv` で見出しの一覧を見る。
   `[個人情報?]` が付いた列は対応表に書かない。見出しが2行目以降なら `--headerRow 2`
3. `config.json` の `columns` の【】を、TAP の見出しの名前に書き換える（`docs/はいむるぶし_TAPのCSV項目.md` の「TAP の項目」欄も埋める）
4. `node revst-agent.mjs convert` で変換の結果を見る。× が出たら行番号と項目を見て直す。
   数字（室数・売上・人数）を TAP の画面と1日分突き合わせる
5. `node revst-agent.mjs run --server-dry-run --keep-source` で、レブストに**保存せずに**検証だけさせる
6. 問題なければ `node revst-agent.mjs run` で本当に送る。レブストの画面（ダッシュボード・予約動向・在庫表）で数字を確かめる

#### 列の書き方

```jsonc
"columns": {
  "bookedDate": "受付日",                                     // 見出しの名前（見出しが無い CSV は "#3" で3列目）
  "reservationCode": { "concat": ["予約番号", "枝番"], "separator": "-" },  // つなぐ
  "guests": { "sum": ["大人", "子供A"] },                     // 足す
  "usage": { "column": "利用区分", "map": { "COMP": "COMP", "HU": "HOUSE_USE" }, "default": "SALE" },  // 読み替える
  "rooms": { "value": 1 }                                    // 固定の値
}
```

- 日付は `2026/12/9`・`2026-12-09`・`20261209`・`2026年12月9日`（時刻が付いていても可）を読む。和暦は読めない
- 数は `30,000`・`¥30000`・`30000円` を読む
- `map` に無い値は `default`、`default` も無ければエラー（知らないコードを黙って送らない）
- 送らない行は `"skip": [{ "column": "予約状態", "equals": ["仮", "ウェイティング"] }]`
- 文字コードは `encoding`（`auto` は UTF-8 か Shift_JIS かを自動で判定）

### 4. 業務日付

`config.json` の `businessDate`:

- `{ "type": "file", "path": "business-date.txt" }` — Codex が TAP の画面の業務日付を `C:\revst\work\business-date.txt` に書く。今日（日本時間）になっていなければ中断
- `{ "type": "daily-data" }` — 前日の実績の CSV に前日の行があるか（業務日付を画面から読めないとき）
- `{ "type": "none" }` — 確かめない（人が朝に CSV を出す運用のとき）

### 5. 毎日動かす

- Codex の取得の最後に `node C:\revst\agent\revst-agent.mjs run --config C:\revst\agent\config.json` を呼ぶか、
  `powershell -ExecutionPolicy Bypass -File windows\install-task.ps1 -Time 05:30` でタスクスケジューラに登録する
  （PMS の夜間バッチの終了 H3 と、Codex の CSV 出力の後の時刻）
- 緊急停止: `windows\stop.ps1`（タスクを無効にする）。再開は `Enable-ScheduledTask -TaskName RevstAgent`

## コマンド

| コマンド | すること |
|---|---|
| `status` | 鍵と回線を確かめる。ためている未送信のデータの件数 |
| `inspect <CSV>` | 見出し・行数・文字コード（値は出さない） |
| `convert [--dataset 種類] [--rows N]` | 変換して結果を出す（送らない） |
| `run [--server-dry-run] [--keep-source] [--skip-business-date]` | 変換して送る |
| `flush` | ためていたデータだけを送り直す |

終了コード: 0 成功 / 1 失敗 / 2 設定の誤り / 3 中断（業務日付） / 4 実行中（二重起動） / 5 受領確認待ち（復旧後に flush で再送し、status で未送信件数を確認）

## 送るデータの種類（`kind`）

| kind | 内容 | 1回に送る量 |
|---|---|---|
| `reservations` | 予約明細（取消済みも） | 宿泊日 62日以内・10,000行ごとに自動で分ける |
| `daily-data` | 前日の実績 | 1,000行ごと |
| `otb` | その時点の予約数（予約明細が出せないとき） | 1,000行ごと。空は「データ無し」 |
| `room-closures` | 故障部屋 | 範囲（`window`）を丸ごと入れ替え。2,000件まで |
| `groups` | 団体のブロック | 2,000行ごと |
| `booking-curve` | 過去の予約積上（立ち上げの初期投入） | 5,000行ごと |
| `competitor-prices` | 競合価格（OTA の画面から読んだもの） | 5,000行ごと |

## うまくいかないとき

| 表示 | 原因と対応 |
|---|---|
| 連携キーが無効です（401） | 鍵の入力の誤り・失効・期限切れ。設定タブで発行し直して `set-credential.ps1` |
| 403 | IP 制限の外。設定タブ「IP アドレス制限」に PC の回線を入れる |
| 列の対応表が CSV と合いません | TAP の帳票の列が変わった（連携規約 第8条）。`inspect` で見出しを見て `config.json` を直す |
| 読めない値が n 件 | `convert` で行番号と項目を見る。日付の書き方・対応表（map）に無いコードが多い |
| 業務日付が … のままです | PMS の夜間バッチが終わっていない。終わってから `run` し直す（中断は通知される） |
| レブストに接続できません | 回線の断。暗号化してためて、次の実行で送る（14日まで）。戻ったら `flush` でもよい |

## 施設照合・日次履歴（2026-12-11）

`expectedHotelId` は必須。施設名やURLのパスを保存先として使わない。`status` で返る施設IDと端末設定を照合し、送信本文にも同じIDを入れる。
一致しない場合は停止。連携キーの取り違えでも他施設へ送らない。API送信先は共通の `/api/v1/integrations/…`。

TAPの完全な予約一覧を毎日取得するときは `reservationSnapshots: true` を設定する。
`reservation-snapshots` に全分割を送り、`reservation-snapshots/commit` で件数と全分割を照合して確定する。
確定前に最新値を変えず、取得日・実行IDごとの明細を保持する。同じ実行IDの再送は重複させず、古い取得は履歴としてのみ保存する。
ゼロ件の予約一覧も送る。PMS内部予約番号は必須・重複不可。取得範囲は400日以内、24分割・1分割1万行まで。
当月比較のため、取得元の出力も少なくとも当月1日からの予約を含める。PC側で期間を広げても、元のCSVに無い予約は補えない。
分割範囲ごとのCSVではなく、対象期間の完全な一覧を渡す。部分検索の結果を complete として送らない。
過去データの初期投入は日次履歴の開始前に行う。開始後は旧予約取り込みAPIからの上書きを拒否する。
受信後の数値再計算はサーバーの `job integration-recompute`。1〜5分間隔でスケジューラへ登録し、失敗通知を設定する。

## TAPの経路別宿泊稼動状況表

`node revst-agent.mjs tap-structure "ファイルパス"` は設定・鍵なしで端末内だけで動く。文字コード、列数、日付の向き、総計・小計の候補、既知の見出しを出す。セルの値と自由記述は出さない。向きや集計行は候補なので画面と照合する。実績と予約の境界、対象単位、親子の経路の重複を確かめてから対応を決める。

## TLリンカーンを先行する

`config.tl.example.json` をコピーする。料金変更画面の **料金グループ・部屋タイプ・対象期間** を録画で確認してから設定する。
この例の列名や空の部屋タイプは仮置き。空の部屋タイプは「施設共通のランク表」であり、任意のタイプの代用ではない。
同じ料金グループをレブストの設定「TLリンカーンの表示対象料金グループ」に登録する。
料金ランクは画面のコードをそのまま送る。AI推奨の段階番号へ推測変換しない。送信先は `POST /api/v1/integrations/imports/site-controller-rates`。
APIは期間内の全日を重複なく要求し、ランク未設定の日は `rankCode: null` とする。画面に無い料金は送らない。
取得履歴を残し、現在ランクは取得日時が新しい観測値を表示する。30時間を超えたものは古い取得として表示する。
施設・料金グループ・部屋タイプ間で表示値を流用しない。TAPの予約・実績やレブストの推奨・承認済みランクは上書きしない。

### TLの受信試行と保存

- Windows の実行ユーザーで `windows/initialize-tl.ps1` を起動すると、ステージング用の汎用資格情報 `revst-haimurubushi-tl` を初回だけ作成し、読み戻した鍵の SHA-256 と状態を表示する。既存の鍵はそのまま照合する。
- `run --config config.tl.json --server-dry-run --keep-source` は照合済みCSVの内容をサーバーへ送る。試行には承認されたデータを使う。受信の記録に試行として残り、料金の履歴・現在値・再送キューは変化しない。TLの試行は `dryRun: true, complete: false` とし、旧サーバーでも保存を防ぐ。
- 記録を確定するときは同じCSVを使う。取得時刻と照合IDが一致した再送は同じ受信IDで返る。受信IDと受信時刻を端末のログで確認する。
- サーバーの `TL_OBSERVATION_BINDINGS` は、TL専用施設ごとの tenantId、hotelId、apiBaseUrl、facilityId、facilityName、netGroup、plans、rateGroupCode、roomTypeCode を持つJSON配列。設定した施設ではステータス、TLランク、実行報告だけを許可する。送信側と同じ照合IDを再計算し、料金表や対象プランの設定違いを検出する。画面自体の真正性は現地で元画面と照らし合わせる。
- TAPの予約連携を追加する時は専用施設の制限と鍵の用途を見直す。

### 二段階認証

PC USEがTLの認証画面を検知したら `node revst-agent.mjs auth-required --config config.tl.json` を呼ぶ。
以後 `run`/`flush` はCSVを送らず、`ABORTED / TL_LINCOLN AUTH_REQUIRED` を報告する。ネット断時の報告は暗号化キューへ置く。
サーバーの受信記録・通知設定へ届く。通知先メール・Webhookの実設定と、このCodexチャットへの通知経路は未接続。

認証完了を画面で確認したら `auth-resumed` を呼ぶ。このコマンドは残ったTLの一時CSVを消して停止を解除する。
**料金変更画面を改めて取得してから `run` する。** OTP・パスワードをCSVやレブスト、ログに書かない。
メール認証の場合は後で「当該ログイン要求後に届いた、正規送信元・宛先・件名・対象施設に合う未使用コードだけを読む」接続を行う。
メールの種類・受信用アドレスは未確認。古いメールのコードや別施設のコードを試さず、取得・ログインに失敗したら停止を維持して通知する。
将来のランク書き込みは、承認済み変更・取得元施設・対象料金グループ・部屋タイプ・日付・変更前ランクの一致を検証し、変更後に再取得して照合する別工程。
この変更にはTLへの料金書き込みは含めない。

### TLリンカーンの画面取得と料金変更

現地WindowsではCodexの `tl-lincoln` スキルと [PC USEの現地手順](TL-PC-USE.md) を使う。画面の施設・日付・プランを照合してから取得データを送る。送信前の変更照合と送信後の再読込も同じ手順に含む。
