from pathlib import Path

OUT = Path(__file__).resolve().parent

LOGO = '''<span class="logo-mark" aria-hidden="true"><svg viewBox="0 0 64 64" focusable="false"><rect width="64" height="64" rx="14" fill="currentColor"/><g fill="#fff" transform="translate(16 14) scale(.8)"><path d="M10 12H15Q17 12 17 14V34A10 10 0 0 1 7 44H2Q0 44 0 42V22A10 10 0 0 1 10 12Z"/><path d="M33 0H38Q40 0 40 2V22A10 10 0 0 1 30 32H25Q23 32 23 30V10A10 10 0 0 1 33 0Z"/></g></svg></span>'''

CSS = r'''
:root{
  --ink:#17202a; --muted:#5c6875; --paper:#fbfaf7; --surface:#ffffff; --line:#dfe4ea;
  --accent:#1f5f8b; --accent-ink:#ffffff; --accent-soft:#e8f2f8; --deep:#102a43;
  --radius:22px; --shadow:0 24px 70px rgba(16,42,67,.12);
}
*{box-sizing:border-box} html{scroll-behavior:smooth} body{margin:0;color:var(--ink);background:var(--paper);font-family:"Noto Sans JP","Hiragino Kaku Gothic ProN","Yu Gothic",system-ui,sans-serif;line-height:1.7}
a{color:inherit} .skip{position:absolute;left:-999px}.skip:focus{left:1rem;top:1rem;background:var(--surface);padding:.5rem 1rem;z-index:10}
.draft-note{background:#2d3748;color:#fff;text-align:center;font-size:.78rem;padding:.45rem 1rem;letter-spacing:.04em}
.site-header{position:sticky;top:0;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:2rem;padding:1rem clamp(1.25rem,4vw,4rem);background:color-mix(in srgb,var(--paper) 88%,transparent);backdrop-filter:blur(18px);border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent)}
.brand{display:flex;align-items:center;gap:.7rem;text-decoration:none;font-weight:700;letter-spacing:-.03em;font-size:1.12rem}.logo-mark{display:inline-flex;width:2.1rem;height:2.1rem;color:var(--deep)}.logo-mark svg{width:100%;height:100%}
.nav{display:flex;gap:1.25rem;font-size:.88rem;color:var(--muted)}.nav a{text-decoration:none}.nav a:hover{color:var(--accent)}
.header-cta,.btn{display:inline-flex;align-items:center;justify-content:center;min-height:2.9rem;padding:.72rem 1.25rem;border-radius:999px;border:1px solid transparent;text-decoration:none;font-weight:700;line-height:1.2;transition:.18s ease}.header-cta,.btn.primary{background:var(--accent);color:var(--accent-ink)}.btn.secondary{background:transparent;color:var(--accent);border-color:currentColor}.btn:hover,.header-cta:hover{transform:translateY(-1px);filter:brightness(.97)}
.hero{display:grid;grid-template-columns:minmax(0,1.02fr) minmax(320px,.98fr);gap:clamp(2rem,5vw,5rem);align-items:center;padding:clamp(4rem,8vw,7rem) clamp(1.25rem,5vw,5rem) clamp(3rem,6vw,5rem);max-width:1220px;margin:auto}
.eyebrow{display:inline-flex;align-items:center;gap:.45rem;margin:0 0 1rem;color:var(--accent);font-weight:700;font-size:.82rem;letter-spacing:.12em;text-transform:uppercase}.eyebrow:before{content:"";width:2rem;height:2px;background:currentColor}
h1{font-size:clamp(2.45rem,5vw,4.6rem);line-height:1.08;letter-spacing:-.065em;margin:0 0 1.35rem;color:var(--deep)}
.lead{font-size:clamp(1.02rem,1.5vw,1.22rem);color:var(--muted);max-width:39rem;margin:0 0 2rem}.hero-actions{display:flex;flex-wrap:wrap;gap:.85rem;margin-bottom:1.5rem}.proof-list{display:flex;flex-wrap:wrap;gap:.65rem;padding:0;margin:0;list-style:none}.proof-list li{border:1px solid var(--line);background:var(--surface);border-radius:999px;padding:.35rem .75rem;font-size:.82rem;color:var(--muted)}
.product-visual{position:relative}.visual-frame{background:var(--surface);border:1px solid var(--line);border-radius:28px;box-shadow:var(--shadow);overflow:hidden}.browser-bar{height:2.7rem;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:.45rem;padding:0 1rem}.browser-bar span{width:.68rem;height:.68rem;border-radius:50%;background:var(--line)}.dashboard{padding:1.25rem;background:linear-gradient(180deg,var(--surface),color-mix(in srgb,var(--accent-soft) 44%,var(--surface)))}.dash-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem}.dash-title{font-weight:800}.dash-date{font-size:.78rem;color:var(--muted)}.metric-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:.7rem}.metric{border:1px solid var(--line);border-radius:16px;padding:.8rem;background:var(--surface)}.metric small{display:block;color:var(--muted);font-size:.68rem}.metric strong{font-size:1.08rem;letter-spacing:-.02em}.panel-row{display:grid;grid-template-columns:1.15fr .85fr;gap:.7rem;margin-top:.7rem}.panel{border:1px solid var(--line);border-radius:16px;background:var(--surface);padding:.9rem;min-height:10rem}.panel h3{font-size:.82rem;margin:0 0 .8rem}.bars{height:7rem;display:flex;align-items:end;gap:.5rem}.bar{flex:1;border-radius:6px 6px 2px 2px;background:var(--accent);min-height:20%}.bar:nth-child(2){height:52%}.bar:nth-child(1){height:34%}.bar:nth-child(3){height:72%}.bar:nth-child(4){height:46%}.bar:nth-child(5){height:82%}.bar:nth-child(6){height:61%}.rank{display:grid;gap:.55rem}.rank-row{display:flex;justify-content:space-between;gap:.8rem;border-bottom:1px solid var(--line);padding-bottom:.5rem;font-size:.78rem}.rank-pill{border-radius:999px;background:var(--accent-soft);color:var(--accent);font-weight:800;padding:.05rem .5rem}.caption{margin-top:.75rem;color:var(--muted);font-size:.75rem;text-align:right}
.section{padding:clamp(3rem,6vw,5.5rem) clamp(1.25rem,5vw,5rem);max-width:1220px;margin:auto}.section.alt{background:var(--surface);max-width:none}.section-inner{max-width:1220px;margin:auto}.section-kicker{color:var(--accent);font-weight:800;font-size:.8rem;letter-spacing:.12em;margin:0 0 .6rem}.section h2{font-size:clamp(1.75rem,3vw,2.65rem);line-height:1.2;letter-spacing:-.045em;color:var(--deep);margin:0 0 1rem}.section-lead{color:var(--muted);max-width:46rem;margin:0 0 2rem}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:1rem}.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:1.35rem}.card h3{margin:0 0 .65rem;font-size:1.05rem;color:var(--deep)}.card p{margin:0;color:var(--muted);font-size:.94rem}.number{display:inline-flex;width:2rem;height:2rem;align-items:center;justify-content:center;border-radius:50%;background:var(--accent-soft);color:var(--accent);font-weight:800;margin-bottom:.9rem}.feature-list{display:grid;gap:.9rem}.feature{display:grid;grid-template-columns:11rem 1fr;gap:1.5rem;padding:1.2rem 0;border-top:1px solid var(--line)}.feature strong{color:var(--deep)}.feature p{margin:0;color:var(--muted)}.steps{counter-reset:step;display:grid;grid-template-columns:repeat(4,1fr);gap:1rem}.step{position:relative;background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:1.25rem}.step:before{counter-increment:step;content:counter(step,decimal-leading-zero);display:block;color:var(--accent);font-weight:800;margin-bottom:1.8rem}.step h3{font-size:1rem;margin:0 0 .5rem}.step p{font-size:.9rem;color:var(--muted);margin:0}.split{display:grid;grid-template-columns:1fr 1fr;gap:2rem;align-items:start}.check-list{list-style:none;margin:0;padding:0;display:grid;gap:.9rem}.check-list li{position:relative;padding-left:1.8rem;color:var(--muted)}.check-list li:before{content:"";position:absolute;left:0;top:.45rem;width:.75rem;height:.75rem;border-radius:50%;background:var(--accent)}.faq{display:grid;gap:.8rem}.faq details{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:1rem 1.2rem}.faq summary{cursor:pointer;font-weight:700;color:var(--deep)}.faq p{color:var(--muted);margin:.7rem 0 0}.cta{background:var(--deep);color:#fff;border-radius:32px;padding:clamp(2rem,5vw,4rem);display:grid;grid-template-columns:1fr auto;gap:2rem;align-items:center}.cta h2{color:#fff}.cta p{color:color-mix(in srgb,#fff 74%,transparent);margin:0;max-width:42rem}.cta .btn.primary{background:#fff;color:var(--deep)}.fineprint{font-size:.78rem;color:var(--muted);margin-top:1rem}.site-footer{padding:2rem clamp(1.25rem,5vw,5rem);display:flex;justify-content:space-between;gap:1rem;color:var(--muted);font-size:.82rem;border-top:1px solid var(--line)}
body.variant-b{--ink:#18231f;--muted:#607169;--paper:#f4f8f5;--surface:#fff;--line:#d8e4dc;--accent:#087f5b;--accent-ink:#fff;--accent-soft:#e1f5ec;--deep:#0b3026;--radius:18px;--shadow:0 22px 55px rgba(8,127,91,.15)}
body.variant-b h1{letter-spacing:-.055em}body.variant-b .card{border-width:2px;box-shadow:0 10px 26px rgba(8,127,91,.06)}body.variant-b .problem-card{background:linear-gradient(180deg,#fff,var(--accent-soft))}body.variant-b .hero{align-items:start}body.variant-b .product-visual{margin-top:1rem}
body.variant-c{--ink:#20201d;--muted:#737067;--paper:#f6f3ec;--surface:#fffdf8;--line:#e3dccf;--accent:#8b6f35;--accent-ink:#fff;--accent-soft:#f0e7d2;--deep:#26271f;--radius:6px;--shadow:0 28px 70px rgba(38,39,31,.12)}
body.variant-c .site-header{position:static;background:var(--paper)}body.variant-c .hero{grid-template-columns:1fr;max-width:980px;text-align:center;padding-top:5rem}body.variant-c .lead{margin-left:auto;margin-right:auto}body.variant-c .hero-actions,.proof-list{justify-content:center}body.variant-c .product-visual{max-width:900px;margin:auto;text-align:left}body.variant-c .btn,body.variant-c .header-cta{border-radius:2px}body.variant-c .card,body.variant-c .step,body.variant-c .visual-frame{border-radius:8px}body.variant-c .section h2{font-weight:500}body.variant-c .cta{border-radius:8px}
@media (max-width:900px){.nav{display:none}.hero,.split,.cta{grid-template-columns:1fr}.cards,.steps{grid-template-columns:1fr 1fr}.feature{grid-template-columns:1fr;gap:.35rem}.panel-row{grid-template-columns:1fr}}
@media (max-width:620px){.cards,.steps,.metric-grid{grid-template-columns:1fr}.hero{padding-top:3rem}h1{font-size:2.35rem}.header-cta{display:none}.cta{padding:2rem}.site-footer{flex-direction:column}}
'''

