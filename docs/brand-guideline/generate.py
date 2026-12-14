from pathlib import Path

OUT = Path(__file__).resolve().parent
ASSETS = OUT / 'assets'
ASSETS.mkdir(exist_ok=True)

SYMBOL_PATHS = '''<path d="M10 12H15Q17 12 17 14V34A10 10 0 0 1 7 44H2Q0 44 0 42V22A10 10 0 0 1 10 12Z"/>
<path d="M33 0H38Q40 0 40 2V22A10 10 0 0 1 30 32H25Q23 32 23 30V10A10 10 0 0 1 33 0Z"/>'''

CSS = r'''
:root {
  --ink: #1c1c1c;
  --obsidian: #000;
  --graphite: #282828;
  --ash: #5d5d5d;
  --paper: #f7f7f8;
  --fog: #fff;
  --linen: #f3f3f3;
  --mist: #ededed;
  --border: #e1e1e1;
  --warning: #9a6208;
  --radius: 18px;
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  color: var(--graphite);
  background: var(--paper);
  font-family: "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic", Meiryo, system-ui, sans-serif;
  line-height: 1.75;
}
a { color: inherit; }
a:focus-visible { outline: 3px solid rgba(0,0,0,.28); outline-offset: 4px; }
.skip-link { position: absolute; left: -999px; top: 8px; z-index: 10; background: var(--ink); color: #fff; padding: .55rem .9rem; border-radius: 999px; text-decoration: none; }
.skip-link:focus { left: 8px; }
.draft-banner { padding: .55rem 1rem; background: var(--ink); color: #fff; text-align: center; font-size: .78rem; }
.site-header {
  position: sticky; top: 0; z-index: 5;
  display: flex; align-items: center; justify-content: space-between; gap: 1rem;
  padding: .85rem clamp(1rem, 4vw, 3rem);
  border-bottom: 1px solid var(--border);
  background: rgba(247,247,248,.9);
  backdrop-filter: blur(14px);
}
.brand-lockup { display: inline-flex; align-items: center; gap: .7rem; text-decoration: none; color: var(--ink); }
.brand-lockup svg { width: 27px; height: 30px; }
.brand-lockup strong { font-size: 1.25rem; font-weight: 500; letter-spacing: -.025em; }
.nav { display: flex; gap: 1.2rem; color: var(--ash); font-size: .8rem; }
.nav a { text-decoration: none; }
.nav a:hover { color: var(--ink); }
main { overflow: hidden; }
.hero {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(280px, .58fr); gap: clamp(2rem, 6vw, 5rem); align-items: end;
  padding: clamp(4rem, 8vw, 7rem) clamp(1rem, 5vw, 4.5rem) clamp(3rem, 6vw, 5rem);
}
.eyebrow { margin: 0 0 1rem; color: var(--ash); font-size: .72rem; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; }
h1, h2, h3 { margin: 0; color: var(--ink); line-height: 1.25; letter-spacing: -.035em; }
h1 { font-size: clamp(2.1rem, 5.8vw, 4.5rem); font-weight: 500; max-width: 920px; }
.nowrap { white-space: nowrap; }
h2 { font-size: clamp(1.8rem, 3.8vw, 3.1rem); font-weight: 500; }
h3 { font-size: 1rem; letter-spacing: -.01em; }
.lead { max-width: 720px; margin: 1.35rem 0 0; color: var(--ash); font-size: clamp(1rem, 1.55vw, 1.16rem); }
.status-card { padding: 1.3rem; border: 1px solid var(--border); border-radius: 24px; background: var(--fog); }
.status-card dl { display: grid; grid-template-columns: 98px 1fr; gap: .55rem .8rem; margin: 0; font-size: .88rem; }
.status-card dt { color: var(--ash); }
.status-card dd { margin: 0; }
.section { padding: clamp(3.5rem, 7vw, 6rem) clamp(1rem, 5vw, 4.5rem); border-top: 1px solid var(--border); }
.section-inner { max-width: 1120px; margin: 0 auto; }
.section-head { display: grid; grid-template-columns: minmax(0, .9fr) minmax(280px, .55fr); gap: 2rem; align-items: end; margin-bottom: 2.4rem; }
.section-head p { margin: 0; color: var(--ash); }
.grid { display: grid; gap: 1rem; }
.grid.two { grid-template-columns: repeat(2, minmax(0,1fr)); }
.grid.three { grid-template-columns: repeat(3, minmax(0,1fr)); }
.grid.four { grid-template-columns: repeat(4, minmax(0,1fr)); }
.card { padding: 1.25rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--fog); }
.card p { margin: .65rem 0 0; color: var(--ash); font-size: .9rem; }
.card.dark { background: var(--ink); border-color: var(--ink); color: #fff; }
.card.dark h3, .card.dark p { color: #fff; }
.card.dark p { opacity: .68; }
.logo-stage { min-height: 210px; display: grid; place-items: center; border-radius: 14px; background: var(--linen); }
.logo-stage svg { width: 74px; height: 82px; color: var(--ink); }
.logo-stage.lockup svg { width: auto; height: 54px; }
.dark .logo-stage { background: #101112; }
.dark .logo-stage svg { color: #fff; }
.usage-label { margin-top: .85rem; color: var(--ash); font-size: .78rem; text-align: center; }
.rule-list { margin: 0; padding: 0; list-style: none; display: grid; gap: .65rem; }
.rule-list li { position: relative; padding-left: 1.15rem; color: var(--graphite); }
.rule-list li::before { content: ""; position: absolute; left: 0; top: .72em; width: 6px; height: 6px; border-radius: 50%; background: var(--ink); }
.clearspace-demo { position: relative; display: grid; place-items: center; min-height: 260px; border-radius: 16px; background: repeating-linear-gradient(45deg, #fff, #fff 10px, #f2f2f2 10px, #f2f2f2 20px); overflow: hidden; }
.clearspace-box { position: relative; padding: 34px; border: 1px dashed #8b8b93; }
.clearspace-box svg { display: block; width: 78px; height: 86px; color: var(--ink); }
.clearspace-note { position: absolute; right: 12px; bottom: 10px; color: var(--ash); font-size: .75rem; }
.swatch { overflow: hidden; padding: 0; }
.swatch-color { height: 92px; border-bottom: 1px solid var(--border); }
.swatch-body { padding: .9rem 1rem; }
.swatch-body code { color: var(--ash); font-size: .78rem; }
.type-sample { display: grid; gap: 1rem; }
.type-sample .display { font-size: clamp(2rem, 5vw, 4rem); font-weight: 500; letter-spacing: -.035em; line-height: 1.15; color: var(--ink); }
.type-sample .body-copy { max-width: 680px; color: var(--ash); }
.wordmark-spec { padding: 1.1rem; border-radius: 16px; background: var(--linen); font-size: .9rem; }
.wordmark-spec strong { display: block; color: var(--ink); font-size: 1.7rem; font-weight: 500; letter-spacing: -.025em; }
.dont-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1rem; }
.dont-card { min-height: 170px; display: grid; place-items: center; position: relative; overflow: hidden; }
.dont-card::after { content: "NG"; position: absolute; top: .7rem; right: .7rem; color: #b42318; font-size: .7rem; font-weight: 800; letter-spacing: .1em; }
.dont-card svg { width: 54px; height: 60px; color: var(--ink); }
.dont-card.stretch svg { transform: scaleX(1.55); }
.dont-card.rotate svg { transform: rotate(-14deg); }
.dont-card.color svg { color: #b42318; filter: drop-shadow(5px 5px 0 #263b62); }
.dont-card.old { font-weight: 700; color: #9a6208; font-size: 2.4rem; }
.asset-list { display: grid; gap: .7rem; }
.asset-link { display: flex; justify-content: space-between; gap: 1rem; padding: .85rem 1rem; border: 1px solid var(--border); border-radius: 14px; background: #fff; text-decoration: none; }
.asset-link:hover { border-color: #999; }
.asset-link span { color: var(--ash); font-size: .82rem; }
.callout { border-left: 4px solid var(--ink); padding: .9rem 1rem; background: var(--linen); color: var(--graphite); }
.todo-list { counter-reset: todo; display: grid; gap: .8rem; }
.todo-item { display: grid; grid-template-columns: 44px 1fr; gap: .8rem; padding: 1rem; border: 1px solid var(--border); border-radius: 16px; background: #fff; }
.todo-item::before { counter-increment: todo; content: counter(todo, decimal-leading-zero); color: var(--ash); font-size: .8rem; font-weight: 700; }
.todo-item p { margin: .2rem 0 0; color: var(--ash); font-size: .9rem; }
.site-footer { padding: 2.5rem clamp(1rem, 5vw, 4.5rem); border-top: 1px solid var(--border); color: var(--ash); font-size: .78rem; }
@media (max-width: 900px) {
  .hero, .section-head, .grid.two, .grid.three, .grid.four, .dont-grid { grid-template-columns: 1fr; }
  .dont-grid { grid-template-columns: repeat(2, 1fr); }
}
@media (max-width: 640px) {
  .nav { display: none; }
  .hero, .section { padding-inline: 1rem; }
  .dont-grid { grid-template-columns: 1fr; }
  .status-card dl { grid-template-columns: 1fr; gap: .1rem; }
}
'''

