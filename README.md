# ホテル収益管理システム (Hotel Revenue Management System)

AIを活用したホテルの収益管理・価格最適化システムです。需要予測、競合分析、動的価格設定機能を提供します。

## 📋 目次

- [プロジェクト概要](#プロジェクト概要)
- [デモサイト](#デモサイト)
- [主な機能](#主な機能)
- [アーキテクチャ](#アーキテクチャ)
- [前提条件](#前提条件)
- [セットアップ](#セットアップ)
- [開発](#開発)
- [ビルド](#ビルド)
- [Docker](#docker)
- [デプロイ](#デプロイ)
- [API エンドポイント](#api-エンドポイント)
- [プロジェクト構造](#プロジェクト構造)
- [トラブルシューティング](#トラブルシューティング)

## プロジェクト概要

このプロジェクトは、ホテルの収益を最大化するためのAI分析システムです。リアルタイムの需要予測、競合ホテルとの価格比較、動的な価格最適化を実現します。

## デモサイト

**https://a-ihotel-frontend.vercel.app** （`main` へのマージで自動更新）

運営から個別に発行されたトライアル ID とパスワードでログインします。共通アカウントの認証情報は公開しません。

- フロントエンドだけを Vercel に置き、バックエンドにはつないでいない。画面のデータはすべてサンプルで、上部に「デモモードで表示しています」と出る
  （デモモードの仕組みは `frontend/lib/api/client.ts` と `frontend/lib/api/demo-data.ts`）
- アラートの確認済み・解決済みと画面表示設定は画面上で反映されるが、再読み込みで元に戻る。ほかの保存と PDF/Excel 出力は
  「デモ表示中のため保存できません」等と表示される
- Vercel の設定: プロジェクト `a-ihotel-frontend`（Root Directory は `frontend`）に `NEXT_PUBLIC_DEMO_MODE=true` を **Config** 型で設定し、
  `BACKEND_URL` は設定しない。`NEXT_PUBLIC_` で始まる変数は Secret 型だとビルドに渡らない。値を変えたら再デプロイが必要
- `hotel-price.vercel.app` はログイン機能を入れる前の旧モックで、最新のコードではない
- 運営の管理画面（テナント管理・トライアル管理）は、配布用の上記 URL では使えない（運営アカウントでログインできず、ログイン画面にも出ない）。
  運営用には **別の Vercel プロジェクト**（同じリポジトリ・Root Directory `frontend`）を作り、`NEXT_PUBLIC_DEMO_MODE=true` に加えて
  `NEXT_PUBLIC_DEMO_ADMIN_CONSOLE=true`（Config 型）を設定する。その URL でだけ運営としてログインできる。運営 ID はサーバー専用の `DEMO_ADMIN_EMAIL` に設定する。
  管理者では、どちらの URL でも IP 制限を試せる

運営IDに別のパスワードを追加で許可する必要がある場合は、運営用プロジェクトの `DEMO_ADMIN_EXTRA_PASSWORD_HASH` に scrypt ハッシュを Sensitive で設定して再デプロイする。この設定は既存のパスワード・署名鍵・再設定状態・追加運営アカウントを変更しない。追加分を無効化するときはこの環境変数だけを削除して再デプロイする（既存ログインには影響しない）。平文パスワードは設定・記録しない。

### デモ運営アカウントの追加（既存アカウントを維持）

- 運営用プロジェクトだけに `DEMO_OPERATOR_INVITES` を Sensitive で設定する。値は `{email, tokenHash, expiresAt}` の配列。招待は暗号学的乱数32バイトのhex、`tokenHash` はそのSHA-256、`expiresAt` はISO日時（7日後など）を指定する。既存設定があれば消さずに追加する
- 招待URLは運営用の `/operator-setup#<emailを小文字化したSHA-256>.<招待トークン>`。トークンをログ・公開ページ・リポジトリに記載しない。本人にだけ安全に渡す。URLフラグメントは画面で読み取り後すぐ消去する
- 本人が10文字以上の英大文字・英小文字・数字を含むパスワードを設定すると、独立した `demo:operator:<emailのSHA-256>` にハッシュと署名鍵を保存する。同じIDが登録済みなら上書きせず拒否する。招待は期限付きで一度だけ有効
- 追加運営も同じ運営URLでログインし、トライアル管理を利用できる。配布用では登録・運営ログインとも拒否する
- `DEMO_ADMIN_EMAIL`、`DEMO_ADMIN_PASSWORD_RESET_HASH`、`demo:admin`、既存署名鍵、発行済みトライアルは追加時に変更しない。既存運営アカウントとセッションはそのまま使える

### デモのトライアル ID を配る（共有保存）

運営用 URL で発行したトライアルの ID を、配布用 URL や相手の端末でも使えるようにするには、無料の Upstash Redis を共有保存としてつなぐ。
バックエンドや DB は要らない（`frontend/app/api/demo/` のルートが Vercel 上で動く）。

1. Vercel の Storage（Marketplace）で **Upstash Redis** を Free プランで作り、配布用と運営用の **両方の** プロジェクトに接続する
   （`KV_REST_API_URL` / `KV_REST_API_TOKEN` が自動で入る）。接続したら両方を再デプロイする
2. 運営用 URL に `DEMO_ADMIN_EMAIL` に設定した ID と **10文字以上の好きなパスワード** でログインする。最初のログインのパスワードが運営のパスワードとして登録される
   （ハッシュだけを保存。忘れた場合は運用担当者による再設定が必要。`demo:admin` は削除せず、運営用プロジェクトの `DEMO_ADMIN_PASSWORD_RESET_HASH` に新しいパスワードの scrypt ハッシュ（`s1$saltHex$hashHex`）を Sensitive で設定して再デプロイする。設定後は新しいパスワードだけを受け付け、最初の成功時に原子的に置換する。一度適用した設定は再適用しない。運営用の `adminSigningKey` だけを更新し、`signingKey` と発行済みトライアルは維持する）
3. `/operations` の「トライアル管理」で発行・延長・停止・パスワード再発行・削除する。全体管理者は代理店を登録し、トライアルと顧客台帳の担当を割り当てられる。代理店は自社担当の範囲だけを操作できる。欄に「○○販売店に30日のIDを発行」
   「△△ホテルを2週間延長」「○○販売店を停止」のように文章で書いても操作できる（決まった言い回しの読み取りで、実行前に内容を確認する。AI の API は使わない）
4. 発行時に表示される個別 URL とパスワードを相手に渡す。個別 URL は `?trial=...` で渡し先を識別し、ID の入力は不要。ログインするとサンプルデータの画面と残り日数が出て、期限切れ・停止・再発行・削除のあとは
   ログインできなくなる（開き直したときに確認する）

- 運営用プロジェクトにサーバー専用の `DEMO_PUBLIC_URL`（配布用プロジェクトの HTTPS URL）と `DEMO_TRIAL_CREDENTIALS_KEY`（暗号学的乱数32バイトを64桁のhexにした秘密鍵）を Production / Preview に設定する。暗号化鍵は Sensitive とし、ログ・ソース・公開環境変数に含めない。鍵を変更・削除すると以前の暗号文を復号できなくなるため、継続して保持する
- ローカルで共有保存フローを検証するには `pnpm --filter @hotel-revenue-system/e2e exec playwright test --config playwright.demo.config.ts`（保存先はテスト専用のメモリ。実際のRedisには接続しない）
- 発行画面では名前・お客様/販売店様・期間・メモを指定する。IDとパスワードは自動発行。運営の一覧にある「ログイン情報」で個別URL・ID・パスワードを再確認できる
- トライアルのパスワードは認証用ハッシュと AES-256-GCM の暗号文を共有保存する。再表示APIは運営用URL＋運営Cookieが必須で、一覧や未認証レスポンスには秘密を含めずキャッシュもしない。運営自身のパスワードは引き続きハッシュのみ
- 旧トライアルのパスワードは復元できない。個別URLと既存パスワードはそのまま使える。運営が明示的にパスワードを再発行した後から再表示できる（自動的な変更はしない）
- ログインの失敗が続いたアクセス元は15分止める
- 共有保存をつながない場合は、トライアルの操作はブラウザのタブの中だけで再現する（`frontend/lib/api/demo-admin.ts`。タブを閉じると元に戻り、
  発行した ID は同じタブでだけ使える）。共有保存なしの運営ログインと、固定の共通パスワードによるデモログインは利用できない
- 実際に保存される環境をバックエンドと DB で立ち上げるときは、運営アカウントを `job create-platform-admin`、デモデータを `job seed-demo` で作る
  （開発用の `platform@example.com / Admin1234` は公開環境に入れない）

## 主な機能

### 📊 ダッシュボード
- KPI進捗状況の可視化
- ADR（平均室料）推移分析
- 稼働率・RevPARのモニタリング
- 前年比比較

### 💰 ダイナミックプライシング
- AI需要予測に基づく価格最適化
- リアルタイム価格調整
- セグメント別価格設定
- 価格変更履歴の追跡

### 📈 日別分析
- **日別パフォーマンス分析**: 日次データの詳細分析
- **ブッキングカーブグラフ**: 予約状況の時系列可視化
- **曜日別パフォーマンス分析**: 曜日ごとの傾向分析
- **競合ホテルとの価格比較分析**:
  - ✅ **複数人数の同時比較**: 1名／2名／3名以上（実データの1〜3名価格 `price1P`/`price2P`/`price3P`）から複数選択可能
  - ✅ **複数ホテルの同時比較**: 登録済み競合ホテルを同時に表示
  - ✅ **日別価格推移グラフ**: 選択した組み合わせをすべて可視化
  - ✅ **価格差の可視化**: 各組み合わせごとの価格差をバーチャートで表示
  - ✅ **曜日別競合価格比較テーブル**: 複数ホテルを横並びで比較

### 🔍 各種分析
- セグメント別クロス分析
- 需要予測分析
- 市場トレンド分析

### 📄 レポート
- 月次レポートの PDF / Excel 出力（レポートタブからダウンロード。PDF は日本語フォント同梱）
- 定期配信・カスタムレポートは未実装（画面にはサンプル表示の注記あり）

### 🎯 キャンペーン管理
- キャンペーン参画データ管理
- キャンペーン効果分析
- OTA連携管理（OTA販促・アカウントの管理は実装済み。PMS/サイトコントローラーとの自動連携と価格の書き戻しは未実装）

## アーキテクチャ

このプロジェクトは **monorepo** 構成で、以下のワークスペースで構成されています：

```
root/
├── frontend/          # Next.js 15 アプリケーション (ポート: 3000)
├── backend/           # Express + TypeScript API サーバー (ポート: 3001)
├── shared/            # 共通型定義・ユーティリティ
└── docker/            # Docker 設定ファイル
```

### 技術スタック

**Frontend:**
- **Next.js 15** (App Router)
- **React 19**
- **TypeScript**
- **Tailwind CSS 4**
- **shadcn/ui** (UIコンポーネントライブラリ)
- **Recharts** (グラフ可視化)
- **Radix UI** (アクセシブルなUIプリミティブ)
- **Lucide React** (アイコン)

**Backend:**
- **Express.js** + **TypeScript**
- **Node.js 22 LTS**（`.nvmrc` 参照。20 以前はサポート終了のため非対応）
- **Prisma ORM** (`backend/prisma/schema.prisma`)
- **PostgreSQL 16**（マルチテナント構成、全モデルに `tenantId`）
- **JWT認証**（アクセストークン＋リフレッシュトークンローテーション、DBにはSHA-256ハッシュのみ保存）
- **Zod**（リクエストバリデーション）
- **CORS** (Cross-Origin Resource Sharing)
- **Helmet** (セキュリティヘッダー)
- **express-rate-limit** (レート制限、ログインエンドポイントは別途厳格な上限)
- **Vitest**（テスト）

**インフラ（本番は AWS で確定 — #21 D1-1。構築中 — #130）:**
- **Frontend**: 本番は AWS ECS on Fargate（`docker/frontend.Dockerfile`）。Vercel はデモとプレビュー専用
- **Backend**: AWS ECS on Fargate（`docker/backend.Dockerfile`）
- **Database**: Amazon RDS for PostgreSQL 16。`DATABASE_URL` 環境変数で接続するだけで、特定クラウドの SDK には依存しない
- **CI**: GitHub Actions（`.github/workflows/ci.yml`。type-check / test / build を必須ゲートとして実行）

**ツール:**
- **pnpm** (パッケージマネージャー)
- **pnpm workspaces** (monorepo管理)
- **Docker & Docker Compose** (ローカル開発用PostgreSQL、および本番用イメージビルド)
- **Concurrently** (並列実行)

> 補足: PMS/サイトコントローラーとの自動連携・価格の書き戻し・需要予測 ML は未実装。競合価格は楽天トラベルの公式 API と、じゃらんの確認済みの読み取りを実装済みで、Booking.com・Agoda は実ページでの確認が残る。
> Claude API による AI コメント生成とルールベースの需要予測 `rule-based-v6` は実装済み。実績は設定タブの CSV 取り込み（#82）や連携キーの受け口でも入る。日次バッチ（`job daily`）は実装済みで、スケジューラへの登録はデプロイ先で行う（「バッチ」節）。

## 前提条件

- **Node.js**: 22 LTS（`.nvmrc`）
- **pnpm**: 10（`package.json` の `packageManager` と同じ版。`corepack enable` で揃う）
- **Docker**: ローカルPostgreSQLの起動に使用（`docker/docker-compose.dev.yml`）

### pnpm のインストール

```bash
npm install -g pnpm
```

## セットアップ

### 1. リポジトリのクローン

```bash
git clone <repository-url>
cd hotel-revenue-system
```

### 2. 依存関係のインストール

```bash
# ルートディレクトリで実行
pnpm install
```

これにより、`frontend`、`backend`、`shared` のすべてのワークスペースの依存関係がインストールされます。

### 3. 環境変数の設定

#### Frontend

`frontend/.env.example` をコピーして `frontend/.env.local` を作成（既定のままなら不要）：

```env
# /api/* の中継先（サーバー専用。ブラウザには出ない）
BACKEND_URL=http://localhost:3001
```

#### Backend

`backend/.env.example` をコピーして `backend/.env` を作成：

```bash
cp backend/.env.example backend/.env
```

最低限、以下を設定する必要があります。

```env
NODE_ENV=development
PORT=3001
FRONTEND_URL=http://localhost:3000

# ローカル開発（下記手順4のdocker-compose.dev.ymlのPostgresに接続）
DATABASE_URL="postgresql://postgres:password@localhost:5432/hotel_revenue_db?schema=public"

# 必須。32文字未満、または未設定の場合は起動時に例外を投げて即座に停止する
# （backend/src/lib/auth.ts の requireJwtSecret）。以下のコマンドで生成する。
#   openssl rand -base64 64
JWT_SECRET="<openssl rand -base64 64 で生成した値に置き換える>"
```

### 4. データベースの起動・マイグレーション・シード投入

ローカル開発用の PostgreSQL コンテナを起動します（アプリ本体はコンテナ化せず、ホスト側で `pnpm dev` を使う想定）。

```bash
# PostgreSQL コンテナ起動
docker compose -f docker/docker-compose.dev.yml up -d

# マイグレーション適用
pnpm --filter backend db:migrate

# シードデータ投入（テナント・ホテル・料金ランク40段階・ユーザー等。ランクの上限は100段階）
pnpm --filter backend db:seed
```

シード投入後、以下のアカウントでログインできます（パスワードは全アカウント共通）。

| ロール | 表示名 | メールアドレス | パスワード |
| --- | --- | --- | --- |
| PLATFORM_ADMIN | 運営 | platform@example.com | Admin1234 |
| ADMIN | 管理者 | admin@demo-hotel.example.com | Admin1234 |
| MANAGER | マネージャー | manager@demo-hotel.example.com | Admin1234 |
| OPERATOR | オペレーター | operator@demo-hotel.example.com | Admin1234 |

**運営（PLATFORM_ADMIN）はサービス提供側のアカウント**で、`tenantId` を持たず唯一テナントを越えられます
（テナント作成・ホテルの払い出し・緊急サポート用）。顧客には渡しません。
**ADMIN はテナント管理者**であり、自テナント内では最上位ですが他テナントのデータには一切アクセスできません（#62）。

### 5. 開発サーバーの起動

```bash
# frontend と backend を同時に起動
pnpm dev

# または個別に起動
pnpm dev:frontend  # http://localhost:3000
pnpm dev:backend   # http://localhost:3001
```

- **Frontend**: http://localhost:3000
- **Backend**: http://localhost:3001

## 開発

### 利用可能なスクリプト

ルートディレクトリで実行可能なコマンド：

```bash
# 開発サーバー起動（両方）
pnpm dev

# 個別に起動
pnpm dev:frontend
pnpm dev:backend

# ビルド（すべて）
pnpm build
pnpm build:frontend
pnpm build:backend

# 型チェック
pnpm type-check

# リント
pnpm lint

# テスト（backendのVitestスイートを実行）
pnpm test

# クリーンアップ
pnpm clean
```

`backend/` 配下ではPrisma関連の追加スクリプトが利用できます（`pnpm --filter backend <script>`）。

```bash
pnpm --filter backend db:generate     # Prisma Clientの生成
pnpm --filter backend db:migrate      # 開発用マイグレーション作成・適用
pnpm --filter backend db:migrate:prod # 本番用マイグレーション適用（prisma migrate deploy）
pnpm --filter backend db:seed         # シードデータ投入
pnpm --filter backend db:studio       # Prisma Studio（DB GUI）起動
```

### テスト・CI

- backend: **Vitest** のユニットテストと、実 DB に対する supertest の統合テスト（`backend/src/integration/`。`DATABASE_URL` があるときだけ実行）。`pnpm --filter backend test`
- frontend: **Vitest + React Testing Library**。`pnpm --filter frontend test`
- E2E: **Playwright** のスモークテスト（`e2e/`。frontend・backend を起動し seed 済みの DB につないだ状態で `pnpm --filter @hotel-revenue-system/e2e test`）
- **GitHub Actions**（`.github/workflows/ci.yml`）が `main` へのpushおよび全PRに対して以下を必須ゲートとして実行します。
  - **verify**: 依存関係インストール（`--frozen-lockfile`）→ Prisma Client生成 → 全ワークスペースの型チェック → backend/frontend の lint → frontend / backend のユニットテスト → 両ビルド → デモモードが無効であることの検証
  - **database**: PostgreSQL 16 サービス上で `prisma validate` → `migrate deploy` → スキーマドリフト検出（`migrate diff --exit-code`）→ seedを2回実行（冪等性）→ 統合テストを含むテスト（`REQUIRE_DB_TESTS=1` で DB 無しのスキップを失敗にする）
  - **e2e**: 両サーバーを起動して Playwright のスモークテスト
  - **audit**: `pnpm audit --prod --audit-level=high`
  - **docker**: backend / frontend の本番イメージビルドと、backend コンテナの起動確認（`migrate` → `/livez`・`/readyz` → `job daily`）
  - 実行時間を抑えるため、PR では一部を省く: 文書だけの PR では動かさない／下書き（draft）の PR では **e2e**・**docker**・デモ認証を動かさない／**docker** はイメージに関わるファイル（`scripts/ci-needs-docker.mjs`）を変えた PR だけで動かす。`main` への push では、ci.yml のジョブをすべて動かす。作業中は下書きにし、マージの前に「Ready for review」にして全部通す
- タグ（`v*`）を push すると **Release images**（`.github/workflows/release.yml`）が GHCR にイメージを push する。リリース手順は `docs/運用手順書.md`

### プロジェクト構造の詳細

#### Frontend (`frontend/`)

```
frontend/
├── app/                    # Next.js App Router ページ
│   ├── layout.tsx         # ルートレイアウト
│   ├── page.tsx           # ホームページ（認証状態に応じてログイン画面/本体を出し分け）
│   └── globals.css        # グローバルスタイル
├── components/            # React コンポーネント
│   ├── tabs/              # タブコンポーネント
│   │   ├── dashboard-tab.tsx      # ダッシュボード
│   │   ├── pricing-tab.tsx        # ダイナミックプライシング
│   │   ├── daily-analysis-tab.tsx # 日別分析（1〜3名価格の競合比較・複数ホテル対応）
│   │   ├── analysis-tab.tsx       # 各種分析
│   │   ├── reports-tab.tsx        # レポート
│   │   └── ai-summary-tab.tsx     # AIサマリー
│   │   └── settings-tab.tsx       # 設定
│   ├── ui/                # shadcn/ui コンポーネント
│   ├── auth-provider.tsx  # 認証コンテキスト（トークン管理・自動リフレッシュ）
│   ├── login-form.tsx     # ログインフォーム
│   ├── campaign-participation-manager.tsx
│   ├── chat-interface.tsx
│   ├── main-layout.tsx
│   └── ...
├── hooks/                 # カスタムフック
│   ├── use-mobile.ts
│   └── use-toast.ts
├── lib/                   # フロントエンド専用ユーティリティ
│   ├── utils.ts
│   └── api.ts             # バックエンドAPIクライアント（トークン保存・自動リフレッシュ）
└── public/                # 静的ファイル
```

#### Backend (`backend/`)

```
backend/
├── prisma/
│   ├── schema.prisma      # DBスキーマ（Tenant最上位のマルチテナント構成）
│   ├── migrations/        # マイグレーション履歴
│   └── seed.ts            # 冪等なシードスクリプト
└── src/
    ├── app.ts             # Express の設定・ルート登録（統合テストからも import する）
    ├── index.ts           # エントリーポイント（app を listen し、終了時に DB を切断する）
    ├── routes/            # エンドポイント定義
    │   ├── auth.ts
    │   ├── hotels.ts
    │   ├── dashboard.ts
    │   ├── pricing.ts
    │   ├── daily.ts
    │   ├── analysis.ts
    │   └── settings.ts
    ├── controllers/       # リクエスト/レスポンス処理
    │   ├── authController.ts
    │   ├── hotelsController.ts
    │   ├── dashboardController.ts
    │   ├── pricingController.ts
    │   ├── dailyController.ts
    │   ├── analysisController.ts
    │   └── settingsController.ts
    ├── services/          # ビジネスロジック
    │   ├── authService.ts
    │   ├── hotelsService.ts
    │   ├── dashboardService.ts
    │   ├── pricingService.ts
    │   ├── dailyService.ts
    │   ├── analysisService.ts
    │   ├── settingsService.ts
    │   └── auditService.ts
    ├── lib/                # 認証・DB・バリデーション基盤
    │   ├── auth.ts         # JWT発行・検証（requireJwtSecret含む）
    │   ├── prisma.ts       # Prisma Clientシングルトン
    │   └── validators.ts   # Zodスキーマ
    ├── middlewares/       # ミドルウェア
    │   ├── auth.ts         # authenticate / requireRole / requireHotelAccess
    │   ├── validate.ts
    │   ├── errorHandler.ts
    │   └── notFoundHandler.ts
    └── utils/             # バックエンド専用ユーティリティ
        ├── logger.ts       # pino ロガー
        └── response.ts     # ApiResponse ヘルパー
```

#### Shared (`shared/`)

```
shared/
├── types/                 # 共通型定義
│   └── index.ts
├── utils/                 # 共通ユーティリティ関数
│   └── index.ts
├── pricing/               # 日別価格カレンダーのタイプ別の数値（backend の API と frontend のデモで共通）
│   └── index.ts
└── validation/            # zod の全体のチェックの共通設定（ifFieldsValid。backend の validators と frontend のフォームで共通）
    └── index.ts
```

backend が実行時に読み込むのは `pricing/` と `validation/` だけで、`pnpm --filter @hotel-revenue-system/shared build` で
`shared/dist/` に JS を出す（`pnpm --filter backend build` が先に実行する。`pnpm dev` の backend は `--conditions=development` でソースを直接読む）。
backend で新しい shared の実行時コードを使うときは、`shared/package.json` の `exports`・`shared/tsconfig.build.json` の `include`・
`backend/vitest.config.ts` の別名に足す。frontend は `@shared/*` の別名でソースを直接使う。

### 型定義の使用

**Frontend から:**

```typescript
import type { CampaignData, AnalysisSettings } from '@hotel-revenue-system/shared/types'
```

**Backend から:**

```typescript
import type { CampaignData, ApiResponse } from '@hotel-revenue-system/shared/types'
```

## ビルド

### 開発ビルド

```bash
# すべてのワークスペースをビルド
pnpm build

# 個別にビルド
pnpm build:frontend
pnpm build:backend
```

### 本番ビルド

```bash
# Frontend
cd frontend
pnpm build

# Backend
cd backend
pnpm build
```

## Docker

`docker/` には用途の異なる3つのファイルがあります。frontend/backend アプリ本体を1つの `docker-compose up` で起動する構成ではない点に注意してください。

| ファイル | 用途 |
| --- | --- |
| `docker/docker-compose.dev.yml` | **開発用**。PostgreSQL 16 コンテナのみを起動する（アプリ本体はホスト側で `pnpm dev` を使う） |
| `docker/backend.Dockerfile` | **本番用**。backend のマルチステージビルド。引数なしで API サーバー、`migrate` でマイグレーションだけ、`job daily` で日次ジョブを実行する。マイグレーションはリリース時に別ジョブで1回だけ流す（起動時の自動適用は `MIGRATE_ON_START=true` のときだけ。単一レプリカの検証環境向け）。手順は `docs/運用手順書.md` |
| `docker/frontend.Dockerfile` | **本番用**。frontend（Next.js）のマルチステージビルド |

### 開発用DB起動（推奨）

```bash
docker compose -f docker/docker-compose.dev.yml up -d
docker compose -f docker/docker-compose.dev.yml down
```

### 本番用イメージのビルド（ビルドコンテキストはリポジトリルート）

```bash
# Backend
docker build -f docker/backend.Dockerfile -t hotel-revenue-backend .

# Frontend
docker build -f docker/frontend.Dockerfile -t hotel-revenue-frontend .
```

本番イメージは `DATABASE_URL` / `JWT_SECRET` 等をデプロイ先の環境変数・シークレットマネージャーから注入する前提で、クラウド固有のSDKには依存しません（本番は AWS ECS on Fargate + RDS。シークレットは Secrets Manager からタスク定義で渡す）。

## デプロイ

> 本番リリースの前に確認すること（インフラ・設定・テナント周り・実データの前提）は、
> [`docs/改善計画.md` の「本番リリース準備」](docs/改善計画.md#本番リリース準備2026-09-26-棚卸し) にまとめている。

### Vercel (Frontend)

#### セットアップ手順

1. **Vercel ダッシュボードで設定**
   - Vercel のダッシュボード（https://vercel.com）にログイン
   - プロジェクトの設定（Settings）を開く
   - **General** セクションを開く
   - **Root Directory** を設定：
     - 「Edit」をクリック
     - 「Override」を選択
     - `frontend` と入力
     - 「Save」をクリック

2. **Build & Development Settings の確認**
   - **Framework Preset**: Next.js（自動検出されるはず）
   - **Build Command**: `pnpm --filter frontend build` または空欄（自動検出）
   - **Output Directory**: `.next` または空欄（自動検出）
   - **Install Command**: `pnpm install --frozen-lockfile` または空欄

3. **環境変数の設定**
   - Vercel ダッシュボードで環境変数を設定：
     ```
     BACKEND_URL=<your-backend-url>        # /api/* の中継先（サーバー側のみ。app/api/[...path]/route.ts が毎リクエスト読む）
     BACKEND_PROXY_SECRET=<backendと同じ乱数>  # backendを直接公開する構成では必須（R-2-3）
     NEXT_PUBLIC_DEMO_MODE=true           # クライアント向けデモ環境のときだけ。実運用では設定しない
     ```
   - `NEXT_PUBLIC_` で始まる変数はブラウザに公開される値なので、Type は **Config** にする（Secret 型ではビルドに渡らない）。
     ビルド時に埋め込まれるため、変更後は Redeploy が必要。`BACKEND_PROXY_SECRET` は `NEXT_PUBLIC_` を付けず、サーバー側だけの値にする
   - `TRUSTED_PROXY_HOPS` は Vercel 以外で動かすときに使う。`DATABASE_URL` や `JWT_SECRET` など
     バックエンドだけが使う変数はフロントエンドが読まないので、Vercel のプロジェクトに置かない

4. **デプロイ**
   - Git にプッシュすると自動デプロイされます
   - または、Vercel CLI を使用：
     ```bash
     vercel --prod
     ```

#### vercel.json の設定

`frontend/vercel.json` は以下のようになっています（Vercel は Root Directory 側の設定を読む）：

```json
{
  "buildCommand": "cd .. && pnpm --filter frontend build",
  "installCommand": "cd .. && pnpm install --frozen-lockfile",
  "outputDirectory": ".next",
  "regions": ["hnd1"]
}
```

Root Directory を `frontend` にしているため、コマンドは `cd ..` でリポジトリルートに戻ってから pnpm workspace として実行します。

**重要**: Vercel のダッシュボードで **Root Directory** を `frontend` に設定する必要があります。`vercel.json` だけでは Root Directory を設定できません（Vercel の制限）。


### Backend（コンテナ）

Backend は `docker/backend.Dockerfile` のイメージを **AWS ECS on Fargate** にデプロイします（構築中 — #130）。DB は **Amazon RDS for PostgreSQL** を `DATABASE_URL` で指定します。アプリはクラウド固有の SDK に依存しないので、ローカルの Docker でも同じイメージが動きます。

環境変数の設定例：

```env
NODE_ENV=production
PORT=3001
FRONTEND_URL=https://your-frontend-domain.com
DATABASE_URL="postgresql://USER:PASSWORD@<managed-postgres-host>:5432/hotel_revenue_db?schema=public&sslmode=require"
JWT_SECRET="<openssl rand -base64 64 で生成した値>"
# ブラウザからの API は frontend（Next.js）の /api/* 中継を必ず通る。
# 中継はクライアント IP を1つに解決して X-Forwarded-For に入れるので、backend は Next.js の1段だけを信頼する
TRUST_PROXY=1
# backend を直接公開する場合は、frontend と同じ 32文字以上の乱数を設定する（R-2-3）
BACKEND_PROXY_SECRET="<openssl rand -base64 48 で生成した値>"
```

#### クライアント IP の扱い（ログインのレート制限・監査ログ — #85）

| 構成 | frontend | backend |
|---|---|---|
| Vercel（frontend）＋ コンテナ（backend） | 設定不要（Vercel が設定した値を使う） | `TRUST_PROXY=1` |
| ロードバランサ／nginx → Next.js → backend | `TRUSTED_PROXY_HOPS=1`（前段の段数） | `TRUST_PROXY=1` |
| 本番（AWS）: CloudFront → ALB → Next.js（ECS）→ backend（ECS、Service Connect） | `TRUSTED_PROXY_HOPS=2`（CloudFront と ALB の2段） | `TRUST_PROXY=1`（stg で確かめる — 下の注） |

- Next.js をリバースプロキシなしで直接インターネットに公開しないでください。クライアントが送った `X-Forwarded-For` と区別できず、IP を偽装できます
- 前段のプロキシは `X-Forwarded-For` に接続元を**追記**（nginx なら `$proxy_add_x_forwarded_for`）または**上書き**してください
- backend を API 中継を通さずに直接公開する場合は、その前段の段数を `TRUST_PROXY` に指定します
- backend がインターネットから直接叩ける構成では、frontend/backend に同じ `BACKEND_PROXY_SECRET` を設定してください。人の API は中継の秘密ヘッダーが無いと 404 になり、直接の呼び出し側が `X-Forwarded-For` を偽装してログイン制限や監査ログを歪めるのを抑えられます。連携キー受け口 `/api/v1/integrations/*` は取得 PC、運営計測の受け口 `/api/v1/operations-usage/*` は運営用 Next.js が直接呼ぶため対象外です
- AWS（#139）: ALB は CloudFront からの通信だけを受けるようにしてください（CloudFront を飛ばして ALB に直接来ると、段数が足りず IP は記録されません）。
  backend の前の Service Connect（Envoy）が `X-Forwarded-For` に frontend の IP を足す場合は、backend の `req.ip` が frontend の IP になります。
  stg でログインし、監査ログの IP が自分の IP になっているかを確かめ、frontend の IP になっていたら `TRUST_PROXY=2` にします

## API エンドポイント

すべての API は `/api/v1/` プレフィックスを使用し、`/login` と `/refresh` を除き **JWTアクセストークン（`Authorization: Bearer <token>`）による認証が必須**です（`backend/src/middlewares/auth.ts`）。加えて `hotelId` を伴うエンドポイントは `requireHotelAccess` によりテナント・ホテル単位のアクセス制御が適用されます。

成功時のレスポンスは `{ success: true, data, message?, meta? }`、失敗時は `{ success: false, error: string, errors?: [{ field, message }] }` の形式で統一されています（`backend/src/utils/response.ts`, `backend/src/middlewares/errorHandler.ts`）。

### Auth (`backend/src/routes/auth.ts`)

- `POST /api/v1/auth/login` - ログイン（JWTアクセストークン・リフレッシュトークン発行。専用のレート制限あり）
- `POST /api/v1/auth/refresh` - リフレッシュトークンによるアクセストークン再発行（ローテーション）
- `POST /api/v1/auth/register` - ユーザー登録（**ADMIN / MANAGER**。作成先テナントは常に作成者のテナント。運営ロールを付与できるのは運営のみ）。
  `password` を省略すると招待になり、一時パスワードを発行して初回ログインで変更させる。メール送信（`MAIL_DRIVER=smtp`）が有効なら本人にメールで届け、
  無効・失敗ならレスポンスの `invitation.temporaryPassword` で作成者に1回だけ返す（#89）
- `POST /api/v1/auth/logout` - ログアウト（該当リフレッシュトークンを無効化）
- `POST /api/v1/auth/logout-all` - 全セッションログアウト
- `GET /api/v1/auth/me` - ログイン中ユーザー情報取得
- `PUT /api/v1/auth/password` - 本人のパスワード変更（現在のパスワード必須。ほかの端末は失効し、この端末には新しいトークンを返す — #89）

パスワードは、登録・変更・初期パスワードとも **10文字以上で、英大文字・英小文字・数字・記号をそれぞれ1文字以上**含める
（クラウドチェック 22-5 の回答「英数記号」に合わせる。方針は `shared/validation` の `PASSWORD_MIN_LENGTH`・`PASSWORD_CHAR_RULES` — #142）。
ログインは長さや文字の種類を確かめないので、条件を満たさない登録済みのパスワード（seed のアカウントなど）も、次に変えるまでそのまま使える。seed を流し直すと、デモのアカウントは Admin1234・期限切れでない・履歴なしの状態に戻る。

パスワードの有効期限は最後の変更から **90日**（`PASSWORD_MAX_AGE_DAYS`。22-5「3か月ごとに更新」）。過ぎるとログインはできるが変更待ちになり、
監査ログに `PASSWORD_EXPIRED` を残す。ログインしたまま期限を過ぎた人も、次のリクエストから変更を求める。
seed を流し直すと、seed のアカウントの期限は数え直す。

パスワードの履歴は **直近3世代**（今のパスワードを含む。`PASSWORD_HISTORY_GENERATIONS`）。今と直前2回のパスワードには変えられない
（`PasswordHistory` にハッシュだけ残す）。管理者が発行した一時パスワードは世代に数えず、発行の前のパスワードは履歴に入る。

一時パスワードの変更待ち・期限切れ（`mustChangePassword`）のユーザーは、パスワード変更・`me`・ログアウト以外が 403 になる。
無効化・降格・テナントの契約停止は、発行済みのアクセストークンにも次のリクエストから反映される（#78）。
連続5回のログイン失敗でアカウントを15分ロックする。

### Hotels (`backend/src/routes/hotels.ts`)

- `GET /api/v1/hotels` - ホテル一覧取得（**運営は全件**、ADMIN を含むそれ以外は自テナントのみ）
- `GET /api/v1/hotels/:id` - ホテル詳細取得（自テナントのホテル or 運営のみ）
- `GET /api/v1/hotels/:id/setup-status` - 初期設定の進み具合（必須項目ごとの完了・未完了と理由 — #13）
- `POST /api/v1/hotels` - ホテル作成（**ADMIN以上**。テナントは作成者のトークンから導出。`tenantId` を指定できるのは運営のみ）
- `PUT /api/v1/hotels/:id` - ホテル更新（**ADMIN以上**。自テナントのホテルのみ）
- `DELETE /api/v1/hotels/:id` - ホテル削除（**ADMIN以上**。自テナントのホテルのみ）

### Dashboard (`backend/src/routes/dashboard.ts`)

- `GET /api/v1/dashboard/kpi` - 月別KPI取得（`hotelId`, `year`, `month`）
- `GET /api/v1/dashboard/kpi/comparison` - 月初/日付比較（`hotelId`, `year`, `month`, `baseDate`）
- `GET /api/v1/dashboard/alerts` - アラート一覧（`hotelId`）
- `GET /api/v1/dashboard/ai-summary` - AIサマリー取得（`hotelId`, `section`）
- `PATCH /api/v1/dashboard/alerts/:id` - アラートの状態遷移（ACKNOWLEDGEDはOPERATORも可、RESOLVEDは**MANAGER以上**）
- `POST /api/v1/dashboard/kpi/snapshot` - 当日時点のKPIスナップショット生成（**MANAGER以上**。月初比較の元データ）
- `GET /api/v1/dashboard/inventory` - 在庫表（`hotelId`, `start`, `days`=1〜31（既定14）, `compareDays`=1〜90（既定7）。予約明細から
- `GET /api/v1/dashboard/channel-growth` - 伸び率の高いサイト（`hotelId`, `days`=1〜31（既定7）。予約明細の予約日で直近 days 日とその前の days 日の室泊数をチャネルごとに比べる）
- `POST /api/v1/chat` - AI チャット（`hotelId`, `messages`（最後は質問・20件まで）, `context`（任意。開いている画面 `tab` と `year`・`month`）。`ANTHROPIC_API_KEY` が無ければ 503、45秒で打ち切って 504、混雑は 503）
  タイプ別の残室・比較時点からの増減・故障部屋・個人/団体の予約・団体種別ごとの wash 想定 — P1-1・P1-3・P1-4）

### Pricing (`backend/src/routes/pricing.ts`)

- `GET /api/v1/pricing/calendar` - 日別価格カレンダー（`hotelId`, `year`, `month`, 任意で `roomTypeId`）。日割り予算・オンハンド（今の予約室数）・想定売上・日のタイプ（平日A型など）と優先モデル・その推移を含む（2026-10）。`roomTypeId` を渡すとそのタイプの数値（予算は null。2026-10-24）
- `GET /api/v1/pricing/day-insight` - 日のAI分析（`hotelId`, `date`）。日のタイプと履歴、型の一覧と典型カーブ、同じタイプの日5日、この日のイベント（2026-10 b03）
- `GET /api/v1/pricing/day-simulation` - 日単位のシミュレーション（`hotelId`, `date`, 任意で `rank`）。AI の推奨と優先モデル3つ・手動ランクの稼働・売上・REV-Per を価格弾力性モデルで試算（2026-10 b01）
- `GET /api/v1/pricing/strategy` - 価格戦略の重み付け取得（`hotelId`）
- `PUT /api/v1/pricing/strategy` - 価格戦略の更新（**MANAGER以上**）。重みは3つ揃えて送る（合計100%必須）か、送らない。
  推奨の調整（比較人数・競合との価格差・ランクの下限/上限・1回の変動幅・ヒステリシス — #17）と、日のタイプで重みをずらすか（`dayModelAdjust`）・価格弾力性（`priceElasticity`）は送った項目だけが変わる
- `GET /api/v1/pricing/locks` / `POST /api/v1/pricing/locks` / `DELETE /api/v1/pricing/locks/:id` - 推奨を固定する期間（変更は **MANAGER以上** — #17）
- `GET /api/v1/pricing/simulation` - 月間着地シミュレーション取得（`hotelId`, `year`, `month`）
- `POST /api/v1/pricing/recompute` - ルールベース需要予測の再計算（**MANAGER以上**）
- `POST /api/v1/pricing/simulation/recompute` - 月間着地シミュレーションの再計算（**MANAGER以上**）

### Events（イベント・外部要因） (`backend/src/routes/events.ts`)

- `GET /api/v1/events` - イベント一覧（`hotelId`, `startDate`, `endDate`）
- `POST /api/v1/events` - イベント登録（OPERATORも可 — F-DP-07）
- `PUT /api/v1/events/:id` - イベント更新（**MANAGER以上**）
- `DELETE /api/v1/events/:id` - イベント削除（**MANAGER以上**）
- `POST /api/v1/events/import` - 規定フォーム（CSV）の取り込み（**MANAGER以上**、500行まで、`dryRun` 対応。同じ名前・同じ開始日は上書き — 2026-10）

### New hotels（周辺の新規ホテル — 外部需要動向） (`backend/src/routes/newHotels.ts`)

- `GET /api/v1/new-hotels` - 一覧（`hotelId`）
- `POST /api/v1/new-hotels` / `PUT /api/v1/new-hotels/:id` / `DELETE /api/v1/new-hotels/:id` - 登録・更新・削除（**MANAGER以上**、監査ログ）
- `POST /api/v1/new-hotels/import` - 規定フォーム（CSV）の取り込み（**MANAGER以上**、500行まで、`dryRun` 対応。同じ名前・同じ開業日は上書き）

### Reports (`backend/src/routes/reports.ts`)

- `GET /api/v1/reports/monthly` - 月次レポート出力（`hotelId`, `year`, `month`, `format=pdf|excel`）。PDFは日本語フォント同梱
- `GET /api/v1/reports/period` - 期間レポート（四半期・年次・カスタム。`hotelId`, `fromYear`, `fromMonth`, `months`=1〜24, `format`, `kind`）。
  月別サマリーと合計（ADR・稼働率・RevPAR は合計から出し直す）、Excel は日別明細も

### Daily（日別分析） (`backend/src/routes/daily.ts`)

- `GET /api/v1/daily/booking-curve` - ブッキングカーブ取得（`hotelId`, `date`）。前年同曜日の参考カーブ・日割り予算・AI の予測・結果を含む（2026-10）
- `GET /api/v1/daily/competitor-prices` - 競合価格取得（`hotelId`, `startDate`, `endDate`。1〜3名価格）

### Analysis（各種分析） (`backend/src/routes/analysis.ts`)

- `GET /api/v1/analysis/monthly` - 年間の月次推移取得（`hotelId`, `year`）
- `GET /api/v1/analysis/competitor` - 競合分析取得（`hotelId`, `startDate`, `endDate`）
- `GET /api/v1/analysis/reviews` - 口コミ評価点取得（`hotelId`。CSV/API で取り込んだ月ごとの観測値。自動収集は未実装）
- `GET /api/v1/analysis/channels` / `GET /api/v1/analysis/room-types` - チャネル別・部屋タイプ別（`hotelId`, `year`, `month`。構成比・稼働率・前年同月比 — 2026-10 c分析02）
- `GET /api/v1/analysis/day-of-week` / `GET /api/v1/analysis/day-type` - 曜日別・日のタイプ別パフォーマンス（`hotelId`, `year`, `month`。前月以前は実績、当月以降は実績＋予約。前年同曜日と対象日つき — 2026-10 c分析01）
- `GET /api/v1/analysis/daily-performance` - 日別パフォーマンス（`hotelId`, `year`, `month`。実績・予約実数（結果の出ていない日の今の予約室数）と日割り予算・AI の予測・前年同曜日 — 2026-10）
- `GET /api/v1/analysis/segment-curves` - チャネル別・部屋タイプ別の区分ごとの月の予約の積み上がり（`hotelId`, `year`, `month`, `by=channel|roomType`。予約明細から）
- `GET /api/v1/analysis/segment-cross` - セグメント別クロス分析（`hotelId`, 期間（366日まで）, 軸（チャネル・地域・個人/団体・部屋タイプ・タイプ区分・Market・Source）, `scope`, `cancelled`, `includeRoomType`。予約明細から）
- `GET /api/v1/preferences/analysis` / `PUT /api/v1/preferences/analysis` - クロス分析の設定（本人の分。全ロール）
- `GET /api/v1/analysis/month-pace` - 月の予約の積み上がり（`hotelId`, `year`, `month`。月の各宿泊日の N日前の予約室数の合計を 180日前→結果 で返し、予算・AI の予測・前年同曜日と比べる — 2026-10）

### Users (`backend/src/routes/users.ts`)

- `GET /api/v1/users` - 自テナントのユーザー一覧（**ADMIN / MANAGER**。運営以外はテナントを越えられない。ホテルに所属する利用者には自ホテルのユーザーだけを返す — #79）

ユーザー管理（一覧・更新・一時パスワード・登録）は、ホテルに所属する利用者（`hotelId` あり）の場合は自ホテルのユーザーに限る。
他ホテルのユーザーとテナント全体を見るユーザーは存在しない扱い（404）で、他ホテルへの登録は 403（#79）。
- `PUT /api/v1/users/:id` - ユーザーの氏名・ロール・有効/無効を更新（**自テナントのADMIN / MANAGER**。運営ロールの付与は運営のみ。自分自身の無効化・ロール変更は不可）
- `POST /api/v1/users/:id/reset-password` - 一時パスワードの発行（**自テナントのADMIN / MANAGER**。MANAGER は ADMIN を対象にできない。メール送信が有効なら本人にメールで届け、届けられなかったときだけレスポンスで1回だけ返す — #89）

### Audit logs (`backend/src/routes/auditLogs.ts`)

- `GET /api/v1/audit-logs` - 監査ログ（**ADMIN以上**。`hotelId` のテナント内、`action`・`from`・`to` で絞り込み、`cursor` で続きを取得 — #89）

### Imports（実績の取り込み） (`backend/src/routes/imports.ts`)

- `POST /api/v1/imports/daily-data` - 日次実績の一括取り込み（**MANAGER以上**、1,000行まで、`dryRun` 対応。1行でも不正なら何も書き込まない — #82）
- `POST /api/v1/imports/daily-room-data` - 部屋タイプ別の日次実績の一括取り込み（**MANAGER以上**、1,000行まで、`dryRun` 対応。新規行は販売室数または室料売上が必須。料金などの任意項目は送らなければ既存値を残し、`null` で消す — R-4-4）
- `POST /api/v1/imports/ota-channel-data` - チャネル別の日次実績の一括取り込み（**MANAGER以上**、5,000行まで、`dryRun` 対応。新規行は販売室数または室料売上が必須。任意項目は送らなければ既存値を残し、`null` で消す — R-4-4）
- `POST /api/v1/imports/competitor-prices` - 競合価格の一括取り込み（**MANAGER以上**、5,000行まで。同じ競合・同じ日は人数ごとの最安値にまとめる — #9）。
  自前の取得（クローラ）もこの API に書き込む。代表値が10%以上動いた日・新たに満室になった日があれば、競合ごとにアラートを作る（#9 段階C）
- `POST /api/v1/imports/otb` - その時点の予約積上室数（OTB）の取り込み（**MANAGER以上**、1,000行まで — #24 E2）。
  提供側が毎日自動で呼ぶ（運営のアカウントでも実行できる）
- `POST /api/v1/imports/review-scores` - 口コミ評価点の一括取り込み（**MANAGER以上**、1,000行まで。取得日は月ごとの観測値として月初にそろえ、同じ月・取得元の評価点は上書き — R-4-4）
- `POST /api/v1/imports/reservations` - 予約明細から過去の予約の推移を作る取り込み（**MANAGER以上**。予約番号で更新。部屋タイプ・個人/団体・団体コード・COMP/ハウスユース・ノーショー・地域）。
  `batch` を付けた分割送信は全部そろってから1回の取り込みとして確定する（手動CSVは本文サイズに合わせて自動で分ける — P0-5）

### Integrations（取得 PC の受け口 — 連携キーで認証） (`backend/src/routes/integrations.ts`)

人のログインではなく、設定タブで発行した連携キー（1ホテル・取り込みだけ — #141）で呼ぶ。本文は 10MB まで。1回ごとに受信の記録に残る。

- `GET /api/v1/integrations/status` - 鍵と回線の確認。画面で取り直しを頼まれた OTA（`otaRefreshRequests`）も返す
- `POST /api/v1/integrations/imports/reservations` - 予約明細（予約番号で更新。部屋タイプ・個人/団体・団体コード・COMP/ハウスユース・ノーショー・地域。`batch` を付けた分割送信は全部そろってから1回の取り込みとして確定。`batch` では0件＝対象範囲に予約無しを送れる）
- `POST /api/v1/integrations/imports/otb` - その時点の予約室数（`roomsBooked: null` は「データ無し」として書かない — P2-3）
- `POST /api/v1/integrations/imports/daily-data` - 日次実績
-- `POST /api/v1/integrations/imports/daily-room-data` - 部屋タイプ別の日次実績（新規行は販売室数または室料売上が必須。料金ランク・人数別料金も送れる）
-- `POST /api/v1/integrations/imports/ota-channel-data` - チャネル別の日次実績（新規行は販売室数または室料売上が必須。チャネルは販売チャネルのマスタのコードまたは表示名）
-- `POST /api/v1/integrations/imports/review-scores` - 口コミ評価点（人の取り込みと同じ形。自動収集そのものではない）
- `POST /api/v1/integrations/imports/room-closures` - PMS の故障部屋（`replaceFrom`〜`replaceTo` で送らなかった PMS 由来の登録は消す）
- `POST /api/v1/integrations/imports/groups` - PMS の団体（団体コードで更新）
- `POST /api/v1/integrations/imports/ota-promotions` - OTA 販促（チャネル＋販促番号で更新）と OTA ごとの取得の結果（成功・失敗・パスワードの期限）
- `POST /api/v1/integrations/runs` - 取得 PC の実行の報告（成功・失敗・中断）

### Platform（運営専用） (`backend/src/routes/platform.ts`)

- `GET /api/v1/platform/tenants` - テナント一覧（有効なホテル数・ユーザー数つき）
- `POST /api/v1/platform/tenants` - テナント作成
- `PUT /api/v1/platform/tenants/:id` - 名称変更・契約停止／再開（停止すると所属ユーザーは即時に使えなくなる）
- 最初の管理者は `POST /api/v1/auth/register` に `tenantId` を指定して作る（`tenantId` を指定できるのは運営のみ — #81）
- `POST /api/v1/platform/tenants/:id/disable-ip-restriction` - IP 制限で締め出されたテナントの復旧（制限だけを無効にし、許可リストは残す — #12）
- トライアル（デモ）アカウント — 販売店・営業先ホテルに期限つきで渡す。1件ごとに専用のテナントとデモデータ入りのホテルを作る。
  期限を過ぎると所属ユーザーはログイン・API 利用ができなくなり（利用中でも次のリクエストから 401）、期限から30日で日次バッチが削除する
  - `GET /api/v1/platform/trials` - 一覧（期限・状態・残り日数・ログイン ID・最終ログイン）
  - `POST /api/v1/platform/trials` - 発行（`name`, `kind`: `DEALER`=販売店 / `PROSPECT_HOTEL`=営業先ホテル, `days`: 1〜90・既定30, `note`, `loginEmail`: 省略時は `trial-xxxxxxxx@TRIAL_LOGIN_DOMAIN`）。パスワードはレスポンスで1回だけ返す
  - `PUT /api/v1/platform/trials/:id` - 名前・メモの変更、停止／再開（`isActive`）、期限の延長（`extendDays`。期限切れなら今日から数える。今日から90日まで）
  - `POST /api/v1/platform/trials/:id/reset-password` - パスワードの再発行
  - `DELETE /api/v1/platform/trials/:id` - 削除（デモデータごと）
  - 通常のテナント一覧（`/platform/tenants`）には出ない。操作は監査ログに `entity: Trial` で残る（テナントを削除しても消えない）

### Settings (`backend/src/routes/settings.ts`)

- `GET /api/v1/settings/price-ranks` - 料金ランク一覧取得（`hotelId`。最大100段階 — `shared/validation` の `MAX_PRICE_RANKS`）
- `POST /api/v1/settings/price-ranks` - 料金ランク作成（**MANAGER以上**）
- `PUT /api/v1/settings/price-ranks/:id` - 料金ランク更新（**MANAGER以上**）
- `DELETE /api/v1/settings/price-ranks/:id` - 料金ランク削除（**MANAGER以上**、論理削除）
- `PUT /api/v1/settings/hotel/:id` - ホテル設定更新（週末定義・販売開始（宿泊日の何日前 `saleOpenDaysBefore` — 2026-10 b04）等。**MANAGER以上**）
- `GET /api/v1/settings/budgets` - 月次予算の取得（`hotelId`, `year`。12か月分を返す）
- `PUT /api/v1/settings/budgets` - 月次予算の年単位一括更新（**MANAGER以上**）
- `GET /api/v1/settings/competitors` - 競合ホテル一覧（`hotelId`）
- `GET /api/v1/settings/ip-restriction` - IP 制限の設定と、呼び出した本人のアクセス元 IP（**ADMIN**。自テナント — #12）
- `PUT /api/v1/settings/ip-restriction` - IP 制限の保存（**ADMIN**・監査対象。`enabled`, `entries: [{cidr, label}]`（50件まで）。
  有効にするとき、自分のアクセス元が許可リストに無ければ 400（締め出し防止）。許可リスト外からはログイン・API・トークン更新がすべて 403）
- `GET /api/v1/settings/competitors/fetch-status` - 競合価格の取得状況（`hotelId`。取得元ごとの最後の取得・最後の成功・連続失敗の回数 — #9 段階C）
- `POST /api/v1/settings/competitors` - 競合ホテル登録（**MANAGER以上**、1ホテルあたり最大5件）
- `PUT /api/v1/settings/competitors/:id` - 競合ホテル更新（**MANAGER以上**）
- `DELETE /api/v1/settings/competitors/:id` - 競合ホテル削除（**MANAGER以上**、論理削除）
- `GET /api/v1/settings/room-types` - 部屋タイプ一覧（`hotelId`）
- `POST /api/v1/settings/room-types` - 部屋タイプ登録（**MANAGER以上**。コードは大文字に揃え、削除済みの同じコードは復活）
- `PUT /api/v1/settings/room-types/:id` - 部屋タイプ更新（**MANAGER以上**）
- `DELETE /api/v1/settings/room-types/:id` - 部屋タイプ削除（**MANAGER以上**、論理削除）
- `GET|POST /api/v1/settings/room-closures`・`PUT|DELETE /api/v1/settings/room-closures/:id` - 販売停止（故障・改装・休館 — P1-3。変更は **MANAGER以上**。PMS から取り込んだものは画面で直さない）
- `GET /api/v1/settings/day-classes?hotelId=&from=&to=`・`PUT /api/v1/settings/day-classes` - 休前日・休日の指定（P1-12・A-22）。
  日の区分は曜日（`Hotel.weekendDays`）と祝日・特日から自動で決め、自動で分からない日だけ日付ごとに `HOLIDAY_EVE`（休前日）・`HOLIDAY`（休日）・
  `WEEKDAY`（平日）を指定する（`dayClass: null` で自動に戻す。指定は **MANAGER以上**）。日のタイプの区分・連休の並び・予測の週末補正・
  料金カレンダーの曜日欄（`specialDay`・`dayClass`）に効く。予測は次の日次バッチ（または予測の再計算）から変わる
- `GET|POST /api/v1/settings/groups`・`PUT|DELETE /api/v1/settings/groups/:id` - 団体（ブロック室数・種別・代理店・確度・wash 率と、団体コードで照合した実予約 — P1-4。変更は **MANAGER以上**）
- `GET|POST /api/v1/settings/sales-channels`・`PUT|DELETE /api/v1/settings/sales-channels/:id` - 販売チャネルのマスタ（区分・手数料率。チャネル別分析のネット ADR — P1-5）
- `GET|POST /api/v1/settings/ota-promotions`・`PUT|DELETE /api/v1/settings/ota-promotions/:id` - OTA 販促（c分析06。前年の参加つき。OTA から取り込んだものは画面で直さない）
- `GET|PUT /api/v1/settings/ota-accounts`・`DELETE /api/v1/settings/ota-accounts/:id` - OTA のアカウント（施設ID・パスワードの期限。パスワードそのものは持たない）
- `POST /api/v1/settings/ota-accounts/:id/refresh` - 取得 PC への取り直しの依頼（**MANAGER以上**。`GET /integrations/status` の `otaRefreshRequests` で渡る）

### バッチ（スケジューラから実行）

- `pnpm --filter backend job:daily`（本番コンテナは `docker run <image> job daily`）— 有効な全ホテルに対して
  次を順に実行する（冪等。同じ日に何度実行してもよい — #83）
  0. データの古さの確認（予約の取り込みが2日以上前・日次実績が3日以上前の分までなら、ダッシュボードにアラート。届けば自動で消える — P2-1）
  1. 需要予測の再計算（今日から90日）
  2. 着地シミュレーションの更新（当月＋先 `DAILY_JOB_MONTHS_AHEAD` か月、既定3）
  3. 当月の KPI スナップショット（月初比較・日付比較の比較元）
  4. アラートの自動生成と解決（着地予測が予算の95%未満 → Level 4、90%未満 → Level 5、14日以内の高需要日 → Level 4。閾値は #19 の確定までの暫定値）
  5. 期限切れリフレッシュトークンの削除
- 1ホテルでも失敗すると**終了コード 1** で終わる。スケジューラ側で失敗として通知すること
- `pnpm --filter backend job:competitor-prices`（本番コンテナは `job competitor-prices`）— 競合価格の定期取得と変動の監視（#9 段階B・C）。
  登録済みの取得元（`services/competitorRates/sources.ts`）を、設定タブで URL を登録した競合に対して呼び、
  取得元ごとの観測値と代表値を保存する。代表値が10%以上動いた日（60日先まで）・新たに満室になった日があれば、競合ごとにアラートを作る
  （14日以内の変化は Level 4 でダッシュボードに出る）。
  登録済みの取得元は**楽天トラベル（公式の空室検索 API。`RAKUTEN_APPLICATION_ID` を設定したときだけ）**。ほかのサイトは CSV で取り込む。
  監視のため1日4回（JST 3:00・9:00・15:00・21:00 目安）実行する。取得元が1つでも失敗すると終了コード 1、同じ取得元の2回連続の失敗は「連続失敗」とログに出す。
  取得状況は設定タブの「競合価格の取得状況」で見られる
- `pnpm --filter backend job:integration-recompute`（本番コンテナは `job integration-recompute`）— 確定した予約スナップショットを使って、予測・着地・KPI・アラートを再計算する。
  `ANTHROPIC_API_KEY` があるときはAIコメントも作り直す。予約スナップショット連携を使う環境では1〜5分間隔で実行する。1施設でも失敗すると終了コード 1 で、次回に再試行する
- `pnpm --filter backend job:integration-watch`（本番コンテナは `job integration-watch`）— 連携キーの受け口（`/api/v1/integrations/*` — #141）の監視。
  連携キーのあるホテルに `INTEGRATION_STALE_HOURS`（既定30）時間データが届いていなければ、ダッシュボードのアラート（Level 5）と
  運用担当への通知（`INTEGRATION_ALERT_EMAILS`・`INTEGRATION_ALERT_WEBHOOK_URL`）を出す。止まっている間の通知は最初の1回だけ。1時間ごとに実行する。
  受信の記録は設定タブの「受信の記録」で見られ、日次バッチが `INTEGRATION_RUN_RETENTION_DAYS`（既定400）日より古いものを消す

各ジョブを決めた頻度で実行する。本番（AWS）は EventBridge Scheduler から起動する。どのスケジューラでも同じイメージで動く。設定例:

```yaml
# Kubernetes CronJob（JST 5:00 = UTC 20:00）
apiVersion: batch/v1
kind: CronJob
metadata: { name: hotel-revenue-daily }
spec:
  schedule: "0 20 * * *"
  concurrencyPolicy: Forbid
  jobTemplate:
    spec:
      backoffLimit: 1
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: daily
              image: <backend-image>
              args: ["job", "daily"]
              envFrom: [{ secretRef: { name: hotel-revenue-backend } }]
```

```sh
# 本番（AWS）: ECS のタスク定義の command に ["job", "daily"] を指定し、EventBridge Scheduler で起動する（#136）
# integration-recompute は別のスケジュールで rate(5 minutes) など1〜5分間隔にする
# 単一サーバーの cron:
0 5 * * * docker run --rm --env-file /etc/hotel-revenue/backend.env <backend-image> job daily
*/5 * * * * docker run --rm --env-file /etc/hotel-revenue/backend.env <backend-image> job integration-recompute
```

### Health check（認証不要・`/api/v1`配下ではない）

- `GET /livez` - liveness（DB を見ない。コンテナの HEALTHCHECK 用）
- `GET /readyz` - readiness（DB疎通を含む。DB断時は503。ロードバランサ用）
- `GET /health` - `/readyz` と同じ（互換のため）
- `GET /api/health` - 同上（別名。レート制限の対象外）

### 未実装（Phase 4以降）

DGAP（Data Gatherer APp）はPMS・CMデータの取得と連携を担います。Windowsの設定、予約区分、ログオン監視は [DGAP運用手順](pc-agent/DGAP.md) を参照してください。料金の自動書き戻しは含みません。
楽天トラベルの公式 API・じゃらんの読み取り・Claude API による AI コメント自動生成は実装済みです（それぞれ必要なキー・設定があるときだけ動きます）。

日次バッチ（`job daily`）・実績の CSV 取り込み・レポートの PDF/Excel 出力も実装済みです（スケジューラへの登録はデプロイ先で行う）。
画面ごとの実装状況は `要件定義書.md` §6、未解消の所見と対応タスクは `docs/改善計画.md` を参照してください。

## トラブルシューティング

### TypeScript エラーが表示される場合

1. **TypeScript サーバーの再起動**
   - VS Code で `Cmd+Shift+P` (Mac) または `Ctrl+Shift+P` (Windows/Linux)
   - 「TypeScript: Restart TS Server」を選択

2. **ワークスペースの再読み込み**
   - `Cmd+Shift+P` / `Ctrl+Shift+P`
   - 「Developer: Reload Window」を選択

3. **node_modules の再インストール**
   ```bash
   rm -rf node_modules frontend/node_modules backend/node_modules shared/node_modules
   pnpm install
   ```

### モジュール解決エラー

#### `@/lib/utils` が見つからない

- `frontend/lib/utils.ts` が存在することを確認
- `frontend/tsconfig.json` の `paths` 設定を確認
- VS Code の TypeScript サーバーを再起動

#### `@shared/types` が見つからない

- `shared/types/index.ts` が存在することを確認
- `pnpm install` を実行してワークスペースの依存関係をインストール

### ポートが既に使用されている場合

`.env` ファイルでポート番号を変更してください：

**Frontend** (`frontend/.env.local`):
```env
PORT=3002  # デフォルトは 3000
```

**Backend** (`backend/.env`):
```env
PORT=3002  # デフォルトは 3001
```

### Vercel デプロイエラー

#### エラー: "No Next.js version detected"

**原因**: Vercel が `frontend/package.json` を見つけられていない

**解決策**:
1. Vercel ダッシュボードで Root Directory を `frontend` に設定
2. プロジェクトを再デプロイ


#### エラー: "Cannot install with frozen-lockfile"

**原因**: ロックファイルが古い

**解決策**: ロックファイルと `package.json` がずれています。ローカルで `pnpm install` を実行して `pnpm-lock.yaml` をコミットしてください（`--no-frozen-lockfile` で回避しない）。

#### エラー: "pnpm: command not found"

**原因**: Vercel が pnpm を認識していない

**解決策**:
1. Vercel のダッシュボードで **Package Manager** を `pnpm` に設定
2. または、プロジェクトのルートに `.npmrc` があることを確認

### ビルドエラー

```bash
# 型チェックを実行
pnpm type-check

# ビルドを実行
pnpm build
```

エラーの詳細を確認してください。

## 開発のヒント

### 新しいコンポーネントの追加

1. `frontend/components/` にコンポーネントファイルを作成
2. 必要に応じて `shared/types/` に型定義を追加
3. コンポーネントをインポートして使用

### 新しい API エンドポイントの追加

1. `backend/src/routes/` にルートファイルを作成
2. `backend/src/controllers/` にコントローラーを作成
3. `backend/src/services/` にサービスロジックを作成
4. `backend/src/app.ts` にルートを登録

### 共通型定義の追加

`shared/types/index.ts` に型定義を追加すると、frontend と backend の両方で使用できます（backend からは `import type` のみ）。
backend からも実行時に使う関数は、上の「Shared」の手順で `shared/` の build 対象に加えます。

### 日別分析機能の拡張

日別分析タブ（`daily-analysis-tab.tsx`）は以下の機能をサポートしています：

- **複数人数の同時比較**: チェックボックスで1名／2名／3名以上を選択可能
- **複数ホテルの同時比較**: 登録済みの競合ホテルを同時に選択可能
- **動的なグラフ表示**: 選択した組み合わせに応じてグラフが自動更新
- **価格データ**: 人数倍率による計算ではなく、`GET /api/v1/daily/competitor-prices` が返す実データ（1〜3名価格 `price1P`/`price2P`/`price3P`）をそのまま表示

## ライセンス

Private

## サポート

問題が発生した場合は、本 README の「セットアップ」「トラブルシューティング」節と以下を参照してください：

- `要件定義書.md` - 機能要件と実装状況
- `docs/改善計画.md` - 総点検の所見に基づく改善タスク一覧
- `docs/設計ドキュメントの保管場所.md` - 設計ドキュメントとクライアント合意記録の読み方
- `AGENTS.md` - 開発ルール（コーディングエージェント向け）

または、プロジェクトの Issue を作成してください。

### デモをリンクだけで共有する

共有保存を使う運営画面の「トライアルを発行」または一覧の「ログイン情報」に、
パスワード入力不要のデモ専用リンクが表示されます。リンクを知っている人は同じデモを利用できます。
期限はトライアルの有効期限（既定30日）です。停止・削除で利用を止められ、パスワード再発行で旧リンクも失効します。
期限延長後は「ログイン情報」から新しいリンクを共有してください（古いリンクの期限は延びません）。

リンクは署名付きで、トライアルIDだけではログインできません。専用URLでサーバーが署名を検証し、
デモ限定Cookieを発行して、署名を含まない画面URLへ転送します。表示用の保存データがなくても、
有効なCookieからログイン状態を復元します。従来のフラグメント形式も引き続き利用できます。
運営用ログインは従来どおり必要です。リンクから取得するセッションでは運営操作を許可しません。
実APIを使う非デモ環境では、このリンクによる認証は有効になりません。