TEMPLATE = '''<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>@@TITLE@@ | レブスト LP案</title>
<meta name="description" content="レブスト（Revenue Stream）のLP候補モック。掲載前の方向性確認用です。">
<style>@@CSS@@</style>
</head>
<body class="@@VARIANT@@">
<a class="skip" href="#main">本文へ移動</a>
<div class="draft-note">LP案@@NUM@@（方向性確認用モック）— 公開前に本文・CTA・問い合わせ先を確定します</div>
<header class="site-header">
  <a class="brand" href="#top" aria-label="レブスト">@@LOGO@@<span>レブスト</span></a>
  <nav class="nav" aria-label="ページ内リンク">
    <a href="#problems">課題</a><a href="#features">機能</a><a href="#flow">導入の流れ</a>@@FAQ_NAV@@
  </nav>
  <a class="header-cta" href="#contact">導入相談</a>
</header>
<main id="main">
@@HERO@@
@@BODY@@
</main>
<footer class="site-footer"><span>© アコモス（正式表記は公開前に確定）</span><span>レブスト（Revenue Stream）LP候補モック</span></footer>
</body>
</html>
'''

def hero(eyebrow, title, lead, primary, secondary, points, secondary_href='#features'):
    pts = ''.join(f'<li>{p}</li>' for p in points)
    return f'''<section class="hero" id="top">
  <div class="hero-copy">
    <p class="eyebrow">{eyebrow}</p>
    <h1>{title}</h1>
    <p class="lead">{lead}</p>
    <div class="hero-actions"><a class="btn primary" href="#contact">{primary}</a><a class="btn secondary" href="{secondary_href}">{secondary}</a></div>
    <ul class="proof-list">{pts}</ul>
  </div>
  <div class="product-visual" id="preview" aria-label="レブストの画面イメージ">
    <div class="visual-frame">
      <div class="browser-bar"><span></span><span></span><span></span></div>
      <div class="dashboard">
        <div class="dash-head"><div class="dash-title">今月の収益状況</div><div class="dash-date">画面イメージ</div></div>
        <div class="metric-grid">
          <div class="metric"><small>室料売上</small><strong>¥18.2M</strong></div>
          <div class="metric"><small>稼働率</small><strong>76%</strong></div>
          <div class="metric"><small>ADR</small><strong>¥24,800</strong></div>
        </div>
        <div class="panel-row">
          <div class="panel"><h3>予約の入り方</h3><div class="bars"><span class="bar"></span><span class="bar"></span><span class="bar"></span><span class="bar"></span><span class="bar"></span><span class="bar"></span></div></div>
          <div class="panel"><h3>推奨料金ランク</h3><div class="rank"><div class="rank-row"><span>12/18 スタンダード</span><span class="rank-pill">C</span></div><div class="rank-row"><span>12/19 ツイン</span><span class="rank-pill">B</span></div><div class="rank-row"><span>12/20 スイート</span><span class="rank-pill">D</span></div></div></div>
        </div>
        <div class="caption">数値は画面構成を示す仮の値です</div>
      </div>
    </div>
  </div>
</section>'''

