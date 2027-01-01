import { channelCodeSchema, validChannelMaster } from './dgapChannel.js'
import dotenv from 'dotenv'
import { z } from 'zod'

// 環境変数の読み込みと検証を行う唯一の場所（要件定義書 §8 データ保存方針）。
//
// クラウド（AWS/GCP）・BaaS（Firebase/Supabase等）が未確定のため、
// シークレットの供給元が変わっても差し替えるのはこのファイルだけで済むようにする。
// 他のモジュールから process.env を直接参照することは ESLint で禁止している。
//
// 将来 AWS Secrets Manager / GCP Secret Manager 等を使う場合は、
// loadConfig() の前段で取得した値を process.env に注入するローダーをここに追加する。

// ESM では import が hoist されるため、エントリポイントで dotenv.config() を
// 呼んでも他モジュールの評価に間に合わない。config を import した時点で読み込む。
dotenv.config()

const tlBindings = z.array(z.object({
  tenantId: z.string().min(1),
  hotelId: z.string().min(1),
  apiBaseUrl: z.string().url().regex(/^https:\/\/[^/]+$/),
  facilityId: z.string().min(1),
  facilityName: z.string().min(1),
  netGroup: z.string().min(1),
  plans: z.array(z.string().min(1)).min(1),
  rateGroupCode: z.string().min(1),
  roomTypeCode: z.string(),
  allowReservationSnapshots: z.boolean().optional(),
}).strict()).refine(items => new Set(items.map(item => item.hotelId)).size === items.length, 'TLの施設設定が重複しています')

