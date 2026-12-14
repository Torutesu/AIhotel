# AGENTS.md — コーディングエージェント向けガイド

AIレベニュー管理システム（ホテル収益管理SaaS）。pnpmモノレポ。
このファイルはコードから推測できない規約と必須ルールのみを記載する。機能仕様は `要件定義書.md`、セットアップ手順は `README.md`、
未解消の所見と対応タスクは `docs/改善計画.md` を参照（実装状況を書く前に必ず確認すること）。

## 構成とコマンド

- `frontend/` Next.js 15 (App Router) + shadcn/ui — 本番は AWS（ECS on Fargate）。Vercel はデモとプレビュー専用
- `backend/` Express + TypeScript + Prisma + PostgreSQL 16 — 本番は AWS（ECS on Fargate ＋ RDS）。アプリはコンテナとして作り、クラウド固有SDKに依存しない
- 本番のクラウドは **AWS（東京リージョン）で確定**（2026-12-08、#21 D1-1）。AWS 側の構築は #130（#134〜#140）で進行中で、まだ動いていない
- `shared/` 共通型定義（`@shared/types` / `@hotel-revenue-system/shared`）。backend が実行時に使う共通コード（`pricing/`・`validation/`）は
  `shared/dist/` に build して読み込む（`pnpm --filter backend build` が先に build する。足すときは README の「Shared」）

```bash
pnpm install                                        # 依存関係（ルートで実行）
docker compose -f docker/docker-compose.dev.yml up -d   # 開発用PostgreSQL
pnpm --filter backend db:generate                   # Prismaクライアント生成（type-checkの前提）
pnpm --filter backend db:migrate && pnpm --filter backend db:seed
pnpm dev                                            # frontend:3000 + backend:3001

# コミット前に必ず全部通すこと:
pnpm --filter './*' type-check && pnpm --filter './*' lint
pnpm --filter backend test && pnpm --filter frontend test   # backend の統合テストは DATABASE_URL があるときだけ走る
pnpm --filter backend build && pnpm --filter frontend build
# 画面の流れを変えたら E2E も: 両サーバーを起動して pnpm --filter @hotel-revenue-system/e2e test
```

デモログイン: `admin@demo-hotel.example.com` / `Admin1234`（MANAGER/OPERATORは manager@/operator@）。
運営（PLATFORM_ADMIN）は `platform@example.com` / `Admin1234`。seedアカウントは本番環境に投入しない

デモモード（バックエンド未接続時にサンプルデータを表示する機構）は **opt-in**。`NEXT_PUBLIC_DEMO_MODE=true` のときだけ有効で、
未設定なら常に実APIを使い、失敗時はエラー＋再試行を表示する。実運用環境では設定しない

## 必須ルール（例外なし）

**セキュリティ・テナント分離**（マルチテナントSaaS。違反は本番事故になる）:
- 新しいAPIルートには `authenticate` を必ず適用。公開可は `/auth/login`・`/auth/refresh`・ヘルスチェックのみ。
  例外は連携キーの受け口 `/api/v1/integrations/*`（#141）で、`authenticate` の代わりに `authenticateIntegrationKey` を使う。
  鍵は1ホテル・取り込みだけに効く。ここに取り込み以外のルートを足さない
- hotelId を受けるルートには `requireHotelAccess(...)`、変更系には `requireRole('ADMIN','MANAGER')` ＋ `writeAuditLog()`
- **ADMIN を含め、テナントを越えたアクセスは `PLATFORM_ADMIN`（運営）以外に許さない**（#62）。
  ロールで早期 return してテナント判定を飛ばしてよいのは `PLATFORM_ADMIN` だけ。`role === 'ADMIN'` を
  「全テナント可」の意味で書かない（サービス層のクエリも同様に `tenantId` で絞る）
- 入力は必ず `backend/src/lib/validators.ts` の zod スキーマ＋ `validate()` で検証。生の `req.body`/`req.query` 参照禁止
- 新しいPrismaモデルには `tenantId` ＋ tenantリレーション＋ `@@index([tenantId])` を必ず付与。クエリは hotelId/tenantId で絞る
- シークレットのフォールバック値をコードに書かない（JWT_SECRETは32文字以上必須・未設定なら起動時throw）
- リフレッシュトークンはSHA-256ハッシュのみDB保存（`hashToken()`）。アクセストークンには `type: 'access'` クレームを入れ、`verifyAccessToken` で検証する（リフレッシュトークンの流用を防ぐ）
- エラーログに `authorization` / `password` / `refreshToken` を出さない（pinoの `redact` 設定を経由する）

**アーキテクチャ境界**（クラウドは AWS に確定したが、アプリはコンテナとマネージド PostgreSQL だけを前提にする方針を続ける — #139。ESLintがエラーにする）:
- backend で `process.env` を直接参照しない → `src/lib/config.ts` の `config` を使う（環境変数・シークレット読み込みの唯一の場所）
- Prismaクライアントの import は `src/services/` と `src/lib/` のみ。controllers/routes はサービス関数を呼ぶ