def problems(title, lead, cards, cls=''):
    body=''.join(f'<article class="card problem-card"><span class="number">{i}</span><h3>{h}</h3><p>{p}</p></article>' for i,(h,p) in enumerate(cards,1))
    return f'''<section class="section{cls}" id="problems"><div class="section-inner"><p class="section-kicker">Problems</p><h2>{title}</h2><p class="section-lead">{lead}</p><div class="cards">{body}</div></div></section>'''

def features(intro, rows):
    body=''.join(f'<div class="feature"><strong>{h}</strong><p>{p}</p></div>' for h,p in rows)
    return f'''<section class="section" id="features"><p class="section-kicker">Features</p><h2>収益管理に必要な材料と提案を、ひとつの画面に</h2><p class="section-lead">{intro}</p><div class="feature-list">{body}</div></section>'''

def flow(title, steps):
    body=''.join(f'<article class="step"><h3>{h}</h3><p>{p}</p></article>' for h,p in steps)
    return f'''<section class="section alt" id="flow"><div class="section-inner"><p class="section-kicker">Flow</p><h2>{title}</h2><div class="steps">{body}</div></div></section>'''

def principles(title, lead, items, note):
    lis=''.join(f'<li>{x}</li>' for x in items)
    return f'''<section class="section"><div class="split"><div><p class="section-kicker">Operation</p><h2>{title}</h2><p class="section-lead">{lead}</p><ul class="check-list">{lis}</ul></div><div class="card"><h3>公開前に確定する掲載情報</h3><p>{note}</p><p class="fineprint">このモックには、効果・精度・削減率の数値、架空の導入実績、架空のお客様の声を入れていません。</p></div></div></section>'''

