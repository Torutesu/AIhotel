# Devin修正の統合記録　2026年12月20日

[統合PR #327](https://github.com/Torutesu/AIhotel/pull/327) の比較元は main の `d8a90d51`。照合時のDevin作成PR 155件のうち65件はマージ済み、45件はクローズ済み。残る45件を以下に示す。作成者がDevinのIssue 21件はすべてクローズ済み。

依存するPRが同じ変更を含むため、修正内容をまとめて移植した。個別PRを重ねてマージしないこと。先頭3コミット（ab197267、91909f77、613ce6ed）を「先行」、続く4コミット（21342d5c、a3bd653f、38e8edcc、b1757af9）を「追加」とした。#312 の更新分は再計算時の行ロックを関数に切り出し、別接続での予約登録を実DBで検証する。

|元PR|内容|取り込み|照合した先頭コミット|確認事項|
|---|---|---|---|---|
|[#279](https://github.com/Torutesu/AIhotel/pull/279)|raw SQLの日付範囲をDBタイムゾーンに依存させない|先行|`c3403f10fb45`||
|[#280](https://github.com/Torutesu/AIhotel/pull/280)|受信後再計算の失敗調査と滞留処理を修正|先行|`6a3336fd7d11`|失敗時は照会IDと分類だけをログに残す。別施設の滞留・再試行も検証|
|[#281](https://github.com/Torutesu/AIhotel/pull/281)|室料不明日の販売室数を着地予測で置き換えない|先行|`1dc300c410e4`|売上不明時は未確定表示。室数80を保持|
|[#282](https://github.com/Torutesu/AIhotel/pull/282)|未完の予約スナップショットを保持期間で消す|先行|`199eb93f294c`|監視で取得するのは削除候補件数のみ。削除の自動実行は保留|
|[#283](https://github.com/Torutesu/AIhotel/pull/283)|受信後再計算と追加保持削除の運用登録を明記する|先行|`e9b5b39f3112`||
|[#284](https://github.com/Torutesu/AIhotel/pull/284)|PMS販売停止取り込みの重複合計を制限する|先行|`bc85dc9faa2a`||
|[#285](https://github.com/Torutesu/AIhotel/pull/285)|団体の出発日を宿泊日に含めない|追加|`b5de80ab97a7`||
|[#286](https://github.com/Torutesu/AIhotel/pull/286)|分析インサイトでもAIコメントの保持削除を行う|追加|`0b047c8479c8`||
|[#287](https://github.com/Torutesu/AIhotel/pull/287)|競合価格変動アラートを保持削除する|追加|`74036ca131ae`||
|[#288](https://github.com/Torutesu/AIhotel/pull/288)|OTA番号と自由記述を遮断する|追加|`9c162c589257`||
|[#289](https://github.com/Torutesu/AIhotel/pull/289)|書きかけの未送信データを残さない|追加|`e53fe61017d7`|施設IDのない旧形式は推測による自動再送を拒否|
|[#290](https://github.com/Torutesu/AIhotel/pull/290)|認証復帰テストのeffect待ちを安定させる|先行|`1e85861e5ae0`|前回の #297 に同じ待機処理あり|
|[#291](https://github.com/Torutesu/AIhotel/pull/291)|ローカル保存の古い一時ファイルを消す|追加|`57f7cf81e96a`|生成元と一致する一時ファイル名のみ対象|
|[#292](https://github.com/Torutesu/AIhotel/pull/292)|取得日時をPCのタイムゾーンに依存させない|追加|`1e42c96130fd`||
|[#293](https://github.com/Torutesu/AIhotel/pull/293)|販売可能室数を超える実績を取り込まない|先行|`1eaee3e67c7c`||
|[#294](https://github.com/Torutesu/AIhotel/pull/294)|部屋タイプ別分析の稼働率を販売可能室数で出す|先行|`48af7678161c`||
|[#295](https://github.com/Torutesu/AIhotel/pull/295)|予約スナップショット確定をPMS受信に数える|先行|`161ca8c88617`||
|[#296](https://github.com/Torutesu/AIhotel/pull/296)|ブロック休止を失敗時刻から数える|先行|`1af0ac57204a`||
|[#297](https://github.com/Torutesu/AIhotel/pull/297)|連携監視の失敗通知とジョブ失敗を直す|先行|`403a4588f23e`||
|[#298](https://github.com/Torutesu/AIhotel/pull/298)|DGAPの変更0件でも予約推移を残す|先行|`16d660662342`||
|[#299](https://github.com/Torutesu/AIhotel/pull/299)|外部要因の検索上限を実行単位で数える|追加|`428e62d48644`||
|[#300](https://github.com/Torutesu/AIhotel/pull/300)|再確認パスワードの失敗をロックに数える|追加|`324d996c0f2f`||
|[#303](https://github.com/Torutesu/AIhotel/pull/303)|運営計測APIを中継秘密の対象外にする|追加|`9e86979d64d5`|署名検証付きの report と tenants の POST に例外を限定|
|[#305](https://github.com/Torutesu/AIhotel/pull/305)|設定複製で論理削除済みマスタを残す|追加|`d66218eaedfe`||
|[#306](https://github.com/Torutesu/AIhotel/pull/306)|初期設定シートで停止済み設定を復活させない|追加|`68cb0680f8d1`||
|[#307](https://github.com/Torutesu/AIhotel/pull/307)|72バイト超のパスワード末尾を無視させない|追加|`a887443d5035`|既存ハッシュとの互換確認。旧形式の再設定は別途必要|
|[#308](https://github.com/Torutesu/AIhotel/pull/308)|前年同月比で売上と室数を混ぜない|先行|`7044b3b55d4f`||
|[#309](https://github.com/Torutesu/AIhotel/pull/309)|ブッキングカーブ差異を販売可能室数で出す|先行|`a5281673dd9a`||
|[#310](https://github.com/Torutesu/AIhotel/pull/310)|タイプ別の販売停止時の稼働率分母を直す|先行|`77c9ead9630c`||
|[#311](https://github.com/Torutesu/AIhotel/pull/311)|タイプ別需要アラートに販売停止を反映する|先行|`54d7edd0f4b1`||
|[#312](https://github.com/Torutesu/AIhotel/pull/312)|予約確定の行ロックで外部キー確認を止めない|先行|`c9df0306a630`|再計算のロック中に予約を登録できることも確認|
|[#313](https://github.com/Torutesu/AIhotel/pull/313)|停止した部屋タイプの予約を確定できるようにする|先行|`99236de429c0`||
|[#314](https://github.com/Torutesu/AIhotel/pull/314)|予測の実績稼働率を客室数ベースにそろえる|先行|`b3e2c79c4f41`||
|[#315](https://github.com/Torutesu/AIhotel/pull/315)|室料不明日の販売室数をダッシュボード実績に入れる|先行|`3fadf74f7232`||
|[#316](https://github.com/Torutesu/AIhotel/pull/316)|トライアル削除でレポートキャッシュも消す|追加|`18ce2f661292`||
|[#317](https://github.com/Torutesu/AIhotel/pull/317)|AIチャットの前月稼働率から不明日を除く|先行|`da48c063a6d3`||
|[#318](https://github.com/Torutesu/AIhotel/pull/318)|日別パフォーマンスの月計稼働率の分母を直す|先行|`74e1e9de9392`||
|[#319](https://github.com/Torutesu/AIhotel/pull/319)|室料不明日を実績取り込みとして数える|先行|`dd1e168b3184`||
|[#320](https://github.com/Torutesu/AIhotel/pull/320)|年度累計の当月予算を経過日数で按分する|先行|`ca9d44fd983d`||
|[#321](https://github.com/Torutesu/AIhotel/pull/321)|CSVの見出し行をファイルの行番号で読む|追加|`3f216e233bc5`||
|[#322](https://github.com/Torutesu/AIhotel/pull/322)|室数不明の室料を月次ADRの分子に入れない|先行|`81dab63b864b`||
|[#323](https://github.com/Torutesu/AIhotel/pull/323)|室数不明の実績日を曜日別集計の売上に入れる|先行|`40d80a7b991c`||
|[#324](https://github.com/Torutesu/AIhotel/pull/324)|価格タブの現在値で室数不明の室料を売上に入れる|先行|`6cb14967dbcd`|全日が室料のみのときのRevPARも修正|
|[#325](https://github.com/Torutesu/AIhotel/pull/325)|室料不明の実績日を初期設定の過去実績に数える|先行|`721aa41bb309`||
|[#326](https://github.com/Torutesu/AIhotel/pull/326)|同じタイプの日で実績の無い日を結果と誤表示しない|先行|`2b8f45b08725`||

## 過去のレビューで再確認した項目

- #174　単日上限に達した予約番号更新を行分割。元の取得範囲を保ち、旧日程が空になるケースと0件確定は既存のDBテストで確認。
- #179　使用中の経路コード変更と別名による二重登録を拒否。廃止済み客室のみの実績では現行客室の予約集計を維持。ADRは室数と室料が対応する行を使用。既存データの書き換えは行わない。
- #231　無効化とセッション更新の競合はユーザー行ロックとセッション世代、既存の失効テストで確認。
- #301　提案者が前提誤りでクローズ。TLの照合条件は維持。

## リリース時に確認すること

- 新形式のパスワード保存開始後、旧版へ切り戻す場合も新形式の検証処理を維持する。既存の長いパスワードは再設定するまで旧形式の照合が続く。
- 確定前の予約、TTLによる保持処理、実メール配信、料金更新は本番での実行を伴わない。DGAPの監視開始時刻と送信方法を施設別に確認する。
- 実データの計算精度は、PMSの日別照合と予測時点を固定した過去検証で別途判定する。
