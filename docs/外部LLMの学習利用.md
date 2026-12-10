# 外部 LLM の学習利用（Opt-out）の根拠

要件書 I-1 で「外部 LLM の学習利用は Opt-out」と約束した。クラウドチェックの AI リスクシートでは、
「個人情報や秘密情報を AI に入力しない」（No.2）、「匿名化・ハッシュ化する」（No.3）に ○ と答えた。
この文書は、その約束を満たしている根拠と、満たすために守ることをまとめる（はいむるぶし導入計画 §5・§2.3）。

**2026-12-09 に各社の公開ページを読んで書いた。** 利用条件は変わるので、契約の更新時と年1回（脆弱性診断と同じ時期）に読み直し、
日付と結果をこの文書の末尾に足す。

## 1. どこで外部 LLM を使っているか

| 使い道 | サービス | 送るもの | 送らないもの |
|---|---|---|---|
| AI 解説・価格の提案・外部需要のコメント・分析のインサイト（日次ジョブ） | Anthropic の Claude API（`ANTHROPIC_API_KEY`） | ホテル名・地域、日別・月別の集計（稼働率・ADR・予約室数・予算）、競合価格の代表値、天気・イベント | 予約明細の行。そもそも DB に氏名・住所・電話番号・メールの項目が無い（`Reservation` は日付・室数・人数・金額・チャネルなど） |
| AI チャット（画面右下） | 同上 | 上の集計と、利用者が入力した質問 | — 利用者が質問に個人情報を書けば送られる（§3） |
| 外部要因エージェント（週1回） | 同上（Web 検索つき） | ホテルの地域・種別。検索結果のページ | ホテルの実績・予約 |
| 取得 PC での TAP・SC の画面操作（12/9〜） | OpenAI の Codex（PC USE） | 画面の画像・操作の指示 | 導入計画 §2.3 のとおり、明細の画面は開かない方針。守れないなら AI リスクシートの回答を直す |

## 2. 各社の条件（2026-12-09 に確認）

### 2.1 Anthropic（Claude API）— 約束を満たす

- 商用規約（Commercial Terms、2025-06-17 発効）の B. Customer Content:
  「Anthropic may not train models on Customer Content from Services.」。Customer Content は入力と出力の両方
  — https://www.anthropic.com/legal/commercial-terms
- プライバシーセンター（2026-08-18 時点）: API を含む商用製品の入力・出力は、既定で学習に使わない。
  例外はフィードバック（評価ボタン・バグ報告）を送ったときと、利用者が明示的に許したとき
  — https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training
  - レブストは API だけを使い、フィードバックを送る経路が無いので、この例外には当たらない
- 保持（2026-07-01 時点）: API の入力・出力は受け取ってから30日以内に消す。
  例外は、利用規約（Usage Policy）違反の疑いで自動の検知に掛かったとき（入力・出力を最大2年）、法令への対応、ゼロ保持などの個別契約
  — https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data
- 処理は Data Processing Addendum（DPA）に従う（商用規約が参照している）

**結論**: 規約で学習に使わないことが決まっていて、Opt-out の操作も要らない。保持は30日（例外あり）。

### 2.2 OpenAI（Codex）— 契約の選び方で変わる

- 業務向け（ChatGPT Business・Enterprise・Edu）と API: 既定で学習に使わない
  — https://openai.com/business-data/ 、https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance
  - 例外: 保持の設定を変えていない一部の API 利用者は、安全のための分類器・評価に使われることがある（同じヘルプ記事）
- **個人向け（Free・Go・Plus・Pro）**: 学習に使うことがある。Codex を個人の ChatGPT アカウントで使うと、
  そのアカウントの学習の設定が Codex の作業にも効く（同じヘルプ記事）
  - 止めるには ChatGPT の「設定 > データ コントロール >『すべての人のためにモデルを改善する』」を切るか、
    Privacy Portal（privacy.openai.com）で「Do not train on my content」を選ぶ
  - それでも、評価ボタン（👍👎）を押すと、その会話全体が学習に使われることがある
- Codex のサインインは2通り: ChatGPT のアカウント（プランの範囲で使う）か、API キー（従量課金）
  — https://learn.chatgpt.com/codex/auth
  - ChatGPT でサインインすると、そのワークスペース（Enterprise など）の保持の設定に従う。API キーなら API の組織の保持・データ共有の設定に従う
  - Codex 専用のページには、学習に使うかどうかの記載が無い。上の業務向けの既定が Codex にも効くと読んでいる（明記ではない）

**結論**: **取得 PC の Codex は、API キーか ChatGPT Business 以上で使う。個人のアカウントでは使わない。**
個人のアカウントしか無い場合は、Opt-out を設定し、評価ボタンを押さない運用にする（ただし約束の根拠としては弱い）。

## 3. 約束を守るために守ること

1. Claude API は API キー（商用規約）だけで使う。claude.ai などの個人向け製品に業務のデータを入れない
2. Codex は API キーか ChatGPT Business 以上のワークスペースで使う。取得 PC の Codex の設定（サインインの方法・ワークスペース名）を記録に残す
   （導入計画 §2.3「Codex の権限を文書にしておく」と一緒に）
3. API の組織で、学習への協力（データ共有）を有効にしない。OpenAI の API ダッシュボードの「明示的な opt-in」を入れない
4. AI チャットの入力欄の下に、「外部の AI サービスに送られる（学習には使われない）」「個人情報は入力しない」と出している（2026-12-09 に足した）
5. 取得 PC で、氏名が写る画面を AI に見せない（導入計画 §2.3）

## 4. 決めること

- **Codex の契約**: API キー（従量）か ChatGPT Business・Enterprise（席課金）か。どちらでも学習に使わない条件は満たす。
  PC 1台の自動実行なら API キーが合う（Codex の料金ページも、共有の環境での自動化には API キーを勧めている）
- 保持の短縮（ゼロ保持）が要るか。両社とも条件を満たす組織だけが申し込める。今の約束（学習に使わない）には要らない

## 5. 読み直しの記録

| 日付 | 読んだ人 | 結果 |
|---|---|---|
| 2026-12-09 | 開発（Claude Code） | 上のとおり。Anthropic は規約で学習なし。OpenAI は業務向け・API なら既定で学習なし、個人向けは設定次第 |