def faq(rows):
    body=''.join(f'<details><summary>{q}</summary><p>{a}</p></details>' for q,a in rows)
    return f'''<section class="section alt" id="faq"><div class="section-inner"><p class="section-kicker">FAQ</p><h2>よくある質問</h2><div class="faq">{body}</div></div></section>'''

def cta(title, text, button):
    return f'''<section class="section" id="contact"><div class="cta"><div><p class="section-kicker">Contact</p><h2>{title}</h2><p>{text}</p></div><span class="btn primary" role="button" aria-disabled="true">{button}</span></div><p class="fineprint">※ 問い合わせ先は未設定です。公開前に正式なフォームまたはメールアドレスを入れて、このボタンをリンクにします。</p></section>'''

common_features = [
    ('ダッシュボード', '室料売上・販売室数・ADR・稼働率・RevPARなどのKPIと、予算や前年との進捗を確認できます。'),
    ('価格提案', '需要レベル、予約の入り方、競合、イベントなどを材料に、日別・部屋タイプ別の推奨料金ランクを示します。価格は人が確認して承認します。'),
    ('競合価格の比較', '自館と競合ホテルの人数別価格、満室、価格差を日別に比較できます。'),
    ('分析とレポート', 'ブッキングカーブ、チャネル別・部屋タイプ別・利用人数別の分析、月次レポートで振り返りに使えます。'),
    ('AI解説とチャット', '集計値の背景をAIが日本語で整理し、画面のデータを材料に質問へ答えます。'),
]
common_flow = [
    ('データを取り込む', '予約明細・日次実績・OTB・競合価格などを、CSVまたは連携PCから取り込みます。'),
    ('状況を把握する', '予算との差、予約の入り方、競合との差、外部要因を同じ画面で確認します。'),
    ('提案を確認する', '推奨料金ランクと根拠を見て、ホテル側が承認・調整します。'),
    ('販売へ反映する', '承認した価格を販売側へ反映し、結果を翌日以降の分析に戻します。'),
]
common_faq = [
    ('価格は自動で変わりますか。', '自動で販売価格を書き換える仕組みではありません。推奨ランクと根拠を確認し、人が承認して反映する運用を前提にしています。'),
    ('既存のPMSやサイトコントローラーに対応していますか。', '連携方法は導入時に確認します。現在はCSV取り込みと連携PCからの送信に対応しています。'),
    ('AIの提案だけで判断しますか。', 'AIは判断材料の整理と提案を行います。最終判断はホテルの担当者が行います。'),
]

