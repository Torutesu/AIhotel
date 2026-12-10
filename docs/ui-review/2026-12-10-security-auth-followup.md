# CLIENT-Q10 依存・MFA・認証障害の追跡（2026-12-10）

## 修正内容

- 開発・テスト用を含む全依存も監査し、初回のcritical4/high9/moderate9/low1を解消。Vitest 4.1.12、Vite 7.3.8と、shell-quote・brace-expansion 5系・minimatch・tinypool・cross-spawn・wsを修正版へ更新。Viteはテストランナーのpeer依存として両パッケージに明示。全依存の `pnpm audit --json` も全重大度0件。
- ExcelJS → archiver → archiver-utils 経由の glob を、対象依存だけ14.0.6へ固定。`pnpm audit --prod --json` は info/low/moderate/high/critical すべて0。全種類の脆弱性が存在しない保証ではなく、今回の依存監査結果。
- [GHSA-c6wh-w8c3-cv3g](https://github.com/isaacs/node-glob/security/advisories/GHSA-c6wh-w8c3-cv3g)の修正版を使用。archiver-utilsが実際に使うglob.syncの互換性を、特殊文字を含むルート・ignore・否定パターンで検証。通常の帳票テストも通す。
- 運営認証の診断ログをlogin_rejected（POSTログイン拒否）、session_missing（Cookieなし）、session_rejected（Cookieあり・検証失敗）に分離。Cookie、パスワード、URLクエリは記録しない。期限切れと署名不一致は、この境界では判別できないため断定しない。

## 過去のログイン不一致：確認できた事実

1. 12月8日14:23 JSTの修正18bd212より前は、DEMO_ADMIN_PASSWORD_RESET_HASHが保留状態になると、旧パスワードの検証が置き換わり、既存運営セッションも拒否されるコードだった。再設定完了前に旧認証が使えなくなる欠陥はコード履歴で確認できる。現在は旧パスワードと既存セッションを維持し、新パスワードで認証に成功した際だけ再設定を適用する。既存のサービス回帰テストで保留中の旧認証維持・適用後の旧認証拒否・トライアル維持を検証済み。
2. 同じ修正で追加運営の失敗回数キーをアカウント別に分離。以前は同一IPの別運営の失敗が影響し得た。これも今回新しく修正した内容ではなく、既にmainへ入っている修正。
3. 現在の10文字条件は未登録運営の初回登録時にのみ適用される。既存アカウントのログインを一律10文字未満で拒否する処理ではない。個別事故がこの条件によるものという証拠は得られていない。
4. Vercel productionログを2026-12-07 00:00から12-09 00:00 JST、demo_auth、各limit100で照会。取得範囲では運営27件（GET session 401が25件、GET operators 401が2件）。共通reason=credential_or_session_invalidで、パスワード誤り、Cookieなし、期限切れを識別できない。取得した運営ログは12/8 14:25〜23:23 JST。12/7の個別ログイン失敗そのものは確認できていない。全期間のログが保存されているとは保証しない。
5. 配布側の取得50件はtrial-sessionのHTTP200。認証結果の論理ステータスでは成功40件・拒否10件。HTTP200だけをログイン成功とは判断しない。

**結論:** 再設定準備による旧認証拒否という欠陥は確認・修正済み。ただし蘭賀様の個別事象の直接原因は、当時の設定状態と該当POSTログが不足しており確定しない。再発時は時刻・入口URL・X-Request-Idと今回分離した理由を突き合わせる。確認のために既存運営のパスワード再設定やデータ書換えは行っていない。

## 検証の境界

MFAは専用ローカルPostgreSQLと実APIで検査する。既存の公開アカウントにMFAを設定・解除したり、回復コードを消費したりしない。Vercelの2サイトは運営用・配布用デモであり、実バックエンドを持つAWS本番のMFA稼働確認とは別。

再実行: 専用DBにmigrationとテストseedを適用し、MFA_ENCRYPTION_KEY、TRUST_PROXY=loopback、LOGIN_RATE_LIMIT_MAX=100を設定したbackendとBACKEND_URLで接続するfrontendをローカル起動後、`MFA_E2E_LOCAL=1 E2E_BASE_URL=http://127.0.0.1:4310 pnpm --filter @hotel-revenue-system/e2e exec playwright test --config playwright.mfa.config.ts`。テストはlocalhost以外を拒否し、trace・動画・スクリーンショットを保存しない。ローカルの連続試験だけログイン回数上限を100にする（公開環境の上限は変更しない）。初回試験ではログアウト確認・モバイルメニューの待ち不足、反復時の既定レート制限到達で失敗し、テスト操作と隔離サーバー設定を修正した。失敗時のerror-contextにはテスト専用値が含まれ得るため共有・コミットしない。

## 検証結果・公開反映

- Vitest 4への更新に伴い、競合取得状況テストのbeforeEachがmock関数を返す記述を修正。新仕様でその戻り値が後片付けとして呼ばれ、意図しないnetwork例外になっていた。初期化は同じまま戻り値をなくし、全フロント試験445件を再確認。
- backend 95ファイル833件成功（隔離DB、DB統合テストを省略せず）。frontend 88ファイル445件成功。
- backend/frontend/shared型検査、backend/frontend Lint、E2E型検査成功。
- MFA実APIブラウザ試験: Chromium 7.0秒、WebKit iPhone 13 10.3秒、2件成功。設定・QR表示・有効化・パスワード後の確認コード要求・回復コードログイン・再読込維持・使用済み回復コード拒否・TOTPログイン・残数更新・無効化・通常ログイン復帰を検証。
- 依存監査の指摘0件。ローカル実行ログは /tmp/aihotel-q10/（一時ファイル）。
- backend/frontendビルド、git diff --check成功。公開確認結果は下記。


### デプロイ時の検証

- 501a22cの両公開デプロイは成功。共有保存・運営権限分離の検査も成功。
- 開発依存更新d8b309eの最初のデプロイは frozen-lockfile 検査で停止。Viteの直接依存^7.3.8とoverride ^7.3.7のspecifier不一致をローカルでも再現した。バージョン実体は7.3.8で同じ。afe206eで範囲をそろえ、lockfile再生成後にfrozen install・Lint・全依存auditを再確認。失敗デプロイは公開エイリアスを更新していない。
- 初回開始前のロールバック先（8ce0927）: 配布 dpl_2fVUWoPcvgHroP95tFqY87pWY28N、運営 dpl_14282ADbggQLjxm2Dp6SxaPpTGeD。
- 中間成功版（501a22c）: 配布 dpl_GrQJXotg9qfbXfMGRck3MADTxFKC、運営 dpl_4QMETDTw2AkUzgW4XF1Jmf2rCkCp。
- 環境変数・既存運営アカウント・パスワード・トライアルの設定変更なし。MFAの有効化・解除は隔離ローカルDBのテストユーザーだけ。


### 最終公開版QA（2026-12-10 13時台 JST）

公開コード: **afe206e**（501a22cの認証ログ改善とMFA E2E、d8b309eの開発依存更新を含む）。両プロジェクトのRoot Directoryはfrontend、キャッシュなしでProductionデプロイしReadyを確認。

| 対象 | Deployment ID | 固定URL |
| --- | --- | --- |
| 配布用 | dpl_Bg1fqoitLsx9Tgp1jyeztvQH5rHy | https://a-ihotel-frontend-l9hqicw9e-torutesus-projects.vercel.app |
| 運営用 | dpl_HzTKGioNDuXvXL6XM4eWGmf1Hg9K | https://a-ihotel-frontend-z1j5-6tnod307n-torutesus-projects.vercel.app |

- 配布エイリアス https://a-ihotel-frontend.vercel.app : status HTTP200、shared=true、adminConsole=false、adminConfigured=true、匿名管理API=403。
- 運営エイリアス https://a-ihotel-frontend-z1j5.vercel.app : status HTTP200、shared=true、adminConsole=true、adminConfigured=true、匿名管理API=401。
- Chromeの既存本人セッションで、最終デプロイ後の再読込→設定→アカウント→運営一覧更新成功。追加運営は利用中、主要アカウントは維持と表示。トライアル発行ダイアログのお客様/販売店様・30日を確認してキャンセル。発行・延長・停止・再設定は実行しない。
- 配布ルートはパスワードを求めずデモへ入り、再読込後も表示。期限1月7日・残り28日。配布側の設定にはトライアル管理（運営）がない。
- 最終版の運営・配布両方で、ダッシュボード、ダイナミックプライシング、分析、レポート、外部需要動向、設定の見出し/本文表示を待って確認。これは各機能の保存を網羅する受入試験ではなく、公開後の表示・遷移スモーク検査。
- MFA欄はVercelデモでは「この環境では多要素認証を使えません（サーバーの設定が必要です）」と表示。実APIでのMFA機能検証は上記の隔離環境で完了。Vercelデモの運営認証にMFAを有効化したとは扱わない。
- 公開後10分範囲の取得ログでrelease=afe206eのsession成功3件、operators成功3件、protected-operation成功2件を確認。匿名検査の拒否はsession_missingとして記録され、今回の分類改善が公開ランタイムに反映されている。期間内取得分だけの観測であり継続監視の保証ではない。
- 公開版への新規パスワード入力は行っていない。ユーザーが前回ログインしたセッションを再読込・管理APIで確認した。

## 残る確認

- 個別の過去ログイン不一致は、該当時刻のPOSTログ・再設定状態が不足しており未確定。確認済み欠陥と個別事故を混同しない。
- 実運用バックエンド環境でのMFA暗号鍵・DB migration・通知等の設定と実端末での受入は別工程。今回の対象はユーザー指定のVercel 2サイトで、AWS環境は操作していない。
- 施設別仕様・SC接続仕様・帳票指定・指標定義等の回答待ちは既存一覧どおり。今回の変更で確定扱いにしない。