SYMBOL_SVG = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 44" fill="{{color}}" role="img" aria-label="レブストのシンボル">
{SYMBOL_PATHS}
</svg>
'''

APP_ICON_SVG = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="レブスト">
<rect width="64" height="64" rx="14" fill="#1c1c1c"/>
<g fill="#ffffff" transform="translate(16 14) scale(.8)">{SYMBOL_PATHS}</g>
</svg>
'''

LOCKUP_SVG = f'''<svg xmlns="http://www.w3.org/2000/svg" width="216" height="64" viewBox="0 0 216 64" role="img" aria-label="レブスト">
<g fill="{{color}}" transform="translate(2 9) scale(1.04)">{SYMBOL_PATHS}</g>
<text x="58" y="43" fill="{{color}}" font-family="Noto Sans JP, Hiragino Sans, sans-serif" font-size="30" font-weight="500" letter-spacing="-.75">レブスト</text>
</svg>
'''

assets = {
    'revest-symbol.svg': SYMBOL_SVG.format(color='#1c1c1c'),
    'revest-symbol-inverse.svg': SYMBOL_SVG.format(color='#ffffff'),
    'revest-lockup.svg': LOCKUP_SVG.format(color='#1c1c1c'),
    'revest-lockup-inverse.svg': LOCKUP_SVG.format(color='#ffffff'),
    'revest-app-icon.svg': APP_ICON_SVG,
}
for name, svg in assets.items():
    (ASSETS / name).write_text(svg, encoding='utf-8')