candidates = [
    {
        'num':'01','file':'01-trust-dashboard.html','variant':'variant-a','title':'信頼とデータ重視',
        'hero':hero('HOTEL REVENUE MANAGEMENT','価格判断を、<br>データで<br>迷わない。','レブストは、予約・実績・競合・外部要因を1つの画面に集め、AIが根拠を示しながら価格ランクを提案するホテル収益管理システムです。','導入相談をする','機能を見る',['テナントごとのデータ管理','監査ログ','価格は承認制']),
        'body':problems('価格判断が、属人的な作業になっていませんか。','レブストは、判断に必要な情報を集め、なぜその提案になったかを見せることで、日々の価格検討を引き継げる形にします。',[
            ('情報が分かれている','予約、実績、競合、イベント、販促の状況を複数の画面や表で確認している。'),
            ('比較に時間がかかる','人数や部屋タイプごとの価格差を見るだけで、朝の判断時間がなくなる。'),
            ('理由が残らない','なぜその価格にしたかが残らず、翌年や他の担当者に引き継げない。')], ' alt')
          + features('実データを見せ、提案の根拠を示し、最終判断は人が行う。レブストの基本形です。', common_features)
          + flow('導入から毎日の利用まで', common_flow)
          + principles('運用の透明性を重視した設計','顧客ごとのデータを分け、操作と閲覧の記録を残すことを重視しています。',['テナントごとのデータ分離','操作・閲覧の監査ログ','パスワード方針とMFAへの対応','AI提案は承認制'],'公開時には、料金、問い合わせ先、導入実績、利用規約・プライバシーポリシーへの導線を正式な情報へ差し替えます。')
          + faq(common_faq)
          + cta('価格判断の進め方を、一緒に整理しませんか。','現在のデータ連携方法や日々の価格決定の流れを確認しながら、導入イメージをご案内します。','導入相談をする')
    },
    {
        'num':'02','file':'02-problem-solving.html','variant':'variant-b','title':'課題解決・導線重視',
        'hero':hero('FOR REVENUE TEAMS','価格検討の<br>情報を、<br>ひとつの画面に。','表計算、予約システム、競合サイトを行き来する確認作業を整理。今日見るべき数値、競合の動き、推奨料金ランクをまとめて確認できます。','無料相談を予約','できることを見る',['予約・実績・競合を集約','AI解説','分析レポート']),
        'body':problems('朝の価格確認に、何本もの画面を開いていませんか。','レブストは「見る」「比べる」「決める」「振り返る」を1つの流れにそろえます。',[
            ('確認が追いつかない','予約の入り方、在庫、競合、イベントの確認が毎日の負担になる。'),
            ('比較人数でズレる','1名・2名・4名以上で競合との差が違うのに、単一価格で比べてしまう。'),
            ('振り返りが後回しになる','日々の判断に追われ、チャネルや部屋タイプ別の改善点が見えない。')])
          + features('まず課題を減らす構成。導入後すぐ使う画面と、毎朝の判断導線を前面に出します。', common_features)
          + cta('まず、現在の確認作業を15分で整理します','使っているPMS・サイトコントローラー・表計算シートを伺い、どこまでレブストで集約できるかを確認します。','無料相談を予約')
          + flow('短く始めて、毎日使う', common_flow)
          + principles('導入後の運用を重視','価格を自動で書き換えるのではなく、ホテルが根拠を見て判断する運用を支援します。',['推奨の根拠を画面に表示','価格は人が承認','データが古いときは画面上で警告','取り込み失敗を通知'],'公開時には「無料相談」の予約方法を確定します。トライアル期間や返金条件は、正式な提供条件が決まってから記載します。')
          + faq(common_faq)
    },
    {
        'num':'03','file':'03-premium-simple.html','variant':'variant-c','title':'高級感・簡潔重視',
        'hero':hero('REVENUE, CLEARLY','収益管理を、<br>毎日の確かな判断に。','レブストは、予約・実績・競合の変化を静かに整え、次に見るべき価格を示すホテル収益管理システムです。','話を聞く','画面を見る',['落ち着いた画面','根拠のある提案','日本語UI'], '#preview'),
        'body':features('多くを語るより、毎日使えることを示す構成。高級宿・小規模チームにも違和感のない簡潔な見せ方です。', common_features)
          + problems('複雑な収益管理を、静かな画面に','数字を並べるだけでなく、判断の順番を整えます。',[
            ('見る','今日の予算との差、予約の入り方、競合との差を確認する。'),
            ('考える','推奨料金ランクと、その根拠を比較する。'),
            ('決める','ホテルが承認し、結果を翌日以降の分析に戻す。')], ' alt')
          + flow('毎日の流れ', common_flow)
          + principles('信頼感を前面に出す情報設計','効果を約束する数値ではなく、画面で確認できることと運用の考え方を示します。',['実測の無い効果数値を出さない','架空の導入事例を出さない','AI提案を自動適用と見せない','画面イメージは仮の値と明記'],'公開時には、ブランドガイドライン確定後の写真・ロゴ使用ルールに合わせて余白とタイポグラフィを調整します。')
          + cta('静かに、しかし確かに。価格判断を整える。','まずは現在の運用とデータ連携方法を伺い、導入の進め方をご案内します。','話を聞く')
    },
]

