# DGAPとDevin残件の統合記録（2026-12-18）

前回の[棚卸し](2026-12-18-devin-pr-audit.md)で保留した58件。既存の施設照合、日次履歴、部分取込、競合の停止と削除、朝食付き参考値、ADR分母を維持した。#173 はDocker依存分離を採用し、一括依存更新は保留。#243 は既存の移植版を維持。営業資料はリポジトリへの収録に限定。

- PMS履歴はCSVの更新日時を取得時刻として使用。複数ファイルの場合は同日で最も早い時刻を採用。
- 個人向けの自館需要は個人確定明細から計算。対象日の個人予約も十分な履歴もない場合は推奨を保留。外部イベント・競合・販売可能室数・価格上下限は考慮。
- 移行前に発行した同一ユーザーの更新トークンは一括ログアウトになる場合がある。
- 新規の本番の自動削除処理は ENABLE_ADDITIONAL_RETENTION=true で有効化するまで停止。
- [DGAP運用手順](../../pc-agent/DGAP.md)

| PR | 変更 | head |
|---|---|---|
| [#276](https://github.com/Torutesu/AIhotel/pull/276) | fix(backend): セッション失効後の古いアクセストークンを無効にする (Task-access-token-password) | 691e211fde |
| [#240](https://github.com/Torutesu/AIhotel/pull/240) | fix(backend): アカウントロックの同時発火を1回にする (#78) | da5d956d00 |
| [#231](https://github.com/Torutesu/AIhotel/pull/231) | fix(backend): ユーザー権限の同時変化を書き込み時にも確認 (N-3) | 2a52ef0d2f |
| [#235](https://github.com/Torutesu/AIhotel/pull/235) | fix(backend): 多要素認証の設定変更を安全にする (Task-mfa-enable-race) | dffa8d7862 |
| [#277](https://github.com/Torutesu/AIhotel/pull/277) | fix(backend): 端末ログアウトで回転後のトークンも消す (Task-refresh-session-logout) | 26e56eabfe |
| [#189](https://github.com/Torutesu/AIhotel/pull/189) | feat: Next.js中継とbackendの共有秘密ヘッダーを追加 (R-2-3) | ffe7108863 |
| [#185](https://github.com/Torutesu/AIhotel/pull/185) | feat: 運営向け監査ログ閲覧を追加 (R-3-10) | aa989ab787 |
| [#155](https://github.com/Torutesu/AIhotel/pull/155) | fix(frontend): ワークブック表組みと操作UIを堅牢化 (Task-workbook-ui) | a7941eade9 |
| [#156](https://github.com/Torutesu/AIhotel/pull/156) | fix: 部屋タイプ別ランク承認を堅牢化 (RANK-1, RANK-2) | 4299954b4c |
| [#158](https://github.com/Torutesu/AIhotel/pull/158) | fix: 予約残高比較と年度開始月を堅牢化 (PC-1) | 6a6d99a1c4 |
| [#159](https://github.com/Torutesu/AIhotel/pull/159) | feat(demo): 運営・代理店アクセス基盤を追加 (Task-operations-foundation) | 1cb9bf023f |
| [#160](https://github.com/Torutesu/AIhotel/pull/160) | feat(demo): 運営コンソール画面を追加 (Task-operations-console) | 316ec13afa |
| [#161](https://github.com/Torutesu/AIhotel/pull/161) | feat(demo): トライアル活用状況の計測と分析画面を追加 (Task-operations-usage) | 73aa93457a |
| [#162](https://github.com/Torutesu/AIhotel/pull/162) | feat(backend): 本番利用状況の計測と運営集計APIを追加 (Task-production-usage) | 9482dc0c27 |
| [#163](https://github.com/Torutesu/AIhotel/pull/163) | feat(demo): 本番顧客の活用状況と担当割当を追加 (Task-production-usage) | 5568dfeb49 |
| [#241](https://github.com/Torutesu/AIhotel/pull/241) | fix(frontend): トライアル作成の同時重複を直列化する (Task-demo-trial-race) | f06251acb5 |
| [#178](https://github.com/Torutesu/AIhotel/pull/178) | feat: 部屋タイプ別日次実績の取り込みを追加 (R-4-4) | 629cc7c08d |
| [#179](https://github.com/Torutesu/AIhotel/pull/179) | feat: チャネル別日次実績の取り込みを追加 (R-4-4) | 9de84292a2 |
| [#180](https://github.com/Torutesu/AIhotel/pull/180) | feat: 口コミ評価点の取り込みを追加 (R-4-4) | a6d7100d93 |
| [#192](https://github.com/Torutesu/AIhotel/pull/192) | fix: 競合価格の再送を冪等にする (#144) | e5298c21ae |
| [#181](https://github.com/Torutesu/AIhotel/pull/181) | fix(frontend): ホテル切替後のCSV確認内容を残さない (X-5) | 5f98851bd2 |
| [#174](https://github.com/Torutesu/AIhotel/pull/174) | fix(pc-agent): 予約明細の送信を本文サイズでも分ける (P0-5) | bad2e76a3f |
| [#175](https://github.com/Torutesu/AIhotel/pull/175) | feat(backend): 分割予約取り込みをtransactionalにする (P0-5) | afbcf9af92 |
| [#177](https://github.com/Torutesu/AIhotel/pull/177) | feat(backend): 0件の予約明細を分割取り込みで確定する (P0-5) | 974840e3d0 |
| [#200](https://github.com/Torutesu/AIhotel/pull/200) | feat: 手動CSVの予約明細を分割取り込みにする (P0-5) | 5da1e1b7d3 |
| [#172](https://github.com/Torutesu/AIhotel/pull/172) | perf(backend): 予約取り込みの大量upsertをbulk化 (Task-import-bulk) | 0bb315a2ab |
| [#184](https://github.com/Torutesu/AIhotel/pull/184) | fix(pc-agent): オフライン中も期限切れの未送信データを消す (#144) | 6584f8df40 |
| [#208](https://github.com/Torutesu/AIhotel/pull/208) | fix(backend): 過去の予約積上で未来の取得日を受け付けない (P0-3) | 000d518c70 |
| [#210](https://github.com/Torutesu/AIhotel/pull/210) | fix(backend): 未来の日次実績を受け付けない (P0-3) | 514d112f52 |
| [#228](https://github.com/Torutesu/AIhotel/pull/228) | fix(backend): 取り込みAPIの知らない項目を拒否する (P0-5) | 2df3b7120f |
| [#211](https://github.com/Torutesu/AIhotel/pull/211) | fix(backend): 連携アラートの重複作成と開閉競合を防ぐ (#144) | cac0769104 |
| [#218](https://github.com/Torutesu/AIhotel/pull/218) | fix(pc-agent): 設定誤りを起動前に止める (R-2) | 0280938289 |
| [#263](https://github.com/Torutesu/AIhotel/pull/263) | fix(pc-agent): 業務日付ファイルの削除先を読む場所とそろえる (P0-6) | 592cf748d3 |
| [#215](https://github.com/Torutesu/AIhotel/pull/215) | fix(backend): 設定マスタの同時書き込みを直列化する (R-3) | 1cb0fa8256 |
| [#223](https://github.com/Torutesu/AIhotel/pull/223) | fix(backend): 市区町村コードと初期設定シートの入力を堅牢化する (S-4) | ee994922ad |
| [#186](https://github.com/Torutesu/AIhotel/pull/186) | feat(analysis): フリー分析に部屋タイプと個人/団体の軸を追加 (#95) | f61686373d |
| [#191](https://github.com/Torutesu/AIhotel/pull/191) | feat(backend): AIの材料にデータの古さを入れる (#144) | 7a2f96a5b7 |
| [#202](https://github.com/Torutesu/AIhotel/pull/202) | refactor(backend): 取り込み共通部品をイベント・新規ホテルへ広げる (D-13) | 73856ad65d |
| [#214](https://github.com/Torutesu/AIhotel/pull/214) | fix(backend): 外部要因エージェントの同時実行を直列化する (D-13) | aefdfe86a0 |
| [#217](https://github.com/Torutesu/AIhotel/pull/217) | fix(backend): 競合価格取得の重複実行を防ぎ保持期間を付ける (D-13) | 3daab49f33 |
| [#266](https://github.com/Torutesu/AIhotel/pull/266) | fix(backend): スケジュール実行ジョブの二重起動を防ぐ (Task-scheduled-job-lock) | c73cbbfeba |
| [#269](https://github.com/Torutesu/AIhotel/pull/269) | fix(backend): 連携の受信記録と失敗アラートを保持期間で消す (Task-integration-run-purge-batch, Task-integration-alert-retention) | cbf5ab62c4 |
| [#270](https://github.com/Torutesu/AIhotel/pull/270) | fix(ops): 復元artifactとバックアップ状態を堅牢化する (Task-backup-artifact-assets) | 07822403eb |
| [#275](https://github.com/Torutesu/AIhotel/pull/275) | fix(backend): レポートキャッシュの障害時も本文を返す (Task-report-cache-fallback) | a88afb0af1 |
| [#164](https://github.com/Torutesu/AIhotel/pull/164) | fix(ui): 狭幅表示・チャット・OGP metadataを堅牢化 (Task-mobile-polish) | 259e77fcd3 |
| [#182](https://github.com/Torutesu/AIhotel/pull/182) | chore(vercel): 関数リージョンを東京に固定する (R-6-4) | 029a0b956a |
| [#168](https://github.com/Torutesu/AIhotel/pull/168) | fix(docker): frontend本番イメージをstandalone化 (Task-frontend-standalone) | 2b6d34f9f5 |
| [#173](https://github.com/Torutesu/AIhotel/pull/173) | fix(docker): backend本番イメージから開発依存を外す (#86) | 809e27aacf |
| [#265](https://github.com/Torutesu/AIhotel/pull/265) | fix(ci): Docker公式イメージをECR Publicから取る (Task-ci-docker-hub) | fe0143a2d9 |
| [#205](https://github.com/Torutesu/AIhotel/pull/205) | ci(e2e): demo認証回帰の上限延長とbrowser cache (CI-1) | 4eae8fe7cf |
| [#206](https://github.com/Torutesu/AIhotel/pull/206) | feat(ci): リリース前にmainのCI成功を確認 (R-6-3) | d18e33fa59 |
| [#187](https://github.com/Torutesu/AIhotel/pull/187) | docs: 設計ドキュメントの保管場所とMTG記録を整理 (#23) | 28aa38fe12 |
| [#188](https://github.com/Torutesu/AIhotel/pull/188) | docs: 改善計画の実装済み状態をmainに合わせる (R-2/R-3/R-4) | 5cdb7f4858 |
| [#196](https://github.com/Torutesu/AIhotel/pull/196) | docs: LPプロンプトの名称と根拠の無い効果を修正 (#14) | 838ce48a20 |
| [#197](https://github.com/Torutesu/AIhotel/pull/197) | docs: LP候補3案の静的モックを追加 (#14) | e738777e8e |
| [#198](https://github.com/Torutesu/AIhotel/pull/198) | docs: HP叩き台の静的モックを追加 (#27) | 2918a5b8a5 |
| [#199](https://github.com/Torutesu/AIhotel/pull/199) | docs: ブランドガイドライン叩き台を追加 (#4) | 7c476ac642 |
| [#201](https://github.com/Torutesu/AIhotel/pull/201) | docs: 営業資料3本を追加 (#3) | 9ffb27283e |