inline_symbol = f'<svg viewBox="0 0 40 44" aria-hidden="true" fill="currentColor">{SYMBOL_PATHS}</svg>'
inline_lockup = f'<svg viewBox="0 0 216 64" aria-hidden="true"><g fill="currentColor" transform="translate(2 9) scale(1.04)">{SYMBOL_PATHS}</g><text x="58" y="43" fill="currentColor" font-family="Noto Sans JP, Hiragino Sans, sans-serif" font-size="30" font-weight="500" letter-spacing="-.75">レブスト</text></svg>'

colors = [
    ('Brand ink', '#1c1c1c', 'ロゴの基準色。アイコン・単色印刷の基準'),
    ('Obsidian', '#000000', '主要なボタン・強いアクション'),
    ('Graphite', '#282828', '本文・UIの基本文字'),
    ('Ash gray', '#5d5d5d', '補足文・二次情報'),
    ('Paper white', '#f7f7f8', '画面の基礎となる背景'),
    ('Fog white', '#ffffff', 'カード・入力・モーダル'),
    ('Mist gray', '#ededed', '区切り・二次ボタン'),
    ('Hairline', '#e1e1e1', '薄い境界線'),
]
swatches = ''.join(f'<article class="card swatch"><div class="swatch-color" style="background:{hexv}"></div><div class="swatch-body"><h3>{name}</h3><code>{hexv}</code><p>{role}</p></div></article>' for name, hexv, role in colors)

