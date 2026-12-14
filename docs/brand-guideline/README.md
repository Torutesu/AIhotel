# レブスト ブランドガイドライン叩き台（#4）

アプリ内で採用済みのロゴと画面トークンを正本に、レブストのブランドガイドラインを確認するための静的HTMLモックです。正式な外部配布版ではなく、内容を詰めるための叩き台です。

## ファイル

- `index.html` — ブランドガイドラインの静的モック
- `generate.py` — `index.html` と SVG 資産を再生成するスクリプト
- `assets/` — シンボル・ロックアップ・アプリアイコンのSVG（生成物）

編集するときは `generate.py` を編集し、このディレクトリで `python3 generate.py` を実行して再生成します。

## 正本

- `frontend/public/brand/README.md`
- `frontend/components/brand-lockup.tsx`
- `frontend/app/icon.svg`
- `frontend/app/globals.css`

この叩き台は上記の実装に合わせています。実装と食い違う場合は実装を正とし、この叩き台を修正します。

## 公開前に確定すること

- 英字表記 `Revenue Stream` の綴り
- 印刷物での最小サイズ
- 権利者の正式表記
- Accommos（会社）とレブスト（サービス）の併記ルール
