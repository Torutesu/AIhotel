from pathlib import Path

OUT = Path(__file__).resolve().parent

CSS = r'''
:root {
  --ink: #17233f;
  --ink-2: #33415f;
  --muted: #68728a;
  --paper: #fbfaf7;
  --cream: #f4efe5;
  --line: #ddd6c8;
  --accent: #c96f3d;
  --accent-dark: #9f4f25;
  --blue: #dce8f5;
  --white: #fff;
  --shadow: 0 24px 70px rgba(23, 35, 63, .13);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  color: var(--ink);
  background: var(--paper);
  font-family: "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic", Meiryo, system-ui, sans-serif;
  line-height: 1.75;
}
a { color: inherit; }
a:focus-visible, button:focus-visible { outline: 3px solid rgba(201,111,61,.45); outline-offset: 4px; }
.skip-link { position: absolute; left: -999px; top: 8px; z-index: 30; background: var(--ink); color: #fff; padding: .6rem 1rem; border-radius: 999px; text-decoration: none; }
.skip-link:focus { left: 8px; }
.draft-banner { background: #26334f; color: #fff; font-size: .78rem; padding: .55rem 1rem; text-align: center; letter-spacing: .02em; }
.site-header {
  position: sticky; top: 0; z-index: 10;
  display: flex; align-items: center; justify-content: space-between; gap: 1.5rem;
  padding: .9rem clamp(1rem, 4vw, 3rem);
  background: rgba(251,250,247,.9);
  border-bottom: 1px solid rgba(221,214,200,.75);
  backdrop-filter: blur(14px);
}
.brand { display: inline-flex; align-items: center; gap: .65rem; text-decoration: none; min-width: max-content; }
.brand-symbol { width: 34px; height: 34px; border-radius: 9px; display: grid; place-items: center; background: var(--ink); color: #fff; font-weight: 800; font-size: .8rem; letter-spacing: .04em; }
.brand-text { display: flex; flex-direction: column; line-height: 1.1; }
.brand-name { font-family: Georgia, "Times New Roman", serif; font-size: 1.25rem; letter-spacing: .04em; }
.brand-sub { color: var(--muted); font-size: .58rem; letter-spacing: .1em; text-transform: uppercase; }
.nav { display: flex; align-items: center; justify-content: center; gap: clamp(.8rem, 2.5vw, 1.6rem); color: var(--ink-2); font-size: .83rem; }
.nav a { text-decoration: none; }
.nav a:hover { color: var(--accent-dark); }
.header-cta, .btn { display: inline-flex; align-items: center; justify-content: center; gap: .4rem; border-radius: 999px; text-decoration: none; font-weight: 700; transition: transform .2s ease, background .2s ease, color .2s ease; }
.header-cta { padding: .58rem 1rem; color: #fff; background: var(--ink); font-size: .8rem; white-space: nowrap; }
.btn { min-height: 46px; padding: .75rem 1.25rem; }
.btn:hover, .header-cta:hover { transform: translateY(-1px); }
.btn.primary { background: var(--accent); color: #fff; }
.btn.primary:hover { background: var(--accent-dark); }
.btn.secondary { border: 1px solid var(--line); background: rgba(255,255,255,.65); color: var(--ink); }
main { overflow: hidden; }
.section, .hero { padding: clamp(4rem, 8vw, 7rem) clamp(1rem, 5vw, 4.5rem); }
.hero {
  min-height: calc(100vh - 112px);
  display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(320px, .95fr); align-items: center; gap: clamp(2rem, 6vw, 5rem);
  background:
    radial-gradient(circle at 86% 12%, rgba(201,111,61,.18), transparent 26rem),
    linear-gradient(135deg, rgba(220,232,245,.75), transparent 42%);
}
.hero-copy { max-width: 780px; }
.eyebrow { margin: 0 0 1rem; color: var(--accent-dark); font-size: .72rem; font-weight: 800; letter-spacing: .18em; text-transform: uppercase; }
h1, h2, h3 { margin: 0; line-height: 1.22; letter-spacing: -.035em; }
h1 { max-width: 850px; font-family: Georgia, "Times New Roman", "Hiragino Mincho ProN", serif; font-size: clamp(2.8rem, 7vw, 5.7rem); font-weight: 500; }
h2 { font-family: Georgia, "Times New Roman", "Hiragino Mincho ProN", serif; font-size: clamp(2rem, 4.5vw, 3.8rem); font-weight: 500; }
h3 { font-size: 1.08rem; letter-spacing: -.01em; }
.lead { max-width: 660px; margin: 1.45rem 0 0; color: var(--ink-2); font-size: clamp(1rem, 1.6vw, 1.2rem); }
.hero-actions { display: flex; flex-wrap: wrap; gap: .8rem; margin-top: 2rem; }
.quiet-proof { display: flex; flex-wrap: wrap; gap: .55rem; margin: 1.6rem 0 0; padding: 0; list-style: none; color: var(--muted); font-size: .82rem; }
.quiet-proof li { border: 1px solid var(--line); border-radius: 999px; padding: .28rem .7rem; background: rgba(255,255,255,.58); }
.hero-visual { position: relative; min-height: 430px; }
.service-orbit { position: absolute; inset: 0; display: grid; place-items: center; }
.orbit-center {
  width: min(70%, 320px); aspect-ratio: 1; border-radius: 50%;
  display: grid; place-items: center; text-align: center;
  background: linear-gradient(145deg, var(--ink), #263b62); color: #fff;
  box-shadow: var(--shadow);
  padding: 2rem;
}
.orbit-center strong { display: block; font-family: Georgia, serif; font-size: clamp(1.55rem, 3vw, 2.35rem); font-weight: 500; line-height: 1.25; }
.orbit-center span { color: rgba(255,255,255,.72); font-size: .78rem; letter-spacing: .12em; text-transform: uppercase; }
.orbit-card {
  position: absolute; width: 150px; padding: .72rem .85rem; border: 1px solid rgba(221,214,200,.9); border-radius: 18px;
  background: rgba(255,255,255,.9); box-shadow: 0 12px 35px rgba(23,35,63,.1); font-size: .78rem; font-weight: 700; line-height: 1.45;
}
.orbit-card:nth-child(2) { top: 0; left: 4%; }
.orbit-card:nth-child(3) { top: 9%; right: 0; }
.orbit-card:nth-child(4) { top: 43%; right: 5%; }
.orbit-card:nth-child(5) { bottom: 4%; right: 15%; }
.orbit-card:nth-child(6) { bottom: 0; left: 9%; }
.orbit-card:nth-child(7) { top: 43%; left: 0; }
.orbit-card:nth-child(8) { top: 17%; left: 29%; }
.section-head { display: grid; grid-template-columns: minmax(0, .9fr) minmax(280px, .55fr); gap: 2rem; align-items: end; max-width: 1180px; margin: 0 auto 3rem; }
.section-head p { margin: 0; color: var(--muted); }
.section-inner { max-width: 1180px; margin: 0 auto; }
.grid { display: grid; gap: 1rem; }
.grid.three { grid-template-columns: repeat(3, 1fr); }
.grid.four { grid-template-columns: repeat(4, 1fr); }
.card {
  min-height: 100%; padding: 1.35rem; border: 1px solid var(--line); border-radius: 24px; background: var(--white);
  box-shadow: 0 8px 30px rgba(23,35,63,.05);
}
.card p { margin: .65rem 0 0; color: var(--muted); font-size: .9rem; }
.card .num { display: inline-flex; margin-bottom: 1rem; color: var(--accent-dark); font-family: Georgia, serif; font-size: 1.8rem; line-height: 1; }
.card.featured { background: var(--ink); color: #fff; border-color: var(--ink); }
.card.featured p { color: rgba(255,255,255,.72); }
.card.featured a { color: #fff; }
.text-link { display: inline-flex; gap: .35rem; margin-top: 1rem; text-decoration-thickness: 1px; text-underline-offset: .2em; font-weight: 700; }
.band { background: var(--cream); }
.band .card { background: rgba(255,255,255,.72); }
.dark { background: var(--ink); color: #fff; }
.dark .section-head p, .dark .card p, .dark .muted { color: rgba(255,255,255,.68); }
.dark .card { background: rgba(255,255,255,.07); border-color: rgba(255,255,255,.15); box-shadow: none; }
.dark .eyebrow { color: #e0a27a; }
.split { display: grid; grid-template-columns: minmax(0, .9fr) minmax(320px, .7fr); gap: clamp(2rem, 6vw, 5rem); align-items: center; }
.muted { color: var(--muted); }
.flow { display: grid; gap: .8rem; margin-top: 2rem; }
.flow-item { display: grid; grid-template-columns: 48px 1fr; gap: .8rem; align-items: start; }
.flow-item .badge { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 50%; background: var(--blue); color: var(--ink); font-weight: 800; }
.flow-item p { margin: .2rem 0 0; color: var(--muted); font-size: .92rem; }
.news-list { display: grid; border-top: 1px solid var(--line); }
.news-item { display: grid; grid-template-columns: 130px 1fr auto; gap: 1rem; padding: 1.1rem 0; border-bottom: 1px solid var(--line); align-items: center; }
.news-item time { color: var(--muted); font-size: .84rem; }
.company-box { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
dl.company { margin: 0; display: grid; grid-template-columns: 110px 1fr; gap: .6rem 1rem; font-size: .92rem; }
dl.company dt { color: var(--muted); }
dl.company dd { margin: 0; }
.notice { border-left: 4px solid var(--accent); padding: .9rem 1rem; background: rgba(201,111,61,.09); color: var(--ink-2); font-size: .9rem; }
.site-footer { background: #111a2d; color: #fff; padding: 3.5rem clamp(1rem, 5vw, 4.5rem) 2rem; }
.footer-grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 2rem; max-width: 1180px; margin: 0 auto; }
.site-footer a { color: rgba(255,255,255,.78); text-decoration: none; }
.site-footer a:hover { color: #fff; }
.footer-title { font-family: Georgia, serif; font-size: 1.45rem; }
.footer-sub { color: rgba(255,255,255,.52); font-size: .66rem; letter-spacing: .1em; text-transform: uppercase; }
.footer-nav { display: grid; gap: .45rem; }
.footer-note { max-width: 1180px; margin: 2.5rem auto 0; padding-top: 1.2rem; border-top: 1px solid rgba(255,255,255,.13); color: rgba(255,255,255,.48); font-size: .75rem; }
.breadcrumb { margin: 0 0 2rem; color: var(--muted); font-size: .82rem; }
.breadcrumb a { text-decoration: none; }
.status-chip { display: inline-flex; align-items: center; gap: .4rem; border: 1px solid rgba(201,111,61,.35); border-radius: 999px; padding: .3rem .65rem; background: rgba(201,111,61,.08); color: var(--accent-dark); font-size: .78rem; font-weight: 700; }
.compare { display: grid; gap: 1rem; }
.compare-row { display: grid; grid-template-columns: 1fr 34px 1fr; gap: .75rem; align-items: stretch; }
.compare-card { padding: 1.1rem; border: 1px solid var(--line); border-radius: 20px; background: #fff; }
.compare-card.before { background: rgba(255,255,255,.62); }
.compare-card.after { border-color: rgba(201,111,61,.4); background: rgba(201,111,61,.07); }
.compare-arrow { display: grid; place-items: center; color: var(--accent-dark); font-weight: 800; }
.compare-card h3 { font-size: .98rem; }
.compare-card p { margin: .5rem 0 0; color: var(--muted); font-size: .86rem; }
.product-frame { border-radius: 28px; overflow: hidden; border: 1px solid rgba(221,214,200,.9); background: #fff; box-shadow: var(--shadow); }
.browser-bar { display: flex; gap: .45rem; padding: .75rem 1rem; background: #e9e4da; border-bottom: 1px solid var(--line); }
.browser-bar span { width: 10px; height: 10px; border-radius: 50%; background: #b6ad9f; }
.dashboard { padding: 1.1rem; display: grid; gap: .9rem; background: #f7f5f0; }
.dash-head { display: flex; justify-content: space-between; align-items: center; font-size: .78rem; color: var(--muted); }
.dash-product { display: inline-flex; align-items: center; gap: .35rem; color: var(--ink); }
.product-logo { width: 16px; height: 18px; }
.dash-metrics { display: grid; grid-template-columns: repeat(4,1fr); gap: .65rem; }
.metric { padding: .8rem; border-radius: 16px; background: #fff; border: 1px solid #e5ded2; }
.metric b { display: block; font-size: clamp(1.1rem, 2vw, 1.55rem); line-height: 1.15; }
.metric span { color: var(--muted); font-size: .68rem; }
.chart { height: 190px; border-radius: 18px; border: 1px solid #e5ded2; background: #fff; overflow: hidden; }
.chart svg { display: block; width: 100%; height: 100%; }
.sample-note { margin-top: .7rem; color: var(--muted); font-size: .78rem; }
.steps { counter-reset: step; display: grid; gap: 1rem; }
.step { display: grid; grid-template-columns: 120px 1fr; gap: 1rem; padding: 1.2rem; border: 1px solid rgba(255,255,255,.14); border-radius: 22px; background: rgba(255,255,255,.06); }
.step-label { color: #e0a27a; font-size: .72rem; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; }
.step p { margin: .35rem 0 0; color: rgba(255,255,255,.68); font-size: .9rem; }
.cta-panel { max-width: 900px; margin: 0 auto; padding: clamp(2rem, 5vw, 4rem); border-radius: 34px; text-align: center; background: linear-gradient(145deg, #263b62, var(--ink)); color: #fff; box-shadow: var(--shadow); }
.cta-panel p { color: rgba(255,255,255,.72); }
@media (max-width: 900px) {
  .site-header { flex-wrap: wrap; }
  .nav { order: 3; width: 100%; justify-content: flex-start; overflow-x: auto; padding-bottom: .15rem; scrollbar-width: none; }
  .nav::-webkit-scrollbar { display: none; }
  .hero, .split, .section-head, .company-box, .footer-grid { grid-template-columns: 1fr; }
  .hero { min-height: auto; }
  .hero-visual { min-height: 390px; }
  .grid.three, .grid.four { grid-template-columns: repeat(2, 1fr); }
}
@media (max-width: 620px) {
  .site-header { padding: .65rem .85rem .45rem; }
  .brand-symbol { width: 30px; height: 30px; }
  .brand-name { font-size: 1.05rem; }
  .brand-sub { display: none; }
  .nav { gap: .95rem; font-size: .76rem; }
  .banner-detail { display: none; }
  .header-cta { display: none; }
  .section, .hero { padding-inline: 1rem; }
  .grid.three, .grid.four, .dash-metrics { grid-template-columns: 1fr; }
  .hero-visual { min-height: 480px; }
  .orbit-center { width: min(78%, 260px); }
  .orbit-card { width: 132px; font-size: .72rem; }
  .compare-row { grid-template-columns: 1fr; }
  .compare-arrow { transform: rotate(90deg); min-height: 28px; }
  .news-item { grid-template-columns: 1fr; gap: .2rem; }
  .step { grid-template-columns: 1fr; }
  dl.company { grid-template-columns: 1fr; gap: .1rem; }
}
'''

