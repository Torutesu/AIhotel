---
name: hotel-revenue-rules
description: このリポジトリ（AIレベニュー管理システム）でコードを追加・変更する際に必ず従うプロジェクト固有の判断基準。新しいAPIルート、Prismaモデル、フロントエンドのデータ取得、コミットを行う前に参照する。
---

# AIレベニュー管理システム 開発ルール

2026-07 の本番化対応（production-readiness ブランチ）で確定した判断基準。
実装とドキュメントが矛盾した場合は**実装が正**とし、ドキュメントを実装に合わせて更新する。

## 技術スタック（確定事項 — 再議論しない）

- バックエンドは **Express + TypeScript + Prisma + PostgreSQL 16**。要件定義書の旧記述にあった FastAPI/Redis/Celery には移行しない。
- 本番のクラウドは AWS に確定した（#21 D1-1）が、アプリはクラウド固有の SDK に依存しない方針を続ける（#139）: DB接続は `DATABASE_URL` 環境変数のみ。AWS 固有の SDK・サービスをコードに持ち込まない（RDS でもローカルの Docker の PostgreSQL でも同じように動くこと）。
  例外は S3 互換 API のクライアント（`@aws-sdk/client-s3`）を `lib/storage.ts` の中だけで使うこと（#21）。ESLint の `no-restricted-imports` が他の場所での import を止める。
- スキーマ変更は `prisma migrate dev`（マイグレーションファイルをコミット）。`db:push` を本番系フローに使わない。

## セキュリティ・テナント分離（必須・例外なし）

新しいAPIルートを追加するとき:

1. `authenticate` ミドルウェアを必ず適用する（公開してよいのは `/auth/login`・`/auth/refresh`・ヘルスチェックのみ。連携キーの受け口 `/api/v1/integrations/*` だけは `authenticateIntegrationKey` — #141）。
2. hotelId を受け取るエンドポイントには `requireHotelAccess((req) => ...)` を適用する
   （自ホテル、hotelId が null なら自テナント内の全ホテル）。
   **ADMIN を含め、テナントを越えたアクセスは `PLATFORM_ADMIN`（運営）以外に許さない**（#62）。
   ロールによる早期 return でテナント判定を飛ばしてよいのは `PLATFORM_ADMIN` だけで、
   `role === 'ADMIN'` を「全テナント可」の意味で使わない。サービス層のクエリも同様に `tenantId` で絞る。
3. リクエストは必ず zod スキーマ（`backend/src/lib/validators.ts`）＋ `validate()` で検証する。無検証の `req.body`/`req.query` 直接参照は禁止。
4. 設定変更・作成・削除系は `requireRole('ADMIN', 'MANAGER')` を検討し、`writeAuditLog()`（`services/auditService.ts`）で監査ログを記録する（要件: 全設定変更の記録）。

新しいPrismaモデルを追加するとき:

- 必ず `tenantId` + `tenant` リレーション + `@@index([tenantId])` を持たせる（Tenantが最上位）。
- クエリは hotelId / tenantId で必ず絞り込む。テナント越え防止のため、更新・削除は `updateMany/deleteMany` に hotelId 条件を含めて件数0なら NotFound にするパターンを使う（`settingsService.ts` 参照）。
- `@unique` があるカラムに重複する `@@index` を張らない。

認証まわりの不変条件:

- `JWT_SECRET` は必須・32文字以上。フォールバック値を書かない（未設定なら起動時に throw）。
- リフレッシュトークンはDBに **SHA-256ハッシュのみ** 保存（`hashToken()`）。生トークンを保存しない。
- アクセストークンは payload に `type: 'access'` を持ち、`verifyAccessToken` がこれを検証する。新しいトークン種別を足す場合も必ず `type` で区別する。
- `/auth/register` は ADMIN / MANAGER（＋運営）専用。ユーザーの tenantId はリクエストから受け取らない。
  テナント側のロールが作る場合は**作成者自身のテナント**を使い、他テナントのホテルIDを送られても
  「指定されたホテルが見つかりません」（400）にしてホテルの存在を漏らさない（#52）。
  運営のみ hotelId の所属テナントから導出する。運営ロールを付与できるのは運営だけ。