**スキーマ変更**: `prisma migrate dev` でマイグレーションファイルを生成しコミットする。`db:push` を使わない。`migrate reset` / `--force-reset` / `--accept-data-loss` は禁止（実行前にユーザー確認必須）

**ドメイン確定値**（再議論・変更しない）:
- バックエンドは Express+TypeScript+Prisma（FastAPIへ移行しない）。クラウド固有SDKを追加しない
  （例外は S3 互換 API のクライアント `@aws-sdk/client-s3` を `backend/src/lib/storage.ts` の中だけで使うこと — #21。ESLint が他の場所での import を止める）
- ロールは PLATFORM_ADMIN / ADMIN / MANAGER / OPERATOR の4種。日本語表示名は 運営 / 管理者 / マネージャー / オペレーター
  （表示名の唯一の出所は `shared/types/index.ts` の `ROLE_LABELS`）
  - `PLATFORM_ADMIN`（運営）= サービス提供側。`tenantId` は null。テナントを越えられる唯一のロールで、顧客には渡さない
  - `ADMIN`（管理者）= テナント管理者。自テナント内で最上位だが、他テナントのデータには一切アクセスできない
- 料金ランクは最大100段階（`shared/validation` の `MAX_PRICE_RANKS`。2026-12-08 に40から上げた — はいむるぶし80段階）、需要レベルはA〜E、週末=金・土（`Hotel.weekendDays` を参照しハードコードしない）
- 価格戦略の重み（稼働率/ADR/競合）は合計100%必須

**API契約**: パスは `/api/v1/<領域>`。レスポンスは `utils/response.ts` / `errorHandler.ts` 経由で
成功 `{success: true, data}` / 失敗 `{success: false, error, errors?}` に統一。独自形式を作らない。
既存APIを増やす前に、フロントエンド未接続のAPI（`docs/改善計画.md` の U-1〜U-5）が残っていないか確認する

**フロントエンド**: API呼び出しは `frontend/lib/api/` に集約（コンポーネント内で直接fetchしない）。
モックへのサイレントフォールバック禁止（ローディング＋エラー＋再試行を表示）。UIは日本語

**コミット規約**: Conventional Commits（`feat(backend):` 等）＋件名末尾に対応する指摘ID/タスクID（例 `(C-2, C-3)` `(Task-3)`）。修正単位でコミットを分割

## 未実装領域（Phase 4 — 「実装済み」と報告しないこと）

PMS/OTA連携・Booking.com・Agoda の巡回の実ページでの確認（取得元は登録済みだが未確認。じゃらんは確認済み・楽天は公式 API）・需要予測ML。
対応するDBテーブルとAPIの器は存在し、現在はseedデータ・CSV 取り込み（#82）・ルールベース予測で動作している。

次は**実装済み**なので「未実装」と書かない:
- PDF/Excel出力（`services/reportsService.ts`、`GET /reports/monthly?format=pdf|excel`・四半期/年次/カスタムは `GET /reports/period`。レポートタブから接続済み）
- 日次バッチ（`jobs/daily.ts`、コンテナは `job daily`）。スケジューラへの登録はデプロイ先の作業（`docs/運用手順書.md`）
- 外部要因の取得（`job external-signals` — D-13）: 気象庁の天気・内閣府の祝日・外部要因エージェント（Claude API ＋ Web 検索で
  イベント・新規ホテル・市場の動きを集める。`ANTHROPIC_API_KEY` を設定したときだけ動く）
- Claude API による AI コメントの生成（D-13）: 日次バッチがホテルごとに毎朝、AI解説（ダッシュボード）・AI価格最適化の提案・
  AI総合予測コメント（外部需要動向）・分析タブのインサイトを作る。画面右下の AI チャットも同じ材料で答える（`POST /chat`）（`services/aiComments/`。`ANTHROPIC_API_KEY` を設定したときだけ）
- 需要予測 `rule-based-v6`（D-13）: 着地の4象限の日のタイプ、マイルストーン別のピックアップ型、似た日の着地、日別予算、
  予算への向き合い方、実績の少ないホテルのコールドスタート。ML ではなくルールと統計（k-means・近傍）で、閾値の多くは暫定値

**「実装済み」の定義**: 利用者が意図した入口（画面・API・日次処理・連携受け口）から使え、検証されている状態を指す。
DB テーブルや API の器があるだけでは実装済みと呼ばない。

**画面の実装状況は要件定義書 §6 の表を正とする。** 在庫表・OTA販促状況・セグメント×クロス分析・区分ごとの月のブッキングカーブは
予約明細と取得 PC からの取り込みで実データ（2026-12-08）。サンプル表示が残るのは、サイトコントローラー連携が要る
価格カレンダーの「現在の料金ランク（SC）」と販売価格の履歴（HR）、予約明細の無い区分のブッキングカーブ（典型の形）だけ。
サンプル表示のセクションには必ずその旨をUIに明示し、実データのように見せない。