LOGO_TEXT = '<span class="brand-symbol" aria-hidden="true">A</span><span class="brand-text"><span class="brand-name">Accommos</span><span class="brand-sub">Accommodation Operating Support</span></span>'


def header(active='home'):
    def cls(name):
        return ' aria-current="page"' if active == name else ''
    return f'''<a class="skip-link" href="#content">本文へ移動</a>
<div class="draft-banner"><span>HP叩き台 — 公開用ではありません。</span><span class="banner-detail"> 会社情報・連絡先・表現は公開前に確認します。</span></div>
<header class="site-header">
  <a class="brand" href="index.html" aria-label="Accommos ホーム">{LOGO_TEXT}</a>
  <nav class="nav" aria-label="サイト内リンク">
    <a href="index.html#business"{cls('business')}>事業内容</a>
    <a href="index.html#strengths">強み</a>
    <a href="index.html#about">Accommosについて</a>
    <a href="index.html#news">ニュース</a>
    <a href="index.html#company">会社情報</a>
  </nav>
  <a class="header-cta" href="mailto:info@accommos.jp?subject=%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B">お問い合わせ →</a>
</header>'''


def footer():
    return '''<footer class="site-footer">
  <div class="footer-grid">
    <div>
      <div class="footer-title">Accommos</div>
      <div class="footer-sub">Accommodation Operating Support</div>
      <p class="muted">宿泊・観光の現場から、経営と運営の改善を支えます。</p>
    </div>
    <nav class="footer-nav" aria-label="フッターナビゲーション">
      <a href="index.html#business">事業内容</a>
      <a href="revenue-management.html">レベニュー業務支援</a>
      <a href="index.html#about">Accommosについて</a>
      <a href="index.html#company">会社情報</a>
    </nav>
    <div>
      <p class="muted">株式会社アコモス<br>代表取締役　蘭賀 隆哉</p>
      <p class="muted">〒730-0051<br>広島県広島市中区大手町1-1-20<br>相生橋ビル7階 A号室</p>
      <p class="muted"><a href="tel:05071190080">050-7119-0080</a><br><a href="mailto:info@accommos.jp">info@accommos.jp</a></p>
    </div>
  </div>
  <div class="footer-note">© Accommos Corp. All Rights Reserved. / このページは叩き台で、正式な会社情報と表記は公開前に確定します。</div>
</footer>'''