for c in candidates:
    html = (TEMPLATE
        .replace('@@CSS@@', CSS)
        .replace('@@LOGO@@', LOGO)
        .replace('@@NUM@@', c['num'])
        .replace('@@VARIANT@@', c['variant'])
        .replace('@@TITLE@@', c['title'])
        .replace('@@FAQ_NAV@@', '<a href="#faq">FAQ</a>' if 'id="faq"' in c['body'] else '')
        .replace('@@HERO@@', c['hero'])
        .replace('@@BODY@@', c['body']))
    (OUT / c['file']).write_text(html, encoding='utf-8')

readme = '''# LP候補モック（#14）

レブスト（Revenue Stream）のLP方向性を比較するための静的HTMLモックです。公開用の完成稿ではなく、方向性を選ぶための叩き台です。

| 案 | ファイル | 方向性 | 向いている場合 |
|---|---|---|---|
| 01 | `01-trust-dashboard.html` | 信頼とデータ重視。ダッシュボード・監査ログ・承認制を前面に出す | 経営層や収益管理担当に、堅実なB2B SaaSとして見せたい |
| 02 | `02-problem-solving.html` | 課題解決と相談導線を重視。日々の確認作業の負担から入る | まず問い合わせを増やしたい、導入前の整理から提案したい |
| 03 | `03-premium-simple.html` | 高級感と簡潔さを重視。文章を少なくし、余白と画面印象で見せる | 高級宿や小規模チームに、静かで使いやすい印象を持たせたい |

## 掲載ルール

- 効果・精度・削減率などの数値は、実測や根拠が確認できるまで書かない
- 架空の導入実績・お客様の声を書かない
- 価格の自動調整や自動反映に読める表現にしない（推奨は人が承認する）
- 画面イメージ内の数値は仮の値と明記する
- 問い合わせ先、料金、利用規約、プライバシーポリシーは公開前に正式なものへ差し替える

## 見方

各HTMLは外部リソースを使わない単体ファイルです。ブラウザで直接開いて確認できます。
選ぶ案が決まったら、文言・CTA・お問い合わせ先を確定し、必要なら Next.js 側へ正式実装します。
'''
(OUT / 'README.md').write_text(readme, encoding='utf-8')
print('generated')