const envSchema = z.object({
  TL_OBSERVATION_BINDINGS: z.string().default('[]').transform((value, ctx) => {
    try { return tlBindings.parse(JSON.parse(value)) }
    catch {
      ctx.addIssue({ code: 'custom', message: 'TLの取込対象設定を確認してください' })
      return z.NEVER
    }
  }),
  OPERATIONS_USAGE_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(32).optional(),
  ),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  // CORS で許可するオリジン。カンマ区切りで複数指定できる（S-10）。
  // Vercel の Preview URL など、本番以外のオリジンを追加で許可するために使う。
  // CORS とメール内のリンクに使うので、本番では必須（未設定で localhost に黙って倒れないようにする — R-2-2）。
  // 開発・テストで未設定なら http://localhost:3000（loadConfig）
  FRONTEND_URL: z
    .string()
    .optional()
    .transform((v) =>
      v === undefined
        ? undefined
        : v
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
    )
    .pipe(z.array(z.string().url()).nonempty('FRONTEND_URL には少なくとも1つのURLが必要です').optional()),

  // DATABASE_URL は Prisma が直接参照する。型チェックのみの環境では未設定を許すが、
  // NODE_ENV=production では必須にする（下の superRefine — S-7）
  DATABASE_URL: z.string().min(1).optional(),

  JWT_SECRET: z
    .string({ error: 'JWT_SECRET は必須です。openssl rand -base64 64 で生成してください' })
    .min(32, 'JWT_SECRET は32文字以上である必要があります'),
  // アクセストークンの有効期限。無効化・降格は authenticate が DB で即時に反映するが（#78）、
  // 漏えいしたトークンの悪用可能時間を縮めるため既定は短くする。
  // フロントは期限切れをリフレッシュトークンで透過的に更新する（single-flight — F-2）
  JWT_EXPIRES_IN: z.string().regex(/^\d+[dhms]$/).default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().regex(/^\d+[dhms]$/).default('7d'),

  // 多要素認証（TOTP — クラウドチェック 21-3・23-2）の秘密鍵を DB で暗号化する鍵（AES-256-GCM）。
  // 32バイトを base64 で（openssl rand -base64 32）。未設定なら多要素認証の設定を始められない（既に有効な人のログインもできないので、
  // 一度設定したら外さない・変えない。変えると全員の多要素認証を設定し直しになる）
  MFA_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'MFA_ENCRYPTION_KEY は32バイトを base64 で指定してください（openssl rand -base64 32）')
    .optional(),

  // グレースフルシャットダウン（#139）。SIGTERM から強制終了までの上限。ECS の stopTimeout（既定30秒）より短くする
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(115_000).default(25_000),
  // SIGTERM のあと、新しい接続の受け付けをやめるまで待つ時間。その間 /readyz は 503 を返す。
  // ECS＋ALB は登録解除を待ってから SIGTERM を送るので 0 でよい。ヘルスチェックで外すロードバランサでは、その判定時間に合わせる
  SHUTDOWN_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(0),

  // 日次バッチが着地シミュレーションとアラート判定を行う範囲。当月に加えて先の何か月か（#83）
  DAILY_JOB_MONTHS_AHEAD: z.coerce.number().int().min(0).max(12).default(3),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(900000),
  // 認証済みリクエストはユーザー単位でカウントするため、IP 単位の 100 では
  // 同一拠点（NAT）からの複数ユーザーで枯渇する。既定を 1000/15分 に引き上げる（S-3）
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(1000),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  // POST /auth/refresh の IP 単位の上限（15分あたり — #78）。
  // 全体の上限（1000）だけでは、盗んだトークン候補の総当たりを抑えられない
  REFRESH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60),

  // リバースプロキシ／ロードバランサ配下で X-Forwarded-For からクライアント IP を取る設定（S-3）。
  // Express の 'trust proxy' にそのまま渡す。true/false・ホップ数（例 1）・'loopback' 等の文字列を許容。
  // 未設定なら信頼しない（req.ip は直接接続元）。
  TRUST_PROXY: z
    .string()
    .trim()
    .optional()
    .transform((v): boolean | number | string => {
      if (v === undefined || v === '') return false
      if (v === 'true') return true
      if (v === 'false') return false
      if (/^\d+$/.test(v)) return Number(v)
      return v
    }),

  // Next.js の API 中継と backend だけが持つ共有秘密（R-2-3）。frontend と同じ値を設定したときだけ有効。
  // 直接 backend を公開する本番では必ず設定し、シークレットマネージャーから渡す。フォールバック値は持たない
  BACKEND_PROXY_SECRET: z.string().min(32, 'BACKEND_PROXY_SECRET は32文字以上である必要があります').optional(),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  LOG_FORMAT: z.enum(['json', 'pretty']).default('json'),

  // オブジェクトストレージ抽象化層（lib/storage.ts）。
  // 's3' は S3 互換 API（AWS S3・Cloudflare R2・GCS の相互運用 API・MinIO など）。
  // S3 互換クライアントの利用は AGENTS.md の「クラウド固有 SDK を追加しない」の例外として認められている（#21）
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  // 'local' 時の保存先ディレクトリ。相対パスは backend/ の実行ディレクトリ基準
  STORAGE_LOCAL_DIR: z.string().min(1).default('storage'),
  // 's3' 時の設定。バケットは必須でフォールバック値を持たない（未設定なら起動時に失敗させる）
  S3_BUCKET: z.string().min(1).optional(),
  // AWS 以外（R2・GCS・MinIO）はエンドポイントを指定する。AWS なら省略してリージョンだけでよい
  S3_ENDPOINT: z.string().url().optional(),
  // AWS の S3（S3_ENDPOINT なし）では必須（例: ap-northeast-1）。エンドポイントを指定したときの既定は auto（R2 向け）
  S3_REGION: z.string().min(1).optional(),
  // アクセスキーは任意（#139）。両方とも未設定なら SDK の既定の認証情報を使う
  // （AWS ECS ではタスクロール。長期のアクセスキーを環境変数に置かずに済む）。片方だけの設定は起動時に失敗させる
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // MinIO などバケット名をパスに含める方式のサービスでは true
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // バケット内のキーの前に付ける接頭辞（1つのバケットを環境ごとに分ける場合など）
  S3_KEY_PREFIX: z.string().default(''),

  // メール送信の抽象化層（lib/mailer.ts — #89, #21）。
  // 'none' は送信しない（一時パスワードは画面で管理者に1回だけ見せる）。
  // 'memory' は送信内容をプロセス内に貯めるだけ（テスト用。本番では使えない）。
  // 'smtp' はどのクラウドでも使える SMTP で送る（#21 の推奨）
  // dgap-smtp は DGAP の通知のみ。招待・仮パスワード・他の運用メールは無効のまま。
  MAIL_DRIVER: z.enum(['none', 'memory', 'smtp', 'dgap-smtp']).default('none'),
  // アカウント通知だけを分離。既存のDGAPと一般通知には適用しない。
  ACCOUNT_MAIL_PROVIDER: z.enum(['default', 'resend']).default('default'),
  ACCOUNT_RESEND_API_KEY: z.string().trim().min(1).optional(),
  ACCOUNT_MAIL_FROM: z.string().email().optional(),
  ACCOUNT_MAIL_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // 差出人（例: "AIレベニュー管理 <no-reply@example.com>"）。フォールバック値は持たない
  MAIL_FROM: z.string().min(1).optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  // 465 番（SMTPS）なら true。587 番は STARTTLS を使うので false のまま
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  // 楽天トラベルの空室検索 API（競合価格の取得元 — #9）。アプリ ID を設定したときだけ取得元に登録する。
  // エンドポイントは API の版の変更に備えて差し替えられるようにする
  RAKUTEN_APPLICATION_ID: z.string().min(1).optional(),
  // 予備のアプリ ID（カンマ区切り）。メインの ID が無効・停止になったとき（キーの失効・削除）だけ順に切り替える。
  // 同時に使ってアクセス量を増やすためのものではない（上限に当たったときは切り替えずに止める）
  RAKUTEN_BACKUP_APPLICATION_IDS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    ),
  RAKUTEN_TRAVEL_API_URL: z
    .string()
    .url()
    .default('https://app.rakuten.co.jp/services/api/Travel/VacantHotelSearch/20170426'),
  // 楽天ウェブサービスの利用条件（1秒に1回まで）に合わせた間隔
  RAKUTEN_REQUEST_INTERVAL_MS: z.coerce.number().int().min(1000).default(1100),

  // 外部要因の取得（job external-signals — D-13）。取得先は差し替えられるようにする（検証環境のモック・URL の変更に備える）
  JMA_FORECAST_URL: z.string().url().default('https://www.jma.go.jp/bosai/forecast/data/forecast'),
  CAO_HOLIDAYS_URL: z.string().url().default('https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv'),
  // 外部要因の取得で名乗る User-Agent（取得先に連絡先として見える。運営の窓口に置き換える）
  EXTERNAL_FETCH_USER_AGENT: z.string().min(1).default('RevSt-RevenueBot/1.0 (+https://example.com/bot)'),

  // 外部要因エージェント（Claude API ＋ Web 検索 — D-13）。キーを設定したときだけ動く。
  // ホテルごとに周辺のイベント・新規ホテル・市場の動き（インバウンド・アクセス・桜／紅葉）を集めて登録する
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  EXTERNAL_AGENT_MODEL: z.string().min(1).default('claude-opus-5-5'),
  // AI チャット（D-13）。1ユーザー・15分あたりの質問の上限（Claude API の費用を抑える）
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
  // 利用計測（固定イベント）の1ユーザー・15分あたりの送信上限。監査ログへの書き込み量を抑える
  USAGE_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(240),
  // 同じホテルを集め直す間隔（日）。Web 検索の費用を抑えるため既定は週1回
  EXTERNAL_AGENT_INTERVAL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  // 1ホテル・1回あたりの Web 検索の上限
  EXTERNAL_AGENT_MAX_SEARCHES: z.coerce.number().int().min(1).max(30).default(8),

  // 競合サイトの自前巡回（D-13）。有効にする取得元（カンマ区切り。例 jalan,ikkyu）。
  // 各サイトの利用規約をクライアントが確認し、取得処理を実装した取得元だけを並べる。未設定なら巡回しない
  CRAWL_ENABLED_SOURCES: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    ),
  // 同じホストへのリクエストの最小間隔（ミリ秒）。robots.txt の Crawl-delay が長ければそちらに従う
  CRAWL_MIN_INTERVAL_MS: z.coerce.number().int().min(1000).default(5000),
  // 間隔のゆらぎ（0.5 なら最小間隔の 1.0〜1.5 倍）。決まった間隔で叩き続けない
  CRAWL_JITTER_RATIO: z.coerce.number().min(0).max(3).default(0.5),
  // 1回の取得ジョブで1サイトに送るリクエストの上限（全ホテル・全競合の合計）。超えた分は次の回に回す
  CRAWL_MAX_REQUESTS_PER_RUN: z.coerce.number().int().min(1).max(5000).default(300),
  // ブロックの兆候（403・429 の連続・CAPTCHA の画面）を見つけたら、そのサイトをこの時間止める
  CRAWL_BLOCK_COOLDOWN_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  // 取る人数（カンマ区切り）。1サイト・1日あたりのリクエストが人数の数だけ増える
  CRAWL_OCCUPANCIES: z
    .string()
    .default('2')
    .transform((v) => [...new Set(v.split(',').map((s) => Number(s.trim())).filter((n) => n === 1 || n === 2 || n === 3))] as Array<1 | 2 | 3>),
  // 読み取り処理を手で書いていないサイト（Booking.com・Agoda）の料金を、描画したページから読むモデル（AI で読む取得）
  COMPETITOR_EXTRACT_MODEL: z.string().min(1).default('claude-opus-5-5'),

  // 監査ログの保持日数（#49-5 / #21 D2-2）。設定すると日次バッチがこれより古い行を削除する。未設定なら削除しない。
  // 顧客には操作・認証・運営の閲覧のログを1年保持すると約束している（クラウドチェック 15-1〜15-3・要件書 I-5）ので、365日未満にはできない
  AUDIT_LOG_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(365, '監査ログの保持は365日以上にしてください（顧客に1年保持を約束している）')
    .optional(),

  // 受信の記録と通知（#141・#144）。連携キーで送ってくるホテルに、この時間データが届かなければ通知する（job integration-watch）。
  // 毎日1回送る前提で、1日＋余裕。台風などで止まっている間は、最初の1回だけ通知して、届いたら自動で解決する
  INTEGRATION_STALE_HOURS: z.coerce.number().int().min(1).max(24 * 14).default(30),
  // 通知の宛先（カンマ区切りのメールアドレス。運用担当・サポート）。MAIL_DRIVER=smtp のときだけ送る
  // Explicit tenant + hotel pairs. Never fall back to another property's recipients.
  // New retention jobs require an explicit production rollout.
  ENABLE_ADDITIONAL_RETENTION: z.enum(['true','false']).default('false'),
  DGAP_SETTINGS: z.string().default('[]').transform((raw, ctx) => {
    try {
      return z.array(z.object({
        tenantId: z.string().min(1), hotelId: z.string().min(1),
        reservationFormat: z.enum(['FULL', 'DGAP_V12', 'DGAP_V20']).optional(),
        routeMap: z.array(z.object({
          path: z.array(z.string().trim().min(1).max(100).regex(/^[^@\r\n-]+$/)).min(1).max(3),
          channelCode: channelCodeSchema, segmentKey: z.string().trim().min(1).max(100)
        }).strict()).min(1).optional(),
        channelMode: z.literal('TAP_V14').optional(),
        channelUsage: z.record(z.string(), z.enum(['COMP','HOUSE_USE'])).optional(),
        channelSegments: z.record(z.string(), z.enum(['INDIVIDUAL','GROUP'])).optional(),
        channelCodes: z.array(channelCodeSchema).optional(),
        reservationWatchFrom: z.string().datetime({ offset: true }).optional(),
        individualPricing: z.boolean().default(false),
        // v1.2 は施設別の明示設定。未登録のルートを個人に補完しない。
        nightlyRoutes: z.record(z.string().trim().min(1), z.enum(['INDIVIDUAL', 'GROUP'])).optional(),
        emails: z.array(z.string().email()).max(10).default([]),
      }).strict().refine(validChannelMaster).refine(s => s.reservationFormat !== 'FULL' || !s.nightlyRoutes)
        .refine(s => s.reservationFormat !== 'DGAP_V12' || Boolean(s.nightlyRoutes && Object.keys(s.nightlyRoutes).length))
        .refine(s => !s.reservationFormat || !s.reservationWatchFrom || s.emails.length > 0)
      ).refine(a => new Set(a.map(x => x.hotelId)).size === a.length).parse(JSON.parse(raw))
    } catch {
      ctx.addIssue({ code: 'custom', message: 'DGAPの施設設定を確認してください' })
      return z.NEVER
    }
  }),
  INTEGRATION_ALERT_EMAILS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    )
    .pipe(z.array(z.string().email('INTEGRATION_ALERT_EMAILS はメールアドレスをカンマ区切りで指定してください'))),
  // 通知の Webhook（チャットの受信用 URL）。{ "text": "..." } を POST する。未設定なら送らない
  INTEGRATION_ALERT_WEBHOOK_URL: z.string().url('INTEGRATION_ALERT_WEBHOOK_URL は URL で指定してください').optional(),
  // 受信の記録と取り込み失敗アラートの保持日数。日次バッチがこれより古い行を削除する（要件書 III 3.5「最低1年」）
  INTEGRATION_RUN_RETENTION_DAYS: z.coerce.number().int().min(366, '受信の記録は1年より長く残してください').default(400),

  // `job create-platform-admin` で作る運営アカウントのメールアドレス（検証・本番環境の立ち上げ用）
  BOOTSTRAP_ADMIN_EMAIL: z.string().trim().toLowerCase().email('BOOTSTRAP_ADMIN_EMAIL はメールアドレスで指定してください').optional(),

  // トライアル（デモ）のログイン ID のドメイン。ID は trial-xxxxxx@<このドメイン> で自動発行する
  TRIAL_LOGIN_DOMAIN: z
    .string()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'TRIAL_LOGIN_DOMAIN はドメイン名（例: trial.example.com）で指定してください')
    .default('trial.example.com'),

  // メール本文に載せるログイン画面の URL。未設定なら FRONTEND_URL の先頭を使う
  APP_PUBLIC_URL: z.string().url().optional(),
})
  // 本番では DATABASE_URL 未設定のまま起動させない（S-7）。
  // 開発・テストでは型チェックや単体テストのみを回す用途があるため任意のままにする。
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER === 's3') {
      if (!env.S3_BUCKET) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['S3_BUCKET'], message: 'STORAGE_DRIVER=s3 では S3_BUCKET が必須です' })
      }
      if (!env.S3_ENDPOINT && !env.S3_REGION) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['S3_REGION'],
          message: 'AWS の S3（S3_ENDPOINT なし）では S3_REGION が必須です（例: ap-northeast-1）',
        })
      }
      // キーは片方だけでは使えない。両方とも未設定ならタスクロール等の既定の認証情報を使う（#139）
      if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['S3_SECRET_ACCESS_KEY'],
          message: 'S3_ACCESS_KEY_ID と S3_SECRET_ACCESS_KEY は両方設定するか、両方とも未設定（タスクロールを使う）にしてください',
        })
      }
    }
    if (env.ACCOUNT_MAIL_PROVIDER === 'resend' && env.ACCOUNT_MAIL_ENABLED) {
      for (const key of ['ACCOUNT_MAIL_FROM', 'ACCOUNT_RESEND_API_KEY'] as const) {
        if (!env[key]) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Resend での送信には設定が必要です' })
      }
    }
    if (env.MAIL_DRIVER === 'smtp' || env.MAIL_DRIVER === 'dgap-smtp') {
      for (const key of ['MAIL_FROM', 'SMTP_HOST'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `MAIL_DRIVER=${env.MAIL_DRIVER} では ${key} が必須です` })
        }
      }
      // 認証情報は片方だけでは使えない
      if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASS)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SMTP_PASS'],
          message: 'SMTP_USER と SMTP_PASS は両方設定するか、両方とも未設定にしてください',
        })
      }
    }
    if (env.MAIL_DRIVER === 'memory' && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MAIL_DRIVER'],
        message: 'MAIL_DRIVER=memory はテスト用です。本番では none か smtp を指定してください',
      })
    }
    if (env.NODE_ENV === 'production' && !env.FRONTEND_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FRONTEND_URL'],
        message: 'NODE_ENV=production では FRONTEND_URL（画面の URL。カンマ区切りで複数可）が必須です',
      })
    }
    if (env.NODE_ENV === 'production' && !env.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'NODE_ENV=production では DATABASE_URL が必須です',
      })
    }
  })

function loadConfig() {
  const parsed = envSchema.safeParse(process.env)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((e) => `${e.path.join('.')}: ${e.message}`)
      .join('\n  ')
    // 設定不備のまま起動させない（フォールバック禁止 — C-4 の再発防止）
    throw new Error(`環境変数の検証に失敗しました:\n  ${details}`)
  }
  const env = parsed.data
  // nonempty() で1件以上を検証済み（zod 4 は nonempty の型を先頭要素つきのタプルにしないため、ここで型を付ける）
  const frontendUrls = (env.FRONTEND_URL ?? ['http://localhost:3000']) as [string, ...string[]]
  return {
    ...env,
    FRONTEND_URL: frontendUrls,
    isDevelopment: env.NODE_ENV === 'development',
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    appPublicUrl: env.APP_PUBLIC_URL ?? frontendUrls[0],
    // package.json 経由でのみ設定される値（検証対象外）
    appVersion: process.env.npm_package_version || '1.0.0',
  }
}

export const config = loadConfig()

export type AppConfig = typeof config