def page(title, description, body, active='home'):
    return f'''<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta name="description" content="{description}">
<style>{CSS}</style>
</head>
<body>
{header(active)}
<main id="content">
{body}
</main>
{footer()}
</body>
</html>
'''


def home_body():
    services = [
        ('レベニュー業務支援', '実績・予算・競合・イベント情報を整理し、料金判断と分析業務を支えます。', 'revenue-management.html', True),
        ('ホテルソリューション支援', '施設ごとの運営課題に合わせた仕組みづくりと改善を支援します。', '', False),
        ('WEBマーケティング支援', '集客と販売の導線を整理し、継続的な改善につなげます。', '', False),
        ('新規開業支援', '開業準備の計画から実行までを伴走します。', '', False),
        ('既存運営支援', '日々の運営を見直し、現場で回る改善に落とします。', '', False),
        ('人材紹介支援', '採用と人材活用の課題に寄り添う支援を行います。', '', False),
        ('事業承継・事業再構築のご相談', '施設の将来の選択肢を整理する相談に対応します。', '', False),
    ]
    cards = []
    for i, (name, desc, href, featured) in enumerate(services, 1):
        link = f'<a class="text-link" href="{href}">詳細を見る →</a>' if href else ''
        cls = 'card featured' if featured else 'card'
        cards.append(f'<article class="{cls}"><span class="num">{i:02d}</span><h3>{name}</h3><p>{desc}</p>{link}</article>')
    return f'''<section class="hero" id="top">
  <div class="hero-copy">
    <p class="eyebrow">Hospitality Transformation</p>
    <h1>宿泊・観光の<br>次の成長を、<br>現場から。</h1>
    <p class="lead">経営の視点と現場の知見をひとつに。Accommosは、宿泊施設・観光業の課題を本質から整理し、戦略から実行まで伴走します。</p>
    <div class="hero-actions"><a class="btn primary" href="mailto:info@accommos.jp?subject=%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B">Accommosに相談する →</a><a class="btn secondary" href="#business">事業内容を見る</a></div>
    <ul class="quiet-proof"><li>戦略</li><li>実行</li><li>伴走</li></ul>
  </div>
  <div class="hero-visual" aria-label="Accommosの支援領域のイメージ">
    <div class="service-orbit">
      <div class="orbit-center"><div><span>One stop support</span><strong>宿泊・観光業の<br>課題を横断する</strong></div></div>
      <div class="orbit-card">レベニュー業務支援</div>
      <div class="orbit-card">ホテルソリューション</div>
      <div class="orbit-card">WEBマーケティング</div>
      <div class="orbit-card">新規開業支援</div>
      <div class="orbit-card">既存運営支援</div>
      <div class="orbit-card">人材紹介支援</div>
      <div class="orbit-card">事業承継・再構築</div>
    </div>
  </div>
</section>
<section class="section" id="business">
  <div class="section-head">
    <div><p class="eyebrow">Our business</p><h2>事業内容</h2></div>
    <p>宿泊・観光業のあらゆる課題に、7つの専門領域から最適な答えを導きます。</p>
  </div>
  <div class="section-inner grid four">{''.join(cards)}</div>
</section>
<section class="section band" id="strengths">
  <div class="section-head">
    <div><p class="eyebrow">Why Accommos</p><h2>私たちの強み</h2></div>
    <p>施設ごとの事情を踏まえ、提案だけでなく現場で使える形に落とします。</p>
  </div>
  <div class="section-inner grid three">
    <article class="card"><span class="num">01</span><h3>ワンストップでの総合支援</h3><p>レベニューから運営、人材、開業支援まで一貫してサポートし、課題に最適な進め方を組み立てます。</p></article>
    <article class="card"><span class="num">02</span><h3>現場経験に基づく専門性</h3><p>宿泊・観光に関する現場経験をもとに、施設ごとの状況に即した実効性の高い施策を提案します。</p></article>
    <article class="card"><span class="num">03</span><h3>伴走型のサポート体制</h3><p>お客様のパートナーとして課題の本質を理解し、現場とともに改善を継続します。</p></article>
  </div>
</section>
<section class="section" id="about">
  <div class="section-inner split">
    <div>
      <p class="eyebrow">About Accommos</p>
      <h2>宿泊施設の未来を支え、<br>地方創生の一翼を担う。</h2>
      <p class="lead">Accommosは宿泊施設である「現場」の声に価値を見出します。ホテルスタッフの不安や課題を解決するソリューションを提供し、宿泊施設とお客様の双方にとって新たな価値を創造します。</p>
      <p class="muted">Accommosという名称には「Accommodation Operating Support」の意味を込めています。</p>
    </div>
    <div class="flow">
      <div class="flow-item"><span class="badge">01</span><div><h3>宿泊施設経営の最適化</h3><p>効率的かつ持続可能な経営モデルの確立を支援します。</p></div></div>
      <div class="flow-item"><span class="badge">02</span><div><h3>エンゲージメントの深化</h3><p>お客様と宿泊施設スタッフ、双方がより強くつながる関係を構築します。</p></div></div>
      <div class="flow-item"><span class="badge">03</span><div><h3>新たな価値の創造</h3><p>時代に求められる新しい宿泊体験と、地域に根差した価値を生み出します。</p></div></div>
    </div>
  </div>
</section>
<section class="section band" id="news">
  <div class="section-head">
    <div><p class="eyebrow">Insights &amp; news</p><h2>お知らせ</h2></div>
    <p>公開時に最新情報を掲載する欄です。以下は掲載イメージです。</p>
  </div>
  <div class="section-inner news-list">
    <article class="news-item"><time>20XX.XX.XX</time><h3>お知らせの見出しが入ります</h3><span aria-hidden="true">→</span></article>
    <article class="news-item"><time>20XX.XX.XX</time><h3>セミナー・採用・サービス情報などを掲載できます</h3><span aria-hidden="true">→</span></article>
  </div>
</section>
<section class="section" id="company">
  <div class="section-inner split">
    <div>
      <p class="eyebrow">Company</p>
      <h2>会社情報</h2>
      <p class="lead">資料に記載された会社情報を掲載しています。公開前に正式な表記・住所・連絡先を確認してください。</p>
      <p class="notice">ドメイン・メールアドレス・電話番号は資料の値を使った仮の掲載です。公開前に運用中の連絡先へ差し替えます。</p>
    </div>
    <div class="card">
      <dl class="company">
        <dt>会社名</dt><dd>株式会社アコモス（Accommos）</dd>
        <dt>代表取締役</dt><dd>蘭賀 隆哉</dd>
        <dt>所在地</dt><dd>〒730-0051<br>広島県広島市中区大手町1-1-20<br>相生橋ビル7階 A号室</dd>
        <dt>電話</dt><dd><a href="tel:05071190080">050-7119-0080</a></dd>
        <dt>メール</dt><dd><a href="mailto:info@accommos.jp">info@accommos.jp</a></dd>
      </dl>
    </div>
  </div>
</section>
<section class="section">
  <div class="cta-panel">
    <p class="eyebrow">Contact us</p>
    <h2>まずは、お気軽に<br>お問い合わせください。</h2>
    <p>施設の状況やお悩みをお聞かせください。具体的な計画がなくても構いません。</p>
    <div class="hero-actions" style="justify-content:center"><a class="btn primary" href="mailto:info@accommos.jp?subject=%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B">お問い合わせはこちら →</a></div>
  </div>
</section>'''


