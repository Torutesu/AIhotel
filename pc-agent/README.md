# 取得 PC の送信プログラム（revst-agent）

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

終了コード: 0 成功 / 1 失敗 / 2 設定の誤り / 3 中断（業務日付） / 4 実行中（二重起動）

## 送るデータの種類（`kind`）

| kind | 内容 | 1回に送る量 |
|---|---|---|
| `reservations` | 予約明細（取消済みも） | 宿泊日 62日以内・10,000行・本文9MiBごとに自動で分け、サーバーで1回の取り込みとして確定する。取得範囲が0件でも「予約無し」として送る |
| `daily-data` | 前日の実績 | 1,000行ごと |
| `daily-room-data` | 部屋タイプ別の日次実績（新規行は販売室数または室料売上が必須。料金ランク・人数別料金も送れる） | 1,000行ごと |
| `ota-channel-data` | チャネル別の日次実績 | 5,000行ごと |
| `otb` | その時点の予約数（予約明細が出せないとき） | 1,000行ごと。空は「データ無し」 |
| `room-closures` | 故障部屋 | 範囲（`window`）を丸ごと入れ替え。2,000件まで |
| `groups` | 団体のブロック | 2,000行ごと |
| `booking-curve` | 過去の予約積上（立ち上げの初期投入） | 5,000行ごと |
| `competitor-prices` | 競合価格（OTA の画面から読んだもの） | 5,000行ごと |
| `review-scores` | 口コミ評価点（月ごとの観測値） | 1,000行ごと |

## うまくいかないとき

| 表示 | 原因と対応 |
|---|---|
| 連携キーが無効です（401） | 鍵の入力の誤り・失効・期限切れ。設定タブで発行し直して `set-credential.ps1` |
| 403 | IP 制限の外。設定タブ「IP アドレス制限」に PC の回線を入れる |
| 列の対応表が CSV と合いません | TAP の帳票の列が変わった（連携規約 第8条）。`inspect` で見出しを見て `config.json` を直す |
| 読めない値が n 件 | `convert` で行番号と項目を見る。日付の書き方・対応表（map）に無いコードが多い |
| 業務日付が … のままです | PMS の夜間バッチが終わっていない。終わってから `run` し直す（中断は通知される） |
| レブストに接続できません | 回線の断。暗号化してためて、次の実行で送る（14日まで）。戻ったら `flush` でもよい |