html = f'''<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>レブスト ブランドガイドライン叩き台</title>
<meta name="description" content="レブスト（Revenue Stream）のロゴ・色・書体・使い方を整理したブランドガイドライン叩き台です。">
<style>{CSS}</style>
</head>
<body>
<a class="skip-link" href="#content">本文へ移動</a>
<div class="draft-banner">ブランドガイドライン叩き台 — 英字表記と印刷仕様は公開前に確定します。</div>
<header class="site-header">
  <a class="brand-lockup" href="#top" aria-label="レブスト ブランドガイドライン">{inline_symbol}<strong>レブスト</strong></a>
  <nav class="nav" aria-label="ページ内リンク">
    <a href="#logo">ロゴ</a><a href="#color">色</a><a href="#type">書体</a><a href="#rules">使い方</a><a href="#assets">資産</a><a href="#todo">確定事項</a>
  </nav>
</header>
<main id="content">
<section class="hero" id="top">
  <div>
    <p class="eyebrow">Brand guideline draft</p>
    <h1><span class="nowrap">ブランドガイドライン</span><br>叩き台</h1>
    <p class="lead">アプリ内で採用済みのロゴと画面トークンを正本に、レブストのブランド表現を一枚で確認できるように整理した草案です。外部へ配布する前に、英字表記・印刷仕様・権利表記を確定します。</p>
  </div>
  <aside class="status-card" aria-label="この文書の状態">
    <dl>
      <dt>対象サービス</dt><dd>レブスト（ホテル収益管理システム）</dd>
      <dt>ロゴ状態</dt><dd>アプリ採用済みの2パス構成を正本に整理</dd>
      <dt>英字表記</dt><dd>Revenue Stream（綴りは確認中）</dd>
      <dt>版</dt><dd>2026-12-14 叩き台</dd>
    </dl>
  </aside>
</section>
<section class="section" id="logo">
  <div class="section-inner">
    <div class="section-head">
      <div><p class="eyebrow">01 / Logo</p><h2>ロゴの構成</h2></div>
      <p>2本のパスで構成する単色シンボルと、ワードマーク「レブスト」を組み合わせます。縦横比・形・字間を変えません。</p>
    </div>
    <div class="grid two">
      <article class="card"><div class="logo-stage">{inline_symbol}</div><p class="usage-label">シンボル — viewBox 40×44 / 単色</p><p>アイコン、ファビコン、小さな表示、ロゴタイプが読めないサイズで使います。</p></article>
      <article class="card"><div class="logo-stage lockup">{inline_lockup}</div><p class="usage-label">ロックアップ — シンボル＋ワードマーク</p><p>画面のヘッダー、資料の表紙、LPなど、サービス名を示す基本形です。</p></article>
      <article class="card dark"><div class="logo-stage">{inline_symbol}</div><p class="usage-label">反転シンボル</p><p>暗い背景では白に反転します。黒い角丸や色付きの面を新しく足しません。</p></article>
      <article class="card"><div class="logo-stage"><img src="assets/revest-app-icon.svg" width="92" height="92" alt="レブストのアプリアイコン"></div><p class="usage-label">アプリアイコン</p><p>OS・ブラウザのアイコンとして使う場合は、角丸の中に白いシンボルを置く既存の形を使います。</p></article>
    </div>
  </div>
</section>
<section class="section" id="space">
  <div class="section-inner">
    <div class="section-head">
      <div><p class="eyebrow">02 / Space &amp; size</p><h2>余白と最小サイズ</h2></div>
      <p>視認性を守るための叩き台です。印刷仕様は実寸の検証後に確定します。</p>
    </div>
    <div class="grid two">
      <div class="card"><div class="clearspace-demo"><div class="clearspace-box">{inline_symbol}</div><span class="clearspace-note">四方にシンボル幅の50%以上</span></div><p>ロゴの周囲には、シンボル幅の50%以上の余白を取ります。本文・罫線・写真の端を入れません。</p></div>
      <div class="card">
        <h3>最小サイズ（デジタル）</h3>
        <ul class="rule-list">
          <li>シンボルのみ: 高さ16px以上</li>
          <li>ロックアップ: 高さ24px以上</li>
          <li>ファビコン: 既存の角丸アイコンを使い、シンボルを小さく詰め込まない</li>
        </ul>
        <p class="callout">印刷の最小サイズは、紙・印刷方式・使用距離が決まってから実物で確認します。</p>
      </div>
    </div>
  </div>
</section>
<section class="section" id="color">
  <div class="section-inner">
    <div class="section-head">
      <div><p class="eyebrow">03 / Color</p><h2>色</h2></div>
      <p>レブストの画面は、白と黒を基調にした静かなモノトーンです。ブランドカラーを増やさず、情報の意味は色だけに依存させません。</p>
    </div>
    <div class="grid four">{swatches}</div>
  </div>
</section>
<section class="section" id="type">
  <div class="section-inner">
    <div class="section-head">
      <div><p class="eyebrow">04 / Typography</p><h2>書体</h2></div>
      <p>日本語は Noto Sans JP を基本にします。書体を増やさず、太さと大きさで階層を作ります。</p>
    </div>
    <div class="grid two">
      <article class="card type-sample">
        <div class="display">ホテルの収益管理を、<br>ひとつに。</div>
        <div class="body-copy">本文は Noto Sans JP Regular / Medium。数値は表組みで読みやすく、長い英字やAPI名は等幅を必要な箇所だけに使います。</div>
      </article>
      <article class="card">
        <div class="wordmark-spec"><strong>レブスト</strong>Noto Sans JP Medium / tracking -2.5%</div>
        <ul class="rule-list">
          <li>ワードマークは「レブスト」。勝手に英字へ置き換えない</li>
          <li>英字表記は「Revenue Stream」を使う案だが、綴りは確認中。確定前の対外物では単独使用しない</li>
          <li>書体が使えない環境では Hiragino Sans → Yu Gothic → system sans-serif の順で代替する</li>
        </ul>
      </article>
    </div>
  </div>
</section>
<section class="section" id="rules">
  <div class="section-inner">
    <div class="section-head">
      <div><p class="eyebrow">05 / Usage</p><h2>使い方のルール</h2></div>
      <p>形と色をそろえ、レブストとして一貫して見えることを優先します。</p>
    </div>
    <div class="dont-grid">
      <div class="card dont-card stretch">{inline_symbol}</div>
      <div class="card dont-card rotate">{inline_symbol}</div>
      <div class="card dont-card color">{inline_symbol}</div>
      <div class="card dont-card old">H</div>
    </div>
    <div class="grid two" style="margin-top:1rem">
      <article class="card"><h3>してはいけないこと</h3><ul class="rule-list"><li>引き伸ばす・回転する・縦横比を変える</li><li>2色以上に分ける・影や縁取りを付ける</li><li>旧ロゴ（黒い角丸のR・金色のH・丸印）を使う</li><li>ロゴを写真や模様の上に置いて読みにくくする</li></ul></article>
      <article class="card"><h3>文言のルール</h3><ul class="rule-list"><li>効果・精度・削減率の数値は実測や根拠が確認できるまで書かない</li><li>架空の導入実績・お客様の声を書かない</li><li>価格の自動調整・自動反映に読める表現にしない。推奨は人が確認して判断する</li><li>サンプル画面の数値は仮の値と明記する</li></ul></article>
    </div>
  </div>
</section>
<section class="section" id="assets">
  <div class="section-inner">
    <div class="section-head">
      <div><p class="eyebrow">06 / Assets</p><h2>この叩き台で生成するSVG</h2></div>
      <p>生成物は草案の確認用です。正式配布物にする前に、英字表記と権利表記を確定します。</p>
    </div>
    <div class="asset-list">
      <a class="asset-link" href="assets/revest-symbol.svg">revest-symbol.svg <span>シンボル / Brand ink</span></a>
      <a class="asset-link" href="assets/revest-symbol-inverse.svg">revest-symbol-inverse.svg <span>シンボル / 白</span></a>
      <a class="asset-link" href="assets/revest-lockup.svg">revest-lockup.svg <span>ロックアップ / Brand ink</span></a>
      <a class="asset-link" href="assets/revest-lockup-inverse.svg">revest-lockup-inverse.svg <span>ロックアップ / 白</span></a>
      <a class="asset-link" href="assets/revest-app-icon.svg">revest-app-icon.svg <span>アプリアイコン</span></a>
    </div>
  </div>
</section>
<section class="section" id="todo">
  <div class="section-inner">
    <div class="section-head">
      <div><p class="eyebrow">07 / Decisions</p><h2>公開前に確定すること</h2></div>
      <p>叩き台のまま確定しないよう、残る判断をここに残します。</p>
    </div>
    <div class="todo-list">
      <div class="todo-item"><div><h3>英字表記の確定</h3><p>「Revenue Stream」の綴りを正式に確定し、必要な表記ゆれのルールを決める。</p></div></div>
      <div class="todo-item"><div><h3>印刷の最小サイズ</h3><p>名刺・提案資料・印刷物での実寸を確認し、mm単位の最小サイズを決める。</p></div></div>
      <div class="todo-item"><div><h3>権利者の正式表記</h3><p>コピーライト表記とロゴの権利者を確定する。LICENSEの正式名称確定とも合わせる。</p></div></div>
      <div class="todo-item"><div><h3>Accommosとの併記ルール</h3><p>会社名とサービス名をどの順序・大きさで併記するか、HP・営業資料に合わせて決める。</p></div></div>
    </div>
  </div>
</section>
</main>
<footer class="site-footer">レブスト ブランドガイドライン叩き台 / 2026-12-14 / 正本: frontend/public/brand/README.md と components/brand-lockup.tsx</footer>
</body>
</html>
'''

(OUT / 'index.html').write_text(html, encoding='utf-8')
print(f'generated guideline and {len(assets)} assets in {OUT}')