def revenue_body():
    comparisons = [
        ('情報収集', '分散したデータを手作業で集計', '実績・予算・競合情報を複数のシステムやファイルから集める必要があります。', '必要な情報をひとつの画面へ', '収益判断に使う情報を集約し、状況を横断して確認しやすくします。'),
        ('価格判断', '経験と勘に依存した料金検討', '情報の集計と比較に時間がかかり、価格戦略を検討する時間が限られます。', '比較材料を整理し、検討に集中', '実績・予算・競合を同じ画面で比較し、料金判断に必要な材料を見やすくします。'),
        ('ナレッジ共有', '判断基準が担当者に蓄積', '料金を決めた背景や確認すべき指標が、担当者以外へ共有されにくくなります。', '同じ指標をチームで共有', '共通の画面と指標を基準にし、判断の再現性とスムーズな引き継ぎを支えます。'),
    ]
    rows = ''.join(f'''<div class="compare-row">
      <article class="compare-card before"><h3>{title}：従来の運用</h3><p><strong>{before}</strong><br>{before_desc}</p></article>
      <div class="compare-arrow" aria-hidden="true">→</div>
      <article class="compare-card after"><h3>{title}：Accommosの支援</h3><p><strong>{after}</strong><br>{after_desc}</p></article>
    </div>''' for title, before, before_desc, after, after_desc in comparisons)
    return f'''<section class="hero" id="top">
  <div class="hero-copy">
    <p class="breadcrumb"><a href="index.html">ホーム</a> / <a href="index.html#business">事業内容</a> / レベニュー業務支援</p>
    <p class="eyebrow">Revenue management support</p>
    <span class="status-chip">Webシステムは開発・検証中</span>
    <h1>収益判断を、<br>経験だけに頼らない。</h1>
    <p class="lead">施設の実績・予算・競合・イベント情報を集約し、料金判断と分析業務を支えるWebシステム「レブスト（Revenue Stream）」を開発・検証しています。</p>
    <div class="hero-actions"><a class="btn primary" href="mailto:info@accommos.jp?subject=%E3%83%AC%E3%83%99%E3%83%8B%E3%83%A5%E3%83%BC%E6%A5%AD%E5%8B%99%E3%81%AE%E7%9B%B8%E8%AB%87">Accommosに相談する →</a><a class="btn secondary" href="#visual">画面イメージを見る</a></div>
    <ul class="quiet-proof"><li>KPI</li><li>Pricing</li><li>Analysis</li></ul>
  </div>
  <div class="hero-visual" aria-label="レベニュー業務支援の画面イメージ">
    <div class="product-frame">
      <div class="browser-bar"><span></span><span></span><span></span></div>
      <div class="dashboard">
        <div class="dash-head"><span class="dash-product"><svg class="product-logo" viewBox="0 0 40 44" aria-hidden="true" fill="currentColor"><path d="M10 12H15Q17 12 17 14V34A10 10 0 0 1 7 44H2Q0 44 0 42V22A10 10 0 0 1 10 12Z"/><path d="M33 0H38Q40 0 40 2V22A10 10 0 0 1 30 32H25Q23 32 23 30V10A10 10 0 0 1 33 0Z"/></svg><strong>レブスト 画面イメージ</strong></span><span>値はすべて仮の値</span></div>
        <div class="dash-metrics">
          <div class="metric"><span>室料売上</span><b>¥4.2M</b></div>
          <div class="metric"><span>販売室数</span><b>238室</b></div>
          <div class="metric"><span>ADR</span><b>¥17,600</b></div>
          <div class="metric"><span>稼働率</span><b>72%</b></div>
        </div>
        <div class="chart">
          <svg viewBox="0 0 520 180" role="img" aria-label="予算・前年・実績の比較イメージ" preserveAspectRatio="none">
            <g stroke="#e4ded2" stroke-width="1"><path d="M20 35H500M20 80H500M20 125H500"/></g>
            <path d="M20 122 C90 112 130 88 190 96 S320 72 380 66 470 48 500 42" fill="none" stroke="#263b62" stroke-width="4" stroke-linecap="round"/>
            <path d="M20 136 C95 130 150 116 210 118 S330 104 390 94 470 78 500 74" fill="none" stroke="#9aa5b8" stroke-width="3" stroke-dasharray="7 7" stroke-linecap="round"/>
            <path d="M20 112 C85 116 140 82 205 88 S320 58 378 62 465 36 500 28" fill="none" stroke="#c96f3d" stroke-width="5" stroke-linecap="round"/>
            <g font-size="12" fill="#68728a"><text x="24" y="24">実績</text><text x="24" y="168">室料売上の推移イメージ</text></g>
          </svg>
        </div>
      </div>
    </div>
    <p class="sample-note">画面は開発中のイメージです。表示データはサンプルです。</p>
  </div>
</section>
<section class="section band" id="before-after">
  <div class="section-head">
    <div><p class="eyebrow">Before / after</p><h2>情報が、判断に<br>つながるまで。</h2></div>
    <p>情報を集めるだけでなく、料金判断と共有に使える形へ整理します。</p>
  </div>
  <div class="section-inner compare">{rows}</div>
</section>
<section class="section" id="visual">
  <div class="section-inner split">
    <div>
      <p class="eyebrow">Visualization</p>
      <h2>実績・予算・競合を、<br>ひとつの画面へ。</h2>
      <p class="lead">複数の情報をひとつのWebシステムに集約し、現状把握から価格検討までの判断材料を見やすく整理します。</p>
      <div class="hero-actions"><a class="btn secondary" href="#features">主な機能を見る</a></div>
    </div>
    <div class="card">
      <h3>見る指標の例</h3>
      <p>室料売上 / 販売室数 / ADR / 稼働率 / RevPAR / 前年比 / 予算比</p>
      <p class="notice">実際に表示する指標や画面は、施設の運用と検証結果に合わせて調整します。</p>
    </div>
  </div>
</section>
<section class="section band" id="features">
  <div class="section-head">
    <div><p class="eyebrow">Key features</p><h2>3つの主な機能。</h2></div>
    <p>開発中の画面と検証結果に合わせて、提供内容は段階的に広げます。</p>
  </div>
  <div class="section-inner grid three">
    <article class="card"><span class="num">01</span><h3>収益状況の可視化</h3><p>日々の実績、予算との差、前年との比較を見通しよく整理します。</p></article>
    <article class="card"><span class="num">02</span><h3>価格判断の支援</h3><p>日別・部屋タイプ別の推奨ランクと根拠を示し、人が確認して判断できます。</p></article>
    <article class="card"><span class="num">03</span><h3>市場・競合分析</h3><p>競合の価格、イベント、外部需要の変化を同じ文脈で確認します。</p></article>
  </div>
</section>
<section class="section" id="support">
  <div class="section-head">
    <div><p class="eyebrow">Support scope</p><h2>運用を支える、<br>5つの支援内容。</h2></div>
    <p>分析と検証を繰り返し、施設の収益改善を継続的に支えます。</p>
  </div>
  <div class="section-inner grid three">
    <article class="card"><span class="num">01</span><h3>OTA管理</h3><p>販売状況や販促の状況を整理し、確認すべき変化を見えるようにします。</p></article>
    <article class="card"><span class="num">02</span><h3>データ分析と収益向上プラン提案</h3><p>データの状況把握から、施設に合った改善の進め方を提案します。</p></article>
    <article class="card"><span class="num">03</span><h3>レベニューマネージャーによる販売管理</h3><p>料金と販売の状況を継続的に確認し、判断を支援します。</p></article>
    <article class="card"><span class="num">04</span><h3>月次レポートの作成・提案</h3><p>月ごとの振り返りと次の打ち手を整理します。</p></article>
    <article class="card"><span class="num">05</span><h3>日次レポートの作成</h3><p>日々の変化を追い、早めの確認につなげます。</p></article>
  </div>
</section>
<section class="section dark" id="roadmap">
  <div class="section-head">
    <div><p class="eyebrow">Roadmap</p><h2>可視化から、<br>外部連携の検証へ。</h2></div>
    <p>提供時期は検証結果や施設ごとのシステム環境により変わります。</p>
  </div>
  <div class="section-inner steps">
    <article class="step"><div class="step-label">Step 01<br>現在の基盤</div><div><h3>可視化基盤</h3><p>実績・予算・主要KPIを集約し、ホテルごとの販売状況を把握する基盤を整えます。</p></div></article>
    <article class="step"><div class="step-label">Step 02<br>現在の基盤</div><div><h3>価格・競合分析</h3><p>価格カレンダー、日別分析、競合比較を通じて、料金判断に必要な材料を整理します。</p></div></article>
    <article class="step"><div class="step-label">Step 03<br>段階的に検証</div><div><h3>AI活用・外部連携</h3><p>AIによる解説や外部システム連携の精度・運用を検証し、分析から判断までの支援を拡張します。</p></div></article>
  </div>
</section>
<section class="section">
  <div class="cta-panel">
    <p class="eyebrow">Contact us</p>
    <h2>まずは、お気軽に<br>お問い合わせください。</h2>
    <p>レベニュー業務やAI活用について、まだ具体的な計画がなくても構いません。施設の状況やお悩みをお聞かせください。</p>
    <div class="hero-actions" style="justify-content:center"><a class="btn primary" href="mailto:info@accommos.jp?subject=%E3%83%AC%E3%83%99%E3%83%8B%E3%83%A5%E3%83%BC%E6%A5%AD%E5%8B%99%E3%81%AE%E7%9B%B8%E8%AB%87">お問い合わせはこちら →</a></div>
  </div>
</section>'''


pages = {
    'index.html': page(
        '株式会社アコモス（Accommos）｜宿泊・観光の現場から、未来を変える',
        '宿泊施設・観光業界の収益・運営・集客・人材の課題を横断し、戦略から実行まで伴走するAccommosのHP叩き台です。',
        home_body(),
        'home',
    ),
    'revenue-management.html': page(
        'レベニュー業務支援｜株式会社アコモス（Accommos）',
        '実績・予算・競合・イベント情報を集約し、料金判断と分析業務を支えるAccommosのレベニュー業務支援ページ叩き台です。',
        revenue_body(),
        'business',
    ),
}

for name, content in pages.items():
    (OUT / name).write_text(content, encoding='utf-8')

print(f'generated {len(pages)} pages in {OUT}')