## ドメイン仕様の確定値

- ロールは `PLATFORM_ADMIN / ADMIN / MANAGER / OPERATOR` の4種（要件定義書 §5 準拠。STAFF/READONLYは廃止済み）。
  日本語表示名は 運営 / 管理者 / マネージャー / オペレーター で、唯一の出所は `shared/types/index.ts` の `ROLE_LABELS`。
  - `PLATFORM_ADMIN`（運営）= サービス提供側。`tenantId` は null。テナントを越えられる唯一のロールで、顧客には渡さない。
    `requireRole` は PLATFORM_ADMIN を全ロールの上位集合として常に通す。
  - `ADMIN`（管理者）= テナント管理者。自テナント内で最上位だが、他テナントのデータは読めても書けてもいけない。
- 料金ランクは**最大100段階**（F-SET-02）。上限は `shared/validation` の `MAX_PRICE_RANKS` を backend のバリデータと画面の両方が使う（数字を直書きしない）。
  seed・デモのホテルは40段階。ランクの色分けはホテルの最大ランク（カレンダーの `maxRank`）を基準にする。
- 週末定義は**金・土**（チェックイン日基準、F-DAILY-02）。`Hotel.weekendDays`（デフォルト `[5, 6]`）を参照し、ハードコードしない。
- 価格戦略の重み（稼働率/ADR/競合追従）は**合計100%必須**（`updateStrategySchema` が強制）。
- 需要レベルは A〜E の5段階（`DemandLevel` enum）。

## API契約

- パスは `/api/v1/<領域>`。レスポンスは成功 `{success: true, data, message?, meta?}` / 失敗 `{success: false, error, errors?: [{field, message}]}` に統一（`utils/response.ts`・`middlewares/errorHandler.ts` を使う。独自形式を作らない）。
- フロントエンドからの呼び出しは `frontend/lib/api/` に集約する。コンポーネント内で直接 `fetch` しない。モックへのサイレントフォールバックは禁止（ローディング＋エラー表示＋再試行を出す）。

## 未実装領域（Phase 4 — 器だけ存在）

PMS/サイトコントローラーとの自動連携（取込・書き戻し）、Booking.com・Agoda の実ページでの取得確認、需要予測ML、口コミの自動収集は未実装。これらを「実装済み」と記述・報告しない。

次は実装済み（「未実装」と書かない）: PDF/Excel出力（`GET /reports/monthly?format=pdf|excel`、レポートタブから接続済み）、日次バッチ（`job daily`。スケジューラへの登録はデプロイ先の作業）、楽天トラベルの公式 API とじゃらんの競合価格取得、Claude API による AI コメント生成（必要なキー・設定があるとき）、需要予測 `rule-based-v6`。

画面に残るサンプル・典型値は、サイトコントローラー連携が要る価格カレンダーの現在料金ランク・販売価格履歴と、予約明細の無い区分の月次ブッキングカーブなどに限られる。
状況は `要件定義書.md` §6 と `docs/改善計画.md` を正とし、サンプル表示のセクションはUI上でその旨を明示する。

## コミット・検証

- コミットは修正単位で分け、件名末尾に対応する指摘ID（`(C-2, C-3)` / `(W-4)` / `(Task-3)` 形式）を含める。
- コミット前チェック: `pnpm --filter './*' type-check` → `pnpm --filter './*' lint` → `pnpm --filter backend test` → `pnpm --filter frontend test` → 必要に応じ `pnpm --filter backend build` / `pnpm --filter frontend build`。backend の type-check には事前に `pnpm --filter backend db:generate` が必要。
- デモ環境: シードは冪等（何度実行してもよい）。アカウントは admin/manager/operator@demo-hotel.example.com と、
  運営（PLATFORM_ADMIN）の platform@example.com。パスワードはいずれも `Admin1234`。
