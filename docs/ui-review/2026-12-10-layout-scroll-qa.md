# CLIENT-Q11 共通レイアウトのスクロール修正

ユーザーの13:25のスクリーンショットで、外部需要動向の下部に大きな空白が残り、サイドバーが途中で途切れる状態を確認。前回の見出し・遷移スモーク検査ではこのスクロール状態を検出していなかった。

## 原因と修正

公開版afe206eのChromeで、viewport高さ986pxに対しdocumentElement.scrollHeight=1733px、body高さ986px、本文領域953pxを観測。キーボード操作でwindow.scrollY=16.5、aside.top=-16.5となり、本文だけでなく文書もスクロールした。画面外のabsoluteなsr-only要素等が文書のスクロール範囲に含まれ、配置基準が本文領域に閉じていなかった。

| Before | After | Why |
| --- | --- | --- |
| 通常フローの高さ100dvhの外枠 | viewportに固定したinset-0の外枠 | 文書全体が伸びてサイドバーまで移動する状態を防ぐ |
| 本文の配置基準がstatic | 本文をrelativeにし、absolute要素の基準を本文内に限定 | 非表示ラベル等によるページ外へのはみ出しを防ぐ |
| スクロール終端で親へ操作が伝わる | 本文にoverscroll-contain | スクロールする領域を一つにする |
| 高さ不足時の縮み方が暗黙 | 本文列・サイドバーのmin-height:0、下部操作のshrink:0 | 低いウィンドウでも設定・ログアウトを保持 |

共通MainLayoutの変更なので、実API接続のUI・運営デモ・配布デモに同じ修正を適用。業務データや認証情報は変更しない。

画像確認で1024px幅の外部要因カードにも、3列固定による見出しの不自然な折り返し・ホテル名の過剰な省略を発見。本文の実幅に合わせた最小20remのauto-fit列へ変更し、名前を省略せず日付と折り返す。ホテル名が横方向に切れないことを回帰検査へ追加。

## 再発防止

`e2e/tests/layout-scroll.spec.ts` と `e2e/playwright.layout.config.ts` を追加。
隔離ローカルDBと実APIを使用し、Chromium/WebKit × light/dark × 1604×1038・1604×1500・1024×600・390×844で検査。外部需要動向・設定・ダッシュボードを切り替え、データの描画を待って下端へスクロールする。文書の縦横はみ出し0、window.scrollY=0、PCサイドバーのtop=0/height=viewport、設定・ログアウトの画面内表示、タブ切替時の本文scrollTop=0を検証する。

実行: `LAYOUT_E2E_LOCAL=1 E2E_BASE_URL=http://127.0.0.1:4310 pnpm --filter @hotel-revenue-system/e2e exec playwright test --config playwright.layout.config.ts`。
テスト専用サーバーでは大量の画面遷移のためRATE_LIMIT_MAX_REQUESTS=10000とする。初回は既定1000件の制限に達した。公開環境の制限は変更しない。

## 結果

Chromium/WebKit × light/darkの4シナリオが成功。各シナリオで4画面サイズ・3画面の下端と切替を検査（48組合せ）。バックエンド833件・フロント445件、型検査・Lintも成功。スクリーンショットは `e2e/test-results/external-*` を確認（ローカル一時成果物）。ビルドと公開確認は後述。
