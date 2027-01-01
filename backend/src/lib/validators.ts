import { channelCodeSchema } from './dgapChannel.js'
import { z } from 'zod'
import { MAX_IP_ALLOW_ENTRIES, parseCidr } from './ipAllowlist.js'
import { dateOnly, todayJst } from './date.js'
// オブジェクト全体のチェックを項目がすべて合格したときだけ動かす（zod 4 — frontend のフォームと共通）
import {
  MAX_PRICE_RANKS,
  PASSWORD_CHAR_RULES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  hasValidMunicipalityCheckDigit,
  ifFieldsValid,
  passwordCharMessage,
} from '@hotel-revenue-system/shared/validation'

export { hasValidMunicipalityCheckDigit } from '@hotel-revenue-system/shared/validation'

// ======================================
// Common Validators
// ======================================

// エンティティID。cuid形式に固定しない（seedの固定ID 'demo-hotel-001' や、
// 将来DB/BaaS変更でID形式が変わる場合に備え、不透明な文字列として扱う）
/**
 * 日付だけの値（"YYYY-MM-DD"）。UTC 0時の Date にして @db.Date と比較する（#90）。
 * dateOnlyInputSchema は "2026-09-23T00:00:00+09:00" のような時刻付きの値を UTC の前日 15時に
 * してしまい、@db.Date との等価比較が0件になっていた。時刻付きの値は受け付けない
 */
export const dateOnlyInputSchema = z
  .string({ error: '日付は YYYY-MM-DD 形式で指定してください' })
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD 形式で指定してください')
  .transform((value, ctx) => {
    const date = new Date(`${value}T00:00:00Z`)
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '存在しない日付です' })
      return z.NEVER
    }
    return date
  })

/** 1回の参照で指定できる期間の上限（日）。数年分を1リクエストで返させない（#90） */
export const MAX_QUERY_RANGE_DAYS = 366

/** 開始日〜終了日が上限の日数以内か */
function withinMaxRange(start: Date, end: Date): boolean {
  return (end.getTime() - start.getTime()) / 86_400_000 < MAX_QUERY_RANGE_DAYS
}

export const entityIdSchema = z
  .string()
  .min(1, 'IDは必須です')
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'IDの形式が不正です')

// パスパラメータ :id の検証（C-11）。/:id を持つ全ルートに
// validate(idParamSchema, 'params') を適用している
export const idParamSchema = z.object({
  id: entityIdSchema,
})

// ======================================
// Auth Validators
// ======================================

export const loginSchema = z.object({
  // メールアドレスは大文字小文字を区別しない（#44）。検索も登録も小文字で行う
  email: z.string().trim().toLowerCase().email('有効なメールアドレスを入力してください'),
  // パスワード強度は登録時に強制する。ログイン時は空でないことのみ検証する
  password: z.string().min(1, 'パスワードは必須です'),
  // 多要素認証の確認コード（6桁）か回復コード（xxxx-xxxx）。有効な人だけが要る（21-3・23-2）
  mfaCode: z.string().trim().min(1).max(20).optional(),
})

/** 多要素認証: 回復コードの作り直し（認証アプリのコード）と、有効化・無効化（パスワード＋コード） */
export const mfaCodeSchema = z.object({
  code: z.string().trim().min(1, '確認コードを入力してください').max(20),
})
export const mfaEnableSchema = z.object({
  password: z.string().min(1, 'パスワードは必須です'),
  code: z.string().trim().min(1, '確認コードを入力してください').max(20),
})
export const mfaDisableSchema = mfaEnableSchema

/** パスワードの強度（登録・変更で共通 — #89。長さと文字の種類は shared の方針 — #142、チェックシート 22-5） */
export const passwordSchema = PASSWORD_CHAR_RULES.reduce(
  (schema, rule) => schema.regex(rule.pattern, passwordCharMessage(rule.label)),
  z
    .string()
    .min(PASSWORD_MIN_LENGTH, `パスワードは${PASSWORD_MIN_LENGTH}文字以上である必要があります`)
    .max(PASSWORD_MAX_LENGTH, `パスワードは${PASSWORD_MAX_LENGTH}文字以内で入力してください`)
)

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, '現在のパスワードを入力してください'),
    newPassword: passwordSchema,
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    ...ifFieldsValid,
    path: ['newPassword'],
    message: '現在と同じパスワードは使えません',
  })

export const registerSchema = z.object({
  // メールアドレスは大文字小文字を区別しない（#44）。検索も登録も小文字で行う
  email: z.string().trim().toLowerCase().email('有効なメールアドレスを入力してください'),
  // 省略すると招待として扱う: 一時パスワードを発行し、次回ログイン時に変更を強制する（#89）。
  // メール送信が有効なら本人にメールで届け、無効なら作成者に画面で1回だけ見せる
  password: passwordSchema.optional(),
  name: z.string().min(1, '名前は必須です').max(100),
  // 運営（PLATFORM_ADMIN）を付与できるのは運営だけ。authService.registerService が検証する（#62）
  role: z.enum(['PLATFORM_ADMIN', 'ADMIN', 'MANAGER', 'OPERATOR']).optional(),
  hotelId: entityIdSchema.optional(),
  // 所属テナントの直接指定は運営だけ（まだホテルの無い新規テナントに最初の ADMIN を作るため — #81）。
  // テナント側のロールが送ると registerService が 403 にする
  tenantId: entityIdSchema.optional(),
})

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'リフレッシュトークンは必須です'),
})

// ======================================
// Hotel Validators
// ======================================

// ホテル作成（#62）。
// tenantId はリクエストで自由に指定させない — テナント管理者（ADMIN）が他テナントに
// ホテルを作れてしまうため、通常は呼び出し元トークンの tenantId から導出する。
// 運営（PLATFORM_ADMIN）だけは自分の tenantId を持たないので、どのテナントに作るかを
// 指定する手段が必要。そのため optional として受け付け、
// PLATFORM_ADMIN 以外が送った場合は 403、PLATFORM_ADMIN が省いた場合は 400 を
// コントローラ（hotelsController.createHotel）で返す。
// ホテルタイプ（#13）。表示名は frontend の HOTEL_TYPE_LABELS
export const hotelTypeSchema = z.enum(['FULL_SERVICE', 'LIMITED_SERVICE', 'RESORT', 'RYOKAN'])

const municipalityCodeSchema = z
  .string()
  .regex(/^(0[1-9]|[1-3][0-9]|4[0-7])\d{4}$/, '市区町村コードは全国地方公共団体コードの6桁で指定してください')
  .refine((value) => !/^\d{6}$/.test(value) || hasValidMunicipalityCheckDigit(value), '市区町村コードの検査数字が正しくありません')

const hotelBaseSchema = z.object({
  tenantId: entityIdSchema.optional(),
  name: z.string().min(1, 'ホテル名は必須です').max(200),
  address: z.string().max(500).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().email().optional(),
  totalRooms: z.number().int().min(1, '部屋数は1以上である必要があります'),
  // ホテルタイプとマーケット（#13）。未設定でも作成はできるが、初期設定のチェックリストで必須項目として扱う
  hotelType: hotelTypeSchema.nullable().optional(),
  prefectureCode: z
    .string()
    .regex(/^(0[1-9]|[1-3][0-9]|4[0-7])$/, '都道府県コードは 01〜47 で指定してください')
    .nullable()
    .optional(),
  // 全国地方公共団体コード（6桁、検査数字付き）。先頭2桁は都道府県コード
  municipalityCode: municipalityCodeSchema.nullable().optional(),
  marketArea: z.string().max(100).nullable().optional(),
})

const municipalityMatchesPrefecture = (data: { prefectureCode?: string | null; municipalityCode?: string | null }) =>
  !data.municipalityCode || !data.prefectureCode || data.municipalityCode.startsWith(data.prefectureCode)
const municipalityMismatch = {
  ...ifFieldsValid,
  message: '市区町村コードの先頭2桁が都道府県コードと一致しません',
  path: ['municipalityCode'],
}

export const createHotelSchema = hotelBaseSchema.refine(municipalityMatchesPrefecture, municipalityMismatch)

export const updateHotelSchema = hotelBaseSchema
  .omit({ tenantId: true })
  .partial()
  .refine(municipalityMatchesPrefecture, municipalityMismatch)

// ======================================
// Price Rank Validators
// ======================================

// 料金ランクは最大 MAX_PRICE_RANKS 段階（F-SET-02。shared/validation）
export const createPriceRankSchema = z.object({
  hotelId: entityIdSchema,
  rank: z.number().int().min(1).max(MAX_PRICE_RANKS, `料金ランクは最大${MAX_PRICE_RANKS}段階です`),
  label: z.string().min(1).max(10),
  price1P: z.number().int().min(0),
  price2P: z.number().int().min(0),
  // 3名・4名料金は「未設定」を null で表現できるようにする。
  // 省略（undefined）は変更なし、null は明示的なクリアを意味する（R-2）
  price3P: z.number().int().min(0).nullable().optional(),
  price4P: z.number().int().min(0).nullable().optional(),
})

export const updatePriceRankSchema = createPriceRankSchema.omit({ hotelId: true, rank: true }).partial()

// ======================================
// Event Validators
// ======================================

const eventBaseSchema = z.object({
  hotelId: entityIdSchema,
  // 前後の空白は詰める（取り込みの「同じ名前」の照合と揃える）
  name: z.string().trim().min(1).max(200),
  type: z.string().min(1).max(50),
  startDate: dateOnlyInputSchema,
  endDate: dateOnlyInputSchema,
  location: z.string().max(200).optional(),
  expectedImpact: z.enum(['high', 'medium', 'low']).optional(),
  description: z.string().max(2000).optional(),
  // 特殊日として予測の基準から外す（年末年始・台風など — D-11）
  excludeFromHistory: z.boolean().optional(),
})

export const createEventSchema = eventBaseSchema.refine(data => data.startDate <= data.endDate, {
  ...ifFieldsValid,
  message: '開始日は終了日以前である必要があります',
})

export const updateEventSchema = eventBaseSchema.omit({ hotelId: true }).partial()

// イベント一覧の検索条件（期間は任意 — F-DP-07）
export const eventsQuerySchema = z.object({
  hotelId: entityIdSchema,
  startDate: dateOnlyInputSchema.optional(),
  endDate: dateOnlyInputSchema.optional(),
}).refine(
  (data) => !data.startDate || !data.endDate || data.startDate <= data.endDate,
  { ...ifFieldsValid, message: '開始日は終了日以前である必要があります' }
).refine(
  (data) => !data.startDate || !data.endDate || withinMaxRange(data.startDate, data.endDate),
  { ...ifFieldsValid, message: `期間は${MAX_QUERY_RANGE_DAYS}日以内で指定してください` }
)

// ======================================
// Hotel Settings Validators（F-SET-01）
// ======================================

const weekendDaysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1, '週末は1曜日以上指定してください')
  .max(7)
  .refine((days) => new Set(days).size === days.length, {
    message: '週末の曜日が重複しています',
  })
const saleOpenDaysBeforeSchema = z
  .number()
  .int()
  .min(1, '販売開始は1日前以上で指定してください')
  .max(540, '販売開始は540日前以下で指定してください')
  .nullable()
  .optional()
const weatherAreaCodeSchema = z.string().regex(/^\d{6}$/, '気象庁の予報区のコードは6桁の数字で指定してください').nullable().optional()

export const updateHotelSettingsSchema = z.object({
  scRateGroupCode: z.string().trim().min(1).max(100).nullable().optional(),
  name: z.string().min(1, 'ホテル名は必須です').max(200).optional(),
  address: z.string().max(500).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().email().optional(),
  totalRooms: z.number().int().min(1, '部屋数は1以上である必要があります').optional(),
  // 週末定義（チェックイン日基準の曜日番号、0=日曜〜6=土曜）。デフォルトは金・土 [5, 6]。
  // 空配列を許すと「週末が存在しない」設定になり週末補正・レポートの週末判定が壊れ、
  // 重複を許すと同じ曜日が二重に数えられるため、どちらも弾く（C-11）
  weekendDays: weekendDaysSchema.optional(),
  // ホテルタイプとマーケット（#13）
  hotelType: hotelBaseSchema.shape.hotelType,
  prefectureCode: hotelBaseSchema.shape.prefectureCode,
  municipalityCode: hotelBaseSchema.shape.municipalityCode,
  marketArea: hotelBaseSchema.shape.marketArea,
  // 販売開始（宿泊日の何日前 — 2026-10 PDF b04）。null で未設定に戻す
  saleOpenDaysBefore: saleOpenDaysBeforeSchema,
  // 気象庁の府県予報区（D-13）。null で都道府県からの自動に戻す
  weatherAreaCode: weatherAreaCodeSchema,
  // 開業日（D-13）。開業1年未満のホテルの初期設定の基準と需要予測に使う
  openedOn: dateOnlyInputSchema.nullable().optional(),
  // 年度の起算月（1〜12 — P1-12）・客室売上の定義（P1-2）・COMP を販売室数に含めるか（A-01）
  fiscalYearStartMonth: z.number().int().min(1, '起算月は1〜12で指定してください').max(12, '起算月は1〜12で指定してください').optional(),
  revenueBasis: z.enum(['ROOM_NET', 'ROOM_GROSS', 'ROOM_MEAL_NET', 'ROOM_MEAL_GROSS']).optional(),
  compCountsAsSold: z.boolean().optional(),
}).refine(municipalityMatchesPrefecture, municipalityMismatch)


// ======================================
// Budget Validators（N-1 / F-SET-04）
// ======================================

/** 予算・前年実績の金額系。null を明示できるようにして「未設定に戻す」操作を表現する */
const budgetAmount = z.number().min(0).nullable().optional()
const budgetCount = z.number().int().min(0).nullable().optional()
/** 稼働率は 0〜1 の比率で保存する（実績側の occupancyRate と同じスケール） */
const budgetRate = z.number().min(0).max(1, '稼働率は0〜1の比率で指定してください').nullable().optional()

export const budgetMonthSchema = z.object({
  month: z.number().int().min(1).max(12),
  budgetRevenue: budgetAmount,
  budgetRooms: budgetCount,
  budgetAdr: budgetAmount,
  budgetOccupancy: budgetRate,
  budgetGuests: budgetCount,
  lastYearRevenue: budgetAmount,
  lastYearRooms: budgetCount,
  lastYearAdr: budgetAmount,
  lastYearOccupancy: budgetRate,
  lastYearGuests: budgetCount,
})

/**
 * 年単位の予算一括更新（N-1）。
 * 12 か月すべてを送る必要はなく、送られた月だけを upsert する。
 * 同じ月を二重に含めると後勝ちになり結果が不定になるため重複は 400 で弾く。
 */
export const upsertBudgetsSchema = z
  .object({
    hotelId: entityIdSchema,
    year: z.number().int().min(2020).max(2100),
    months: z.array(budgetMonthSchema).min(1, '1か月以上指定してください').max(12),
  })
  .refine((data) => new Set(data.months.map((m) => m.month)).size === data.months.length, {
    ...ifFieldsValid,
    path: ['months'],
    message: '同じ月が重複しています',
  })

/**
 * 日別の予算（D-13）。送った日だけを upsert し、室数・売上の両方を null にした日は登録を消す（月次予算の配分に戻す）。
 * 1回で1年分（366日）まで。同じ日の重複は 400
 */
export const upsertDailyBudgetsSchema = z
  .object({
    hotelId: entityIdSchema,
    days: z
      .array(
        z.object({
          date: dateOnlyInputSchema,
          budgetRooms: z.number().int().min(0).nullable(),
          budgetRevenue: z.number().min(0).nullable(),
        })
      )
      .min(1, '1日以上指定してください')
      .max(MAX_QUERY_RANGE_DAYS),
  })
  .refine((data) => new Set(data.days.map((d) => d.date.getTime())).size === data.days.length, {
    ...ifFieldsValid,
    path: ['days'],
    message: '同じ日が重複しています',
  })
export type UpsertDailyBudgetsInput = z.infer<typeof upsertDailyBudgetsSchema>

// ======================================
// Competitor Validators（N-2 / F-SET-03）
// ======================================

/**
 * OTA別URL（F-SET-03）。任意のキーを許すと JSON カラムが自由入力になり
 * スクレイピング側の想定と乖離するため、対応OTAのキーに固定する。
 * null は「登録を解除する」意図として許可する。
 */
const otaUrlValue = z
  .string()
  .url('URLの形式が不正です')
  .max(500)
  // zod の url() は javascript: や ftp: も通す。リンク・巡回に使う URL は http(s) に限る
  .refine((value) => {
    try {
      const protocol = new URL(value).protocol
      return protocol === 'https:' || protocol === 'http:'
    } catch {
      return false
    }
  }, 'URLは http:// または https:// で指定してください')
  .nullable()
  .optional()

export const otaUrlsSchema = z.object({
  rakuten: otaUrlValue,
  jalan: otaUrlValue,
  ikkyu: otaUrlValue,
  expedia: otaUrlValue,
  agoda: otaUrlValue,
  // 2026-08-01 クライアントMTGで取得対象に確定したもの（#9）
  booking: otaUrlValue,
  jtb: otaUrlValue,
  tripcom: otaUrlValue,
  official: otaUrlValue,
})

export const createCompetitorSchema = z.object({
  hotelId: entityIdSchema,
  name: z.string().min(1, '競合ホテル名は必須です').max(200),
  address: z.string().max(500).nullable().optional(),
  category: z.string().max(50).nullable().optional(),
  otaUrls: otaUrlsSchema.nullable().optional(),
})

export const updateCompetitorSchema = createCompetitorSchema.omit({ hotelId: true }).partial().extend({ collectionPaused: z.boolean().optional() })

// ======================================
// Audit Log Validators（#89）
// ======================================

const auditLogDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD 形式で指定してください')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  }, '存在しない日付です')

const auditLogQueryBase = z.object({
  from: auditLogDateSchema.optional(),
  to: auditLogDateSchema.optional(),
  action: z.string().regex(/^[A-Z_]{1,40}$/, '操作の種類が正しくありません').optional(),
  // 前のページの最後の行の id（カーソル方式のページネーション）
  cursor: entityIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

const auditLogDateOrder = (q: { from?: string; to?: string }) => !q.from || !q.to || q.from <= q.to

export const auditLogQuerySchema = auditLogQueryBase
  .extend({ hotelId: entityIdSchema })
  .refine(auditLogDateOrder, { ...ifFieldsValid, path: ['from'], message: '開始日は終了日以前にしてください' })

// 運営だけが見る監査ログ（R-3-10）。tenantId を省略するとテナントに属さない記録（運営のログイン等）、
// 指定するとそのテナントの記録（ホテルが無いテナントも含む）を返す
export const platformAuditLogQuerySchema = auditLogQueryBase
  .extend({ tenantId: entityIdSchema.optional() })
  .refine(auditLogDateOrder, { ...ifFieldsValid, path: ['from'], message: '開始日は終了日以前にしてください' })

// ======================================
// Import Validators（#82）
// ======================================

/** 1回の取り込みで受け付ける最大行数（1年分＋余裕。リクエストは express.json の 1mb にも収まる） */
export const MAX_IMPORT_ROWS = 1000

/** "YYYY-MM-DD"。暦に存在しない日付（2026-02-30 など）は弾く */
const importDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD 形式で入力してください')
  .refine((value) => {
    const d = new Date(`${value}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
  }, '存在しない日付です')

export const importDailyDataSchema = z.object({
  hotelId: entityIdSchema,
  // true なら検証と件数の集計だけを行い、書き込まない
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        date: importDateSchema,
        soldRooms: z.number({ error: '販売室数は数値で入力してください' }).int('販売室数は整数で入力してください').min(0, '販売室数は0以上で入力してください'),
        totalRevenue: z.number({ error: '室料売上は数値で入力してください' }).min(0, '室料売上は0以上で入力してください'),
        guests: z.number().int('宿泊人数は整数で入力してください').min(0, '宿泊人数は0以上で入力してください').nullable().optional(),
        // 販売可能室数（客室数 − 故障部屋。省略すると販売停止の登録から決める — P1-3）
        availableRooms: z.number().int('販売可能室数は整数で入力してください').min(0, '販売可能室数は0以上で入力してください').nullable().optional(),
      }).strict()
    )
    .min(1, '取り込む行がありません')
    .max(MAX_IMPORT_ROWS, `1回に取り込めるのは${MAX_IMPORT_ROWS}行までです`),
}).strict()

// 部屋タイプ別の日次実績（DailyRoomData — R-4-4）。1行は「宿泊日 × 部屋タイプ」。
// 新規の行は販売室数・室料売上のどちらかが入っていること（既存の実績がある行は料金だけの修正も可）。
// optional の項目は、送らなければ既存の値を残し、null を送れば消す
const nullableImportInt = z.number().int('整数で入力してください').min(0, '0以上で入力してください').nullable().optional()
export const importDailyRoomDataSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        date: importDateSchema,
        roomTypeCode: z.string().trim().min(1, '部屋タイプのコードは必須です').max(50, '部屋タイプのコードは50文字以内で入力してください'),
        priceRank: z.number().int('料金ランクは整数で入力してください').min(1, '料金ランクは1以上で入力してください').max(MAX_PRICE_RANKS, `料金ランクは最大${MAX_PRICE_RANKS}段階です`).nullable().optional(),
        price1P: nullableImportInt,
        price2P: nullableImportInt,
        price3P: nullableImportInt,
        soldRooms: nullableImportInt,
        revenue: z.number().min(0, '室料売上は0以上で入力してください').nullable().optional(),
      }).strict()
    )
    .min(1, '取り込む行がありません')
    .max(MAX_IMPORT_ROWS, `1回に取り込めるのは${MAX_IMPORT_ROWS}行までです`),
}).strict()

/** チャネル別実績の1回の取り込みの最大行数（チャネル10件 × 1年分に余裕を持たせる） */
export const MAX_CHANNEL_IMPORT_ROWS = 5000

// チャネル別の日次実績の取り込み（R-4-4）。チャネルの値は販売チャネルのマスタのコードまたは表示名。
// 任意項目は送らなければ既存値を残し、null を送れば消す。新しい行に実績が足りるかは backend が既存の値を見て判定する
export const importOtaChannelDataSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        date: importDateSchema,
        channel: z.string().trim().min(1, 'チャネルは必須です').max(100, 'チャネルは100文字以内で入力してください'),
        roomsSold: z.number({ error: '販売室数は数値で入力してください' }).int('販売室数は整数で入力してください').min(0, '販売室数は0以上で入力してください').nullable().optional(),
        revenue: z.number({ error: '室料売上は数値で入力してください' }).min(0, '室料売上は0以上で入力してください').nullable().optional(),
        campaignFlag: z.boolean().optional(),
      }).strict()
    )
    .min(1, '取り込む行がありません')
    .max(MAX_CHANNEL_IMPORT_ROWS, `1回に取り込めるのは${MAX_CHANNEL_IMPORT_ROWS}行までです`),
}).strict()

// 日の区分の手動指定（休前日・休日・平日）。dayClass を null にすると指定を外して自動に戻す
export const setDayClassSchema = z.object({
  hotelId: entityIdSchema,
  date: importDateSchema,
  dayClass: z.enum(['HOLIDAY_EVE', 'HOLIDAY', 'WEEKDAY']).nullable(),
  note: z.string().trim().max(100, '理由は100文字以内で入力してください').nullable().optional(),
})
export const dayClassesQuerySchema = z
  .object({
    hotelId: entityIdSchema,
    from: importDateSchema.optional(),
    to: importDateSchema.optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { ...ifFieldsValid, path: ['to'], message: '終了日は開始日以降にしてください' })

// 販売停止（故障・改装・休館 — はいむるぶし導入計画 P1-3）
const roomClosureFields = {
  roomTypeId: entityIdSchema.nullable().optional(),
  kind: z.enum(['OUT_OF_ORDER', 'RENOVATION', 'CLOSED']).optional(),
  startDate: importDateSchema,
  endDate: importDateSchema,
  rooms: z.number().int('室数は整数で入力してください').min(1, '室数は1以上で入力してください'),
  reason: z.string().trim().max(200).nullable().optional(),
}
const closureOrder = (d: { startDate: string; endDate: string }) => d.startDate <= d.endDate
export const createRoomClosureSchema = z
  .object({ hotelId: entityIdSchema, ...roomClosureFields })
  .refine(closureOrder, { ...ifFieldsValid, path: ['endDate'], message: '終了日は開始日以降にしてください' })
export const updateRoomClosureSchema = z
  .object({ hotelId: entityIdSchema, ...roomClosureFields })
  .refine(closureOrder, { ...ifFieldsValid, path: ['endDate'], message: '終了日は開始日以降にしてください' })
export const roomClosuresQuerySchema = z
  .object({
    hotelId: entityIdSchema,
    from: importDateSchema.optional(),
    to: importDateSchema.optional(),
  })
  .refine((d) => !d.from || !d.to || d.from <= d.to, { ...ifFieldsValid, path: ['to'], message: '終了日は開始日以降にしてください' })
/**
 * 取得 PC からの販売停止の取り込み。externalCode（PMS の故障部屋の番号など）で更新し、
 * replaceFrom〜replaceTo にかかる登録のうち、送らなかった externalCode のものは消す（PMS で解除された故障部屋）
 */
export const importRoomClosuresSchema = z
  .object({
    hotelId: entityIdSchema,
    dryRun: z.boolean().optional(),
    replaceFrom: importDateSchema,
    replaceTo: importDateSchema,
    rows: z
      .array(
        z
          .object({
            ...roomClosureFields,
            roomTypeId: z.undefined().optional(),
            roomTypeCode: z.string().trim().max(50).nullable().optional(),
            externalCode: z.string().trim().min(1).max(100),
          })
          .strict()
          .refine(closureOrder, { ...ifFieldsValid, path: ['endDate'], message: '終了日は開始日以降にしてください' })
      )
      .max(2000, '1回に取り込めるのは2000行までです'),
  })
  .strict()
  .refine((d) => d.replaceFrom <= d.replaceTo, { ...ifFieldsValid, path: ['replaceTo'], message: '範囲の終わりは初め以降にしてください' })

// ---- 団体（はいむるぶし導入計画 P1-4 — ヒアリング ID19〜30） ----
const groupFields = {
  code: z.string().trim().min(1).max(100).nullable().optional(),
  name: z.string().trim().min(1, '団体名を入力してください').max(200),
  groupType: z.string().trim().max(50).nullable().optional(),
  agent: z.string().trim().max(100).nullable().optional(),
  stayStartDate: importDateSchema,
  stayEndDate: importDateSchema,
  rooms: z.number().int('室数は整数で入力してください').min(0).max(10000),
  guests: z.number().int().min(0).max(100000).nullable().optional(),
  certainty: z.number().int().min(0).max(100).nullable().optional(),
  washRate: z.number().min(0).max(1).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  status: z.enum(['tentative', 'confirmed', 'cancelled']).optional(),
}
const groupOrder = (d: { stayStartDate: string; stayEndDate: string }) => d.stayStartDate < d.stayEndDate
export const groupBookingSchema = z
  .object({ hotelId: entityIdSchema, ...groupFields })
  .refine(groupOrder, { ...ifFieldsValid, path: ['stayEndDate'], message: 'チェックアウト日は到着日より後にしてください' })
export const groupBookingsQuerySchema = z
  .object({
    hotelId: entityIdSchema,
    from: importDateSchema.optional(),
    to: importDateSchema.optional(),
  })
  .refine((d) => !d.from || !d.to || d.from <= d.to, { ...ifFieldsValid, path: ['to'], message: '終了日は開始日以降にしてください' })
/** 取得 PC からの団体の取り込み（団体コードで更新。送らなかった団体は消さない） */
export const importGroupBookingsSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z
        .object({ ...groupFields, code: z.string().trim().min(1).max(100) })
        .strict()
        .refine(groupOrder, { ...ifFieldsValid, path: ['stayEndDate'], message: 'チェックアウト日は到着日より後にしてください' })
    )
    .max(2000, '1回に取り込めるのは2000行までです'),
}).strict()

// ---- OTA 販促（2026-10 PDF c分析06 — OTA販促状況） ----
export const OTA_PARTICIPATIONS = ['JOINED', 'DECLINED', 'UNDECIDED'] as const
const count = (max: number) => z.number().int('整数で入力してください').min(0, '0以上で入力してください').max(max).nullable().optional()
const otaPromotionFields = {
  name: z.string().trim().min(1, '販促名を入力してください').max(200),
  channel: z.string().trim().min(1, 'チャネルを入力してください').max(100),
  description: z.string().trim().max(1000).nullable().optional(),
  deadline: importDateSchema.nullable().optional(),
  startDate: importDateSchema,
  endDate: importDateSchema,
  stayStartDate: importDateSchema.nullable().optional(),
  stayEndDate: importDateSchema.nullable().optional(),
  participation: z.enum(OTA_PARTICIPATIONS).optional(),
  lastYearParticipation: z.enum(['JOINED', 'DECLINED', 'NONE']).nullable().optional(),
  soldRooms: count(1_000_000),
  sales: count(100_000_000_000),
  redeemed: count(10_000_000),
  cost: count(100_000_000_000),
}
type PromotionDates = { startDate: string; endDate: string; stayStartDate?: string | null; stayEndDate?: string | null }
const promotionPeriodOrder = (d: PromotionDates) => d.startDate <= d.endDate
const promotionStayOrder = (d: PromotionDates) =>
  (d.stayStartDate == null) === (d.stayEndDate == null) && (d.stayStartDate == null || d.stayStartDate <= (d.stayEndDate as string))
const otaPromotionObject = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object(shape)
    .strict()
    .refine((d) => promotionPeriodOrder(d as unknown as PromotionDates), { ...ifFieldsValid, path: ['endDate'], message: '実施期間の終わりは初め以降にしてください' })
    .refine((d) => promotionStayOrder(d as unknown as PromotionDates), {
      ...ifFieldsValid,
      path: ['stayEndDate'],
      message: '予約対象期間は初めと終わりの両方を、終わりを初め以降で入力してください',
    })
export const otaPromotionSchema = otaPromotionObject({ hotelId: entityIdSchema, ...otaPromotionFields })
export const otaPromotionsQuerySchema = z.object({
  hotelId: entityIdSchema,
  /** この日以降に実施期間が終わる販促（既定は今日の1年前） */
  from: importDateSchema.optional(),
})
export const otaAccountSchema = z.object({
  hotelId: entityIdSchema,
  channel: z.string().trim().min(1, 'チャネルを入力してください').max(100),
  facilityId: z.string().trim().max(100).nullable().optional(),
  passwordExpiresOn: importDateSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
})
/**
 * 取得 PC からの OTA 販促の取り込み。チャネル＋販促番号で更新する（送らなかった販促は消さない）。
 * accounts には OTA ごとの取得の結果（成功・失敗、パスワードの期限）を入れる
 */
export const importOtaPromotionsSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  accounts: z
    .array(
      z.object({
        channel: z.string().trim().min(1).max(100),
        facilityId: z.string().trim().max(100).nullable().optional(),
        status: z.enum(['OK', 'FAILED']),
        message: z.string().trim().max(500).nullable().optional(),
        passwordExpiresOn: importDateSchema.nullable().optional(),
      }).strict()
    )
    .max(50)
    .optional(),
  rows: z
    .array(otaPromotionObject({ ...otaPromotionFields, externalCode: z.string().trim().min(1).max(100) }))
    .max(2000, '1回に取り込めるのは2000行までです'),
}).strict()

// ---- 販売チャネルのマスタ（P1-5、A-06 — ネット ADR） ----
export const salesChannelSchema = z.object({
  hotelId: entityIdSchema,
  code: z.string().trim().min(1, '予約明細のチャネルの値を入力してください').max(100),
  name: z.string().trim().min(1, '表示名を入力してください').max(100),
  category: z.string().trim().max(50).nullable().optional(),
  commissionRate: z.number().min(0, '手数料率は0〜100%で入力してください').max(1, '手数料率は0〜100%で入力してください').nullable().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
})

/** 競合価格の取り込みの最大行数。競合5社×90日×取得元8つを1回で入れられる（#9） */
export const MAX_COMPETITOR_IMPORT_ROWS = 5000

/** 競合価格の取得元（#9）。otaUrlsSchema のキーに、手入力・CSV を足したもの */
export const competitorPriceSourceSchema = z.enum([
  'rakuten', 'jalan', 'ikkyu', 'expedia', 'agoda', 'booking', 'tripcom', 'official', 'manual',
  'official-breakfast', 'jtb-breakfast', 'rakuten-breakfast', 'jalan-breakfast',
])

const importPriceSchema = z
  .number({ error: '料金は数値で入力してください' })
  .int('料金は整数（円）で入力してください')
  .min(1, '料金は1円以上で入力してください')
  .max(10_000_000, '料金が大きすぎます')
  .nullable()
  .optional()

// 競合価格の取り込み（#9 の段階A）。自前の取得（クローラ）もこの形で書き込む
export const importCompetitorPricesSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        // 設定タブで登録した競合ホテル名と完全一致させる
        competitorName: z.string().trim().min(1, '競合ホテル名は必須です').max(200),
        date: importDateSchema,
        price1P: importPriceSchema,
        price2P: importPriceSchema,
        price3P: importPriceSchema,
        // 満室・販売停止。true の行は料金を空にする
        soldOut: z.boolean().optional(),
        source: competitorPriceSourceSchema.optional(),
        // 取得日時（ISO 8601）。省略時は取り込んだ時刻
        observedAt: z.string().datetime({ offset: true, message: '取得日時は ISO 8601 形式で入力してください' }).optional(),
      }).strict().superRefine((row, ctx) => {
        if (!row.source?.endsWith('-breakfast')) return
        if (!row.observedAt) ctx.addIssue({ code: 'custom', path: ['observedAt'], message: '朝食付き参考料金には取得日時が必要です' })
        if (row.price2P == null || row.price1P != null || row.price3P != null || row.soldOut) {
          ctx.addIssue({ code: 'custom', path: ['price2P'], message: '朝食付き参考料金は2名1室の税込合計のみ指定してください' })
        }
      })
    )
    .min(1, '取り込む行がありません')
    .max(MAX_COMPETITOR_IMPORT_ROWS, `1回に取り込めるのは${MAX_COMPETITOR_IMPORT_ROWS}行までです`),
}).strict()

// OTB（その時点の予約積上室数）の取り込み（#24 E2）。後から作れないデータなので、毎日1回入れる
export const importOtbSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  // いつ時点の予約数か。省略時は今日（JST）
  capturedDate: importDateSchema.optional(),
  rows: z
    .array(
      z.object({
        stayDate: importDateSchema,
        // null は「データ無し」（PMS が止まっていた日など — P2-3）。0室と分けて送り、取り込まない
        roomsBooked: z
          .number({ error: '予約室数は数値で入力してください' })
          .int('予約室数は整数で入力してください')
          .min(0, '予約室数は0以上で入力してください')
          .nullable(),
      }).strict()
    )
    .min(1, '取り込む行がありません')
    .max(MAX_IMPORT_ROWS, `1回に取り込めるのは${MAX_IMPORT_ROWS}行までです`),
}).strict()

/** 過去の予約積上の一括取り込み（D-13）の最大行数。1宿泊日あたり10時点 × 1年分程度 */
export const MAX_BOOKING_CURVE_IMPORT_ROWS = 5000
export const importBookingCurveSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        stayDate: importDateSchema,
        // 残日数（宿泊日の何日前の時点か）か、取得日（その時点の日付）のどちらか
        daysBefore: z.number().int('残日数は整数で入力してください').min(0, '残日数は0以上で入力してください').nullable().optional(),
        capturedDate: importDateSchema.nullable().optional(),
        roomsBooked: z
          .number({ error: '予約室数は数値で入力してください' })
          .int('予約室数は整数で入力してください')
          .min(0, '予約室数は0以上で入力してください'),
      }).strict()
    )
    .min(1, '取り込む行がありません')
    .max(MAX_BOOKING_CURVE_IMPORT_ROWS, `1回に取り込めるのは${MAX_BOOKING_CURVE_IMPORT_ROWS}行までです`),
}).strict()
export type ImportBookingCurveInput = z.infer<typeof importBookingCurveSchema>

// 口コミ評価点の取り込み（F-ANA-04 / R-4-4）。取得日は月ごとの観測値として扱い、同じ月・取得元は上書きする
export const importReviewScoresSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        capturedDate: importDateSchema,
        source: z.string().trim().min(1, '取得元は必須です').max(100, '取得元は100文字以内で入力してください'),
        score: z.number({ error: '評価点は数値で入力してください' }).min(1, '評価点は1以上で入力してください').max(5, '評価点は5以下で入力してください'),
        reviewCount: z.number({ error: '口コミ件数は数値で入力してください' }).int('口コミ件数は整数で入力してください').min(0, '口コミ件数は0以上で入力してください').nullable().optional(),
      }).strict()
    )
    .min(1, '取り込む行がありません')
    .max(MAX_IMPORT_ROWS, `1回に取り込めるのは${MAX_IMPORT_ROWS}行までです`),
}).strict()

/**
 * 予約明細の取り込み（D-13 — 過去の予約の推移を作る推奨の方法）。stayFrom〜stayTo の泊にかかる予約をすべて含めて送る
 * （月ごとに分けて送れるよう、範囲は62日まで）。明細から宿泊日 × 残日数の予約室数を作って予約積上に入れる
 */
export const MAX_RESERVATION_IMPORT_ROWS = 10000
export const MAX_RESERVATION_IMPORT_BATCH_COUNT = 32
export const MAX_RESERVATION_IMPORT_BATCH_ROWS = 70000
export const MAX_RESERVATION_IMPORT_BATCH_RANGE_DAYS = 400

const reservationImportRowSchema = z.object({
  bookedDate: importDateSchema,
  checkInDate: importDateSchema,
  nights: z.number().int('泊数は整数で入力してください').min(1, '泊数は1以上で入力してください').max(60, '泊数は60泊までです'),
  rooms: z.number().int('室数は整数で入力してください').min(1, '室数は1以上で入力してください'),
  cancelledDate: importDateSchema.nullable().optional(),
  // 任意の項目（予約動向・利用人数別の集計に使う — D-13）
  reservationCode: z.string().trim().max(100).nullable().optional(),
  guests: z.number().int('宿泊人数は整数で入力してください').min(0, '宿泊人数は0以上で入力してください').nullable().optional(),
  revenue: z.number().min(0, '室料は0以上で入力してください').nullable().optional(),
  channel: z.string().trim().max(100).nullable().optional(),
  // 部屋タイプ・個人/団体・COMP/ハウスユース・ノーショー・集計コード（はいむるぶし導入計画 P1-1・4・5・8・11）
  roomTypeCode: z.string().trim().max(50).nullable().optional(),
  segment: z.enum(['INDIVIDUAL', 'GROUP']).optional(),
  groupType: z.string().trim().max(50).nullable().optional(),
  groupCode: z.string().trim().max(100).nullable().optional(),
  usage: z.enum(['SALE', 'COMP', 'HOUSE_USE']).optional(),
  noShow: z.boolean().optional(),
  market: z.string().trim().max(50).nullable().optional(),
  source: z.string().trim().max(50).nullable().optional(),
  region: z.string().trim().max(50).nullable().optional(),
}).strict().refine(r => r.segment === 'GROUP' || (!r.groupType && !r.groupCode), {
  path: ['segment'], message: '団体種別・団体コードがある場合は団体を指定してください',
})

const reservationImportObjectSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  // replace（既定）: 範囲にかかる明細を全部入れ替える。upsert: 予約番号で更新・追加し、送らなかった明細は残す（P1-6）
  mode: z.enum(['replace', 'upsert']).optional(),
  stayFrom: importDateSchema,
  stayTo: importDateSchema,
  rows: z.array(reservationImportRowSchema).max(MAX_RESERVATION_IMPORT_ROWS, `1回に取り込めるのは${MAX_RESERVATION_IMPORT_ROWS}行までです`),
}).strict()

const reservationImportRangeValid = (d: { stayFrom: string; stayTo: string }) =>
  d.stayFrom <= d.stayTo && (Date.parse(d.stayTo) - Date.parse(d.stayFrom)) / 86_400_000 <= 62

export const importReservationsSchema = reservationImportObjectSchema
  .extend({
    rows: z
      .array(reservationImportRowSchema)
      .min(1, '取り込む行がありません')
      .max(MAX_RESERVATION_IMPORT_ROWS, `1回に取り込めるのは${MAX_RESERVATION_IMPORT_ROWS}行までです`),
  })
  .refine(reservationImportRangeValid, {
    ...ifFieldsValid,
    path: ['stayTo'],
    message: '宿泊日の範囲は62日以内で、開始が終了より前になるように指定してください',
  })
export type ImportReservationsInput = z.infer<typeof importReservationsSchema>

/** 分割して送る予約明細の印。全部そろってから1回の論理取り込みとして扱う（transactional import — P0-5） */
const reservationImportBatchSchema = z.object({
  id: z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/, '分割取り込みのIDの形式が不正です'),
  chunkIndex: z.number().int().min(0),
  chunkCount: z.number().int().min(1).max(MAX_RESERVATION_IMPORT_BATCH_COUNT),
  // 分割前の論理取り込みの範囲。空の日をまたいで予約の推移を作り直すために、各chunkで同じ値を送る
  stayFrom: importDateSchema,
  stayTo: importDateSchema,
}).strict()

export const importReservationsWithBatchSchema = reservationImportObjectSchema
  .extend({
    rows: z
      .array(reservationImportRowSchema)
      .max(MAX_RESERVATION_IMPORT_ROWS, `1回に取り込めるのは${MAX_RESERVATION_IMPORT_ROWS}行までです`),
    batch: reservationImportBatchSchema.optional(),
  })
  .refine(reservationImportRangeValid, {
    ...ifFieldsValid,
    path: ['stayTo'],
    message: '分割するときも1回の範囲は62日以内で、開始が終了より前になるように指定してください',
  })
  .superRefine((d, ctx) => {
    if (!d.batch) {
      if (d.rows.length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rows'], message: '取り込む行がありません' })
      return
    }
    if (d.batch.chunkIndex >= d.batch.chunkCount) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['batch', 'chunkIndex'], message: 'chunkIndex は chunkCount より小さくしてください' })
    }
    if (
      d.batch.stayFrom > d.batch.stayTo
      || (Date.parse(d.batch.stayTo) - Date.parse(d.batch.stayFrom)) / 86_400_000 > MAX_RESERVATION_IMPORT_BATCH_RANGE_DAYS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['batch', 'stayTo'],
        message: `分割前の範囲は${MAX_RESERVATION_IMPORT_BATCH_RANGE_DAYS}日以内で、開始が終了より前になるように指定してください`,
      })
    }
    if (d.stayFrom < d.batch.stayFrom || d.stayTo > d.batch.stayTo) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['stayTo'], message: '分割した範囲は、分割前の範囲の中にしてください' })
    }
  })
export type ImportReservationsWithBatchInput = z.infer<typeof importReservationsWithBatchSchema>

// イベントの取り込み（外部需要動向の規定フォーム — 2026-10）。同じホテル・同じ名前・同じ開始日のイベントは上書きする
export const MAX_EVENT_IMPORT_ROWS = 500
export const importEventsSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'イベント名は必須です').max(200, 'イベント名は200文字以内で入力してください'),
        type: z.string().trim().min(1, '種別は必須です').max(50),
        startDate: importDateSchema,
        endDate: importDateSchema,
        location: z.string().trim().max(200).optional(),
        expectedImpact: z.enum(['high', 'medium', 'low'], { error: '影響度は 高・中・低 のいずれかで入力してください' }).optional(),
        description: z.string().trim().max(2000).optional(),
        excludeFromHistory: z.boolean().optional(),
      }).strict()
    )
    .min(1, '取り込む行がありません')
    .max(MAX_EVENT_IMPORT_ROWS, `1回に取り込めるのは${MAX_EVENT_IMPORT_ROWS}行までです`),
}).strict()

// ======================================
// 周辺の新規ホテル（外部需要動向 — 2026-10）
// ======================================

const newHotelFieldsSchema = z.object({
  name: z.string().trim().min(1, 'ホテル名は必須です').max(200, 'ホテル名は200文字以内で入力してください'),
  rooms: z.number({ error: '客室数は数値で入力してください' }).int('客室数は整数で入力してください').min(1, '客室数は1以上で入力してください').max(10000).nullable().optional(),
  category: z.string().trim().max(50).nullable().optional(),
  location: z.string().trim().max(200).nullable().optional(),
  distanceKm: z.number({ error: '距離は数値で入力してください' }).min(0, '距離は0以上で入力してください').max(1000).nullable().optional(),
  expectedImpact: z.enum(['high', 'medium', 'low'], { error: '影響度は 高・中・低 のいずれかで入力してください' }).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
})

export const createNewHotelSchema = newHotelFieldsSchema.extend({
  hotelId: entityIdSchema,
  openingDate: dateOnlyInputSchema,
})

export const updateNewHotelSchema = newHotelFieldsSchema
  .extend({ openingDate: dateOnlyInputSchema })
  .partial()
  .refine((data) => Object.keys(data).length > 0, { ...ifFieldsValid, message: '更新する項目がありません' })

export const MAX_NEW_HOTEL_IMPORT_ROWS = 500
// 取り込み: 同じ名前・同じ開業日の行は上書きする
export const importNewHotelsSchema = z.object({
  hotelId: entityIdSchema,
  dryRun: z.boolean().optional(),
  rows: z
    .array(newHotelFieldsSchema.extend({ openingDate: importDateSchema }).strict())
    .min(1, '取り込む行がありません')
    .max(MAX_NEW_HOTEL_IMPORT_ROWS, `1回に取り込めるのは${MAX_NEW_HOTEL_IMPORT_ROWS}行までです`),
}).strict()

// ======================================
// 初期設定を速くする仕組み（#13）
// ======================================

export const integrationKindSchema = z.enum(['PMS', 'SITE_CONTROLLER'])

export const upsertIntegrationSchema = z.object({
  hotelId: entityIdSchema,
  kind: integrationKindSchema,
  product: z.string().trim().min(1, '製品名は必須です').max(100),
  connectionMethod: z.string().trim().max(200).nullable().optional(),
  status: z.enum(['PLANNED', 'TESTING', 'ACTIVE']),
  note: z.string().trim().max(1000).nullable().optional(),
})

export const integrationKindParamSchema = z.object({ kind: integrationKindSchema })

// 取得 PC からの実行の報告（#141・#144）。成功・失敗・中断（PMS の夜間バッチが終わっていないなど）
export const integrationRunReportSchema = z
  .object({
    monitor: z.literal('DGAP_LOGON').optional(),
    hotelId: entityIdSchema,
    status: z.enum(['SUCCEEDED', 'FAILED', 'ABORTED']),
    startedAt: z.string().datetime({ offset: true, message: '開始日時は ISO 8601 形式で入力してください' }).optional(),
    finishedAt: z.string().datetime({ offset: true, message: '終了日時は ISO 8601 形式で入力してください' }).optional(),
    // 何が起きたかの要約（予約の中身や個人情報は入れない）
    message: z.string().trim().max(500, 'メッセージは500文字以内にしてください').optional(),
  })
  .strict()
  .refine((d) => !d.startedAt || !d.finishedAt || Date.parse(d.startedAt) <= Date.parse(d.finishedAt), {
    ...ifFieldsValid,
    path: ['finishedAt'],
    message: '終了日時は開始日時より後にしてください',
  })

// 受信の記録の一覧（設定タブ）
export const integrationRunsQuerySchema = z.object({
  hotelId: entityIdSchema,
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

// 連携キー（#141 — 受け口の最小版）。発行は ADMIN（と運営）だけ
export const createIntegrationKeySchema = z.object({
  hotelId: entityIdSchema,
  name: z.string().trim().min(1, '名前は必須です').max(100, '名前は100文字以内で入力してください'),
  // 有効期限（日数）。省略すると期限なし（失効させるまで使える）
  expiresInDays: z.number().int('日数は整数で入力してください').min(1, '1日以上で入力してください').max(730, '有効期限は730日までです').optional(),
})

export const copyHotelSettingsSchema = z.object({
  hotelId: entityIdSchema,
  sourceHotelId: entityIdSchema,
  items: z
    .array(z.enum(['roomTypes', 'priceRanks', 'strategy']))
    .min(1, '複製する項目を選んでください')
    .refine((items) => new Set(items).size === items.length, '同じ項目が重複しています'),
})

// 初期設定シート（Excel）の取り込み（#13）。ファイルは base64 で受け取る（express.json の 1mb に収まる大きさ）
export const importSetupWorkbookSchema = z.object({
  partial: z.boolean().optional(),
  dryRun: z.boolean().optional(),
  fileBase64: z
    .string()
    .min(1, 'ファイルが空です')
    .max(900_000, 'ファイルが大きすぎます（約650KBまで）')
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'ファイルの形式が正しくありません'),
}).strict()

// ======================================
// Platform（運営）Validators（#81）
// ======================================

const createTenantSchemaBase = z.object({
  name: z.string().trim().min(1, 'テナント名は必須です').max(200),
  // URL やログに出す識別子。小文字英数字とハイフン
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/, 'コードは小文字英数字とハイフンの3〜50文字で入力してください'),
})
export const createTenantSchema = createTenantSchemaBase

/** テナント一覧。監査ログの対象を選ぶときだけ includeTrials=true でトライアルも含める */
export const platformTenantsQuerySchema = z.object({
  includeTrials: z.enum(['true', 'false']).optional(),
})

/**
 * 新しいテナントの立ち上げ（D-13 / R-3-8）。テナント・最初のホテル・テナント管理者を1回で作る（運営のみ）。
 * 途中で失敗したら何も残さない
 */
export const provisionTenantSchema = z.object({
  tenant: createTenantSchemaBase,
  admin: z.object({
    email: z.string().trim().toLowerCase().email('メールアドレスの形式が不正です'),
    name: z.string().trim().min(1, '氏名は必須です').max(100),
  }),
  hotel: hotelBaseSchema
    .omit({ tenantId: true })
    .extend({
      weekendDays: weekendDaysSchema.optional(),
      saleOpenDaysBefore: saleOpenDaysBeforeSchema,
      weatherAreaCode: weatherAreaCodeSchema,
      openedOn: dateOnlyInputSchema.nullable().optional(),
    })
    .refine(municipalityMatchesPrefecture, municipalityMismatch),
})
export type ProvisionTenantInput = z.infer<typeof provisionTenantSchema>

export const updateTenantSchema = z
  .object({
    name: z.string().trim().min(1, 'テナント名は必須です').max(200).optional(),
    // false で契約停止。所属ユーザーは次のリクエストから 401 になる（#78）
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { ...ifFieldsValid, message: '更新する項目を指定してください' })

// ======================================
// IP Restriction Validators（#12）
// ======================================

const ipAllowEntrySchema = z.object({
  cidr: z
    .string()
    .trim()
    .refine((v) => parseCidr(v) !== null, 'IP アドレスか範囲（例: 203.0.113.10、203.0.113.0/24）で入力してください'),
  label: z.string().trim().max(50).nullable().optional().transform((v) => (v ? v : null)),
})

export const updateIpRestrictionSchema = z.object({
  enabled: z.boolean(),
  entries: z.array(ipAllowEntrySchema).max(MAX_IP_ALLOW_ENTRIES, `登録できるのは${MAX_IP_ALLOW_ENTRIES}件までです`),
})

// ======================================
// Trial Validators（トライアル — 運営専用）
// ======================================

// トライアルの期限は1〜90日（services/trialsService.ts の TRIAL_MAX_DAYS と同じ）
const trialDaysSchema = z.number().int().min(1, '1日以上にしてください').max(90, '90日以内にしてください')

export const createTrialSchema = z.object({
  // 渡し先（販売店名・ホテル名）。テナント名とログインユーザー名に使う
  name: z.string().trim().min(1, '名前は必須です').max(100),
  kind: z.enum(['DEALER', 'PROSPECT_HOTEL']),
  days: trialDaysSchema.default(30),
  note: z.string().trim().max(500).nullable().optional(),
  // 省略すると trial-xxxxxx@TRIAL_LOGIN_DOMAIN を自動で作る
  loginEmail: z.string().trim().toLowerCase().email('有効なメールアドレスを入力してください').optional(),
})

export const updateTrialSchema = z
  .object({
    name: z.string().trim().min(1, '名前は必須です').max(100).optional(),
    note: z.string().trim().max(500).nullable().optional(),
    // false で停止（期限内でも使えなくする）、true で再開
    isActive: z.boolean().optional(),
    // 期限を延ばす日数。期限切れなら今日から数える
    extendDays: trialDaysSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { ...ifFieldsValid, message: '更新する項目を指定してください' })

// ======================================
// Room Type Validators（#81）
// ======================================

export const createRoomTypeSchema = z.object({
  hotelId: entityIdSchema,
  name: z.string().trim().min(1, '部屋タイプ名は必須です').max(100),
  // PMS の部屋タイプコードと突き合わせるための識別子。大文字小文字は区別しない（保存時に大文字へ揃える）
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,30}$/, 'コードは英数字・ハイフン・アンダースコアの30文字以内で入力してください')
    .transform((v) => v.toUpperCase()),
  capacity: z.number().int().min(1, '定員は1以上である必要があります').max(20),
  count: z.number().int().min(1, '室数は1以上である必要があります').max(10000),
  sortOrder: z.number().int().min(0).max(1000).optional(),
})

export const updateRoomTypeSchema = createRoomTypeSchema
  .omit({ hotelId: true })
  .partial()
  .refine((data) => Object.keys(data).length > 0, { ...ifFieldsValid, message: '更新する項目を指定してください' })

// ======================================
// User Management Validators（N-3）
// ======================================

export const updateUserSchema = z
  .object({
    name: z.string().min(1, '名前は必須です').max(100).optional(),
    // 運営（PLATFORM_ADMIN）への昇格を許すのは運営だけ。usersService.updateUserService が検証する（#62）
    role: z.enum(['PLATFORM_ADMIN', 'ADMIN', 'MANAGER', 'OPERATOR']).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    ...ifFieldsValid,
    message: '更新する項目を指定してください',
  })

// ======================================
// Alert Validators（N-4）
// ======================================

/**
 * アラートの状態遷移（N-4）。OPEN へ戻す操作は用意しない
 * （検知は自動、解決は人手という運用のため、手動で未対応に戻す必要がない）。
 */
export const updateAlertStatusSchema = z.object({
  hotelId: entityIdSchema,
  status: z.enum(['ACKNOWLEDGED', 'RESOLVED'], {
    error: 'ステータスは ACKNOWLEDGED または RESOLVED を指定してください',
  }),
})

// ======================================
// Query Validators
// ======================================

export const hotelIdQuerySchema = z.object({
  hotelId: entityIdSchema,
})

/** 月別需要指数（D-13）。今月から months か月分（既定 6） */
export const demandIndexQuerySchema = z.object({
  hotelId: entityIdSchema,
  months: z.coerce.number().int().min(1).max(12).default(6),
})

/**
 * アラート一覧のクエリ（F-DASH-05）
 * minLevel: この値以上の重要度のみ返す。ダッシュボードは4（Level 5・4のみ表示）
 */
export const alertsQuerySchema = z.object({
  hotelId: entityIdSchema,
  minLevel: z.coerce.number().int().min(1).max(5).optional(),
})

export const monthQuerySchema = z.object({
  hotelId: entityIdSchema,
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
})

// フリー分析（GET /analysis/free — 予約明細から。D-13）。日付は軸1だけ（クロスすると表が大きくなりすぎる）
export const FREE_ANALYSIS_AXES = ['channel', 'booking', 'guests', 'roomType', 'segment', 'dayofweek', 'date'] as const
export const FREE_ANALYSIS_METRICS = ['rooms', 'occupancy', 'adr', 'revpar', 'revenue', 'bookings'] as const
export const segmentCurvesQuerySchema = monthQuerySchema.extend({ by: z.enum(['channel', 'roomType']) })
export type SegmentCurvesQuery = z.infer<typeof segmentCurvesQuerySchema>
export const freeAnalysisQuerySchema = monthQuerySchema
  .extend({
    axis1: z.enum(FREE_ANALYSIS_AXES),
    axis2: z.enum(FREE_ANALYSIS_AXES.filter((a) => a !== 'date') as ['channel', 'booking', 'guests', 'roomType', 'segment', 'dayofweek']).optional(),
    metric: z.enum(FREE_ANALYSIS_METRICS),
  })
  .refine((q) => q.axis1 !== q.axis2, { message: '分析軸1と分析軸2は別のものを選んでください', path: ['axis2'] })
export type FreeAnalysisQuery = z.infer<typeof freeAnalysisQuerySchema>

/**
 * 日別価格カレンダー（GET /pricing/calendar）。roomTypeId を省くと ALL（全タイプの合計）、
 * 指定するとそのタイプの数値（2026-10-24 の画面修正: 現在・推奨料金ランクの上のタイプ切り替え）
 */
export const pricingCalendarQuerySchema = monthQuerySchema.extend({
  roomTypeId: entityIdSchema.optional(),
})

export const yearQuerySchema = z.object({
  hotelId: entityIdSchema,
  year: z.coerce.number().int().min(2020).max(2100),
})

/**
 * 対象年月を body で受け取る操作系（N-5: スナップショット取得・着地シミュレーション再計算）。
 * クエリ版と違い型変換（coerce）は行わず、JSON の数値のみを受け付ける。
 */
export const monthTargetSchema = z.object({
  hotelId: entityIdSchema,
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
})

// 在庫表（F-DASH-08）: start から days 日。比較時点は今日 − compareDays（前日・1週間前・1か月前）
export const inventoryQuerySchema = z.object({
  hotelId: z.string().min(1),
  start: dateOnlyInputSchema,
  days: z.coerce.number().int().min(1).max(31).default(14),
  compareDays: z.coerce.number().int().min(1).max(90).default(7),
})
export type InventoryQuery = z.infer<typeof inventoryQuerySchema>

/** 伸び率の高いサイト（ダッシュボード）。直近 days 日とその前の days 日を比べる */
export const channelGrowthQuerySchema = z.object({
  hotelId: z.string().min(1),
  days: z.coerce.number().int().min(1).max(31).default(7),
})
export type ChannelGrowthQuery = z.infer<typeof channelGrowthQuerySchema>

export const kpiComparisonQuerySchema = monthQuerySchema.extend({
  baseDate: dateOnlyInputSchema.optional(),
})

export const aiSummaryQuerySchema = z.object({
  hotelId: entityIdSchema,
  section: z.string().max(50).optional(),
})

export const bookingCurveQuerySchema = z.object({
  hotelId: entityIdSchema,
  date: dateOnlyInputSchema,
})

// 日のAI分析（2026-10）: 日の詳細と日単位のシミュレーション
export const dayInsightQuerySchema = z.object({
  hotelId: entityIdSchema,
  date: dateOnlyInputSchema,
})

export const daySimulationQuerySchema = z.object({
  hotelId: entityIdSchema,
  date: dateOnlyInputSchema,
  // 指定するとそのランクでも試算する
  rank: z.coerce.number().int().min(1, 'ランクは1以上です').max(MAX_PRICE_RANKS, `ランクは${MAX_PRICE_RANKS}以下です`).optional(),
})

export const competitorPricesQuerySchema = z.object({
  hotelId: entityIdSchema,
  startDate: dateOnlyInputSchema,
  endDate: dateOnlyInputSchema,
}).refine(data => data.startDate <= data.endDate, {
  ...ifFieldsValid,
  message: '開始日は終了日以前である必要があります',
}).refine(data => withinMaxRange(data.startDate, data.endDate), {
  ...ifFieldsValid,
  message: `期間は${MAX_QUERY_RANGE_DAYS}日以内で指定してください`,
})

// ======================================
// Reports Validators（F-REP-01/02）
// ======================================

export const monthlyReportQuerySchema = z.object({
  hotelId: entityIdSchema,
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  format: z.enum(['pdf', 'excel', 'csv']),
})

/** 期間レポート（四半期・年次・カスタム）。開始の年月から months か月（24か月まで） */
export const periodReportQuerySchema = z.object({
  hotelId: entityIdSchema,
  fromYear: z.coerce.number().int().min(2020).max(2100),
  fromMonth: z.coerce.number().int().min(1).max(12),
  months: z.coerce.number().int().min(1).max(24, '期間は24か月までにしてください'),
  format: z.enum(['pdf', 'excel', 'csv']),
  kind: z.enum(['quarterly', 'annual', 'custom']).optional(),
})

// ======================================
// Forecast Validators（F-DP-05 / F-DP-03）
// ======================================

// 再計算できる期間の上限（C-3）。1日1行を書き込むため、無制限だと
// 1リクエストで何万行も生成でき DB とレスポンス時間を圧迫する。
export const MAX_FORECAST_RANGE_DAYS = 366

export const recomputeForecastSchema = z.object({
  hotelId: entityIdSchema,
  startDate: dateOnlyInputSchema.optional(),
  endDate: dateOnlyInputSchema.optional(),
}).superRefine((data, ctx) => {
  // 需要予測は未来の価格を決めるためのもの。過去日を指定すると確定済み実績の
  // 期間の AI 推奨を書き換えてしまうため、開始日は本日（JST）以降に限る（C-3）
  const start = data.startDate ? dateOnly(data.startDate) : todayJst()
  if (data.startDate && start < todayJst()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      params: ifFieldsValid.params,
      path: ['startDate'],
      message: '開始日は本日以降の日付を指定してください',
    })
    return
  }

  if (!data.endDate) return
  const end = dateOnly(data.endDate)

  if (end < start) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      params: ifFieldsValid.params,
      path: ['endDate'],
      message: '開始日は終了日以前である必要があります',
    })
    return
  }

  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
  if (days > MAX_FORECAST_RANGE_DAYS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      params: ifFieldsValid.params,
      path: ['endDate'],
      message: `再計算できる期間は最大${MAX_FORECAST_RANGE_DAYS}日です`,
    })
  }
}, { when: ifFieldsValid.when })

// 重み付けは合計100%（F-DP-02）
const rankBoundSchema = z.number().int().min(1).max(MAX_PRICE_RANKS)

export const updateStrategySchema = z.object({
  hotelId: entityIdSchema,
  // 重みは3つ揃えて送るか、まったく送らない（推奨の調整だけを保存する場合 — #17）
  weightOccupancy: z.number().int().min(0).max(100).optional(),
  weightAdr: z.number().int().min(0).max(100).optional(),
  weightCompetitor: z.number().int().min(0).max(100).optional(),
  // 推奨ランクの調整（#17）。省略した項目は変更しない
  competitorOccupancy: z.union([z.literal(1), z.literal(2)]).nullable().optional(),
  competitorOffsetPct: z.number().int().min(-30, '競合との価格差は-30%以上で指定してください').max(30, '競合との価格差は+30%以下で指定してください').optional(),
  minRank: rankBoundSchema.nullable().optional(),
  maxRank: rankBoundSchema.nullable().optional(),
  maxDailyRankChange: z.number().int().min(1).max(MAX_PRICE_RANKS).nullable().optional(),
  hysteresisRanks: z.number().int().min(0).max(5).optional(),
  // 日のタイプの優先モデルで日ごとに重みを寄せるか（2026-10）
  dayModelAdjust: z.boolean().optional(),
  // 日単位のシミュレーションの価格弾力性（価格1%あたりの予約の増減 %）
  priceElasticity: z.number().min(0, '価格弾力性は0以上で指定してください').max(3, '価格弾力性は3以下で指定してください').optional(),
}).refine(data => {
  const weights = [data.weightOccupancy, data.weightAdr, data.weightCompetitor]
  if (weights.every((w) => w === undefined)) return true
  return weights.every((w) => w !== undefined) && weights.reduce<number>((sum, w) => sum + (w ?? 0), 0) === 100
}, {
  ...ifFieldsValid,
  message: '重み付けの合計は100%である必要があります',
}).refine(data => data.minRank == null || data.maxRank == null || data.minRank <= data.maxRank, {
  ...ifFieldsValid,
  message: '推奨ランクの下限は上限以下にしてください',
  path: ['minRank'],
})

// 推奨を固定する期間（#17 のガードレール③）
// 期間・曜日ごとの価格の幅（推奨ランクの下限・上限 — D-11）
const rankSchema = z.number().int().min(1, 'ランクは1以上です').max(MAX_PRICE_RANKS, `ランクは${MAX_PRICE_RANKS}以下です`)
export const createPriceBoundSchema = z.object({
  hotelId: entityIdSchema,
  startDate: dateOnlyInputSchema,
  endDate: dateOnlyInputSchema,
  // 0=日〜6=土。空（省略）なら期間内の全日
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([])
    .refine((days) => new Set(days).size === days.length, { message: '曜日が重複しています' }),
  minRank: rankSchema.nullable().optional(),
  maxRank: rankSchema.nullable().optional(),
  reason: z.string().max(200).optional(),
}).refine(data => data.startDate <= data.endDate, {
  ...ifFieldsValid,
  message: '開始日は終了日以前である必要があります',
}).refine(data => withinMaxRange(data.startDate, data.endDate), {
  ...ifFieldsValid,
  message: `期間は${MAX_QUERY_RANGE_DAYS}日以内で指定してください`,
}).refine(data => data.minRank != null || data.maxRank != null, {
  ...ifFieldsValid,
  message: '下限か上限の少なくとも一方を指定してください',
}).refine(data => data.minRank == null || data.maxRank == null || data.minRank <= data.maxRank, {
  ...ifFieldsValid,
  message: '下限は上限以下にしてください',
})

export const createPricingLockSchema = z.object({
  hotelId: entityIdSchema,
  startDate: dateOnlyInputSchema,
  endDate: dateOnlyInputSchema,
  reason: z.string().max(200).optional(),
}).refine(data => data.startDate <= data.endDate, {
  ...ifFieldsValid,
  message: '開始日は終了日以前である必要があります',
}).refine(data => withinMaxRange(data.startDate, data.endDate), {
  ...ifFieldsValid,
  message: `期間は${MAX_QUERY_RANGE_DAYS}日以内で指定してください`,
})

// ======================================
// User Preference Validators（#51-2）
// ======================================

// フロントエンドの表示項目キーと一致させる（services/preferencesService.ts の DASHBOARD_KPI_KEYS）
const dashboardKpiItemSchema = z.enum([
  'roomRevenue',
  'soldRooms',
  'adr',
  'occupancyRate',
  'revPar',
  'guests',
  'dor',
  'guestUnitPrice',
])

// ---- セグメント別クロス分析（分析タブ） ----
export const CROSS_KEY_VALUES = ['channel', 'region', 'segment', 'roomType', 'typeGroup', 'market', 'source'] as const
export const segmentCrossQuerySchema = z
  .object({
    hotelId: entityIdSchema,
    from: importDateSchema,
    to: importDateSchema,
    key: z.enum(CROSS_KEY_VALUES),
    scope: z.enum(['individual', 'group', 'total']).default('total'),
    cancelled: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    includeRoomType: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  })
  .refine((d) => d.from <= d.to, { ...ifFieldsValid, path: ['to'], message: '終了日は開始日以降にしてください' })
  .refine((d) => (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000 <= 366, { ...ifFieldsValid, path: ['to'], message: '期間は1年以内にしてください' })
export type SegmentCrossQuery = z.infer<typeof segmentCrossQuerySchema>

const crossAnalysisItemSchema = z.object({
  selection: z.enum(['全体', '主要チャネルまで', 'カスタム選択']),
  showRooms: z.boolean(),
  showGuests: z.boolean(),
  showADR: z.boolean(),
  showReservations: z.boolean(),
  individualGroupTotal: z.enum(['individual', 'group', 'total']),
  includeRoomType: z.boolean().optional(),
  /** 「その他」の分析キー（マーケット・ソース・部屋タイプなど） */
  otherKey: z.enum(CROSS_KEY_VALUES).optional(),
})
export const analysisPreferenceSchema = z.object({
  dateFrom: importDateSchema,
  dateTo: importDateSchema,
  displayMode: z.enum(['table', 'graph']),
  graphType: z.enum(['total', 'daily']),
  channelAnalysis: crossAnalysisItemSchema,
  regionAnalysis: crossAnalysisItemSchema,
  groupAnalysis: crossAnalysisItemSchema,
  cancelAnalysis: crossAnalysisItemSchema,
  otherAnalysis: crossAnalysisItemSchema,
  reservationTypeView: z.enum(['reservation', 'group']),
  includeBatch: z.boolean(),
})
export const updateAnalysisPreferenceSchema = z
  .object({ hotelId: entityIdSchema, analysis: analysisPreferenceSchema })
  .refine((d) => d.analysis.dateFrom <= d.analysis.dateTo, { ...ifFieldsValid, path: ['analysis', 'dateTo'], message: '終了日は開始日以降にしてください' })
export type AnalysisPreference = z.infer<typeof analysisPreferenceSchema>
export type UpdateAnalysisPreferenceInput = z.infer<typeof updateAnalysisPreferenceSchema>

export const updatePreferencesSchema = z.object({
  hotelId: entityIdSchema,
  dashboard: z.object({
    showTopSitesSection: z.boolean(),
    // 全部外すと進捗表が空になるため最低1件必須
    kpiItems: z.array(dashboardKpiItemSchema).min(1, '表示する指標を1つ以上選択してください'),
  }),
})

// ======================================
// Type Exports
// ======================================

export type LoginInput = z.infer<typeof loginSchema>
export type MfaCodeInput = z.infer<typeof mfaCodeSchema>
export type MfaEnableInput = z.infer<typeof mfaEnableSchema>
export type MfaDisableInput = z.infer<typeof mfaDisableSchema>
export type RegisterInput = z.infer<typeof registerSchema>
export type CreateHotelInput = z.infer<typeof createHotelSchema>
export type CreatePriceRankInput = z.infer<typeof createPriceRankSchema>
export type UpdateHotelInput = z.infer<typeof updateHotelSchema>
export type CreateEventInput = z.infer<typeof createEventSchema>
export type UpdateEventInput = z.infer<typeof updateEventSchema>
export type UpdateHotelSettingsInput = z.infer<typeof updateHotelSettingsSchema>
export type MonthlyReportQueryInput = z.infer<typeof monthlyReportQuerySchema>
export type RecomputeForecastInput = z.infer<typeof recomputeForecastSchema>
export type BudgetMonthInput = z.infer<typeof budgetMonthSchema>
export type UpsertBudgetsInput = z.infer<typeof upsertBudgetsSchema>
export type UpdateStrategyInput = z.infer<typeof updateStrategySchema>
export type CreatePricingLockInput = z.infer<typeof createPricingLockSchema>
export type CreatePriceBoundInput = z.infer<typeof createPriceBoundSchema>
export type CreateCompetitorInput = z.infer<typeof createCompetitorSchema>
export type UpdateCompetitorInput = z.infer<typeof updateCompetitorSchema>
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>
export type PlatformAuditLogQuery = z.infer<typeof platformAuditLogQuerySchema>
export type ImportDailyDataInput = z.infer<typeof importDailyDataSchema>
export type ImportDailyRoomDataInput = z.infer<typeof importDailyRoomDataSchema>
export type ImportOtaChannelDataInput = z.infer<typeof importOtaChannelDataSchema>
export type SetDayClassInput = z.infer<typeof setDayClassSchema>
export type DayClassesQuery = z.infer<typeof dayClassesQuerySchema>
export type CreateRoomClosureInput = z.infer<typeof createRoomClosureSchema>
export type UpdateRoomClosureInput = z.infer<typeof updateRoomClosureSchema>
export type RoomClosuresQuery = z.infer<typeof roomClosuresQuerySchema>
export type ImportRoomClosuresInput = z.infer<typeof importRoomClosuresSchema>
export type GroupBookingInput = z.infer<typeof groupBookingSchema>
export type GroupBookingsQuery = z.infer<typeof groupBookingsQuerySchema>
export type ImportGroupBookingsInput = z.infer<typeof importGroupBookingsSchema>
export type SalesChannelInput = z.infer<typeof salesChannelSchema>
export type OtaPromotionInput = z.infer<typeof otaPromotionSchema>
export type OtaPromotionsQuery = z.infer<typeof otaPromotionsQuerySchema>
export type OtaAccountInput = z.infer<typeof otaAccountSchema>
export type ImportOtaPromotionsInput = z.infer<typeof importOtaPromotionsSchema>
export type ImportCompetitorPricesInput = z.infer<typeof importCompetitorPricesSchema>
export type ImportOtbInput = z.infer<typeof importOtbSchema>
export type ImportReviewScoresInput = z.infer<typeof importReviewScoresSchema>
export type ImportEventsInput = z.infer<typeof importEventsSchema>
export type CreateNewHotelInput = z.infer<typeof createNewHotelSchema>
export type UpdateNewHotelInput = z.infer<typeof updateNewHotelSchema>
export type ImportNewHotelsInput = z.infer<typeof importNewHotelsSchema>
export type UpsertIntegrationInput = z.infer<typeof upsertIntegrationSchema>
export type CreateIntegrationKeyInput = z.infer<typeof createIntegrationKeySchema>
export type IntegrationRunReportInput = z.infer<typeof integrationRunReportSchema>
export type IntegrationRunsQuery = z.infer<typeof integrationRunsQuerySchema>
export type CopyHotelSettingsInput = z.infer<typeof copyHotelSettingsSchema>
export type ImportSetupWorkbookInput = z.infer<typeof importSetupWorkbookSchema>
export type CreateTenantInput = z.infer<typeof createTenantSchema>
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>
export type PlatformTenantsQuery = z.infer<typeof platformTenantsQuerySchema>
export type UpdateIpRestrictionInput = z.infer<typeof updateIpRestrictionSchema>
export type CreateTrialInputBody = z.infer<typeof createTrialSchema>
export type UpdateTrialInputBody = z.infer<typeof updateTrialSchema>
export type CreateRoomTypeInput = z.infer<typeof createRoomTypeSchema>
export type UpdateRoomTypeInput = z.infer<typeof updateRoomTypeSchema>
export type UpdateUserInput = z.infer<typeof updateUserSchema>
export type UpdateAlertStatusInput = z.infer<typeof updateAlertStatusSchema>
export type MonthTargetInput = z.infer<typeof monthTargetSchema>
export type UpdatePreferencesInput = z.infer<typeof updatePreferencesSchema>

// 利用状況の計測。固定イベントだけを許し、本文・入力値・自由記述は受け付けない。
export const usageEventSchema = z
  .object({
    hotelId: entityIdSchema,
    event: z.enum([
      'view_dashboard',
      'view_pricing',
      'view_analysis',
      'view_reports',
      'view_ai-summary',
      'view_settings',
      'pricing_saved',
      'report_exported',
      'chat_completed',
      'chat_sent',
      'chat_failed',
      'chat_retried',
    ]),
  })
  .strict()
export type UsageEventInput = z.infer<typeof usageEventSchema>

// 運営BFFからの利用状況照会。AGENCY の空配列は「担当なし」であり、全件とは区別する。
export const operationsUsageScopeSchema = z
  .object({
    actorId: z.string().min(1).max(200),
    role: z.enum(['PLATFORM_ADMIN', 'AGENCY']),
    tenantIds: z.array(entityIdSchema).max(1000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.role === 'AGENCY' && !value.tenantIds) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tenantIds'], message: '代理店の照会には担当テナントの配列が必要です' })
    }
  })
export type OperationsUsageScope = z.infer<typeof operationsUsageScopeSchema>

// AI チャット（D-13）。会話はブラウザが持ち、毎回まとめて送る（サーバーに会話を保存しない）
export const chatSchema = z.object({
  hotelId: entityIdSchema,
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().trim().min(1, 'メッセージを入力してください').max(2000, 'メッセージは2000文字以内で入力してください'),
      })
    )
    .min(1)
    .max(20, '会話が長すぎます。新しい会話を始めてください')
    .refine((list) => list[list.length - 1]?.role === 'user', '最後のメッセージは質問にしてください'),
  // 利用者が開いている画面（タブの表示名）と月。質問に日付・月が無いとき、この月の日ごとの材料を足す
  context: z
    .object({
      tab: z.string().trim().max(40).optional(),
      year: z.number().int().min(2000).max(2100).optional(),
      month: z.number().int().min(1).max(12).optional(),
    })
    .strict()
    .optional(),
})
export type ChatInput = z.infer<typeof chatSchema>

export const approveRanksSchema = monthQuerySchema.extend({
  expectedVersion: z.number().int().min(0),
  password: z.string().min(1).max(256),
  changes: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), roomTypeId: entityIdSchema, rank: z.number().int().min(1).max(MAX_PRICE_RANKS), keep: z.boolean().optional() }).strict()).min(1).max(1000),
}).strict()

export const bookingComparisonQuerySchema = monthQuerySchema.extend({ baseDate: dateOnlyInputSchema.refine(d => d <= todayJst() && d.getTime() >= todayJst().getTime() - 365 * 86400000, "比較日は過去365日以内を指定してください") })

// A full PMS observation is staged in chunks, then committed atomically (Task-readiness).
const nightlyCount = z.number().int().min(-100000).max(100000)
const nightlyAmount = z.number().int().min(-9999999999).max(9999999999)
const nightFields = z.object({
  operation: z.enum(['NEW','CHANGE','CANCEL','REINSTATE']),
  reservationCode: z.string().trim().min(1).max(100),
  recordedOn: importDateSchema,
  // 初期残高の作成日と実際の予約日を区別する。以降の更新は保存済みの予約日を引き継ぐ。
  bookedDate: importDateSchema.optional(),
  stayDate: importDateSchema,
  roomTypeCode: z.string().trim().min(1).max(50),
  rooms: nightlyCount,
  guests: nightlyCount,
  roomRevenueNet: nightlyAmount,
  mealRevenueNet: nightlyAmount,
  reservationRoute: z.string().max(100).regex(/^[^@\r\n]*$/),
  accountCode: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  channelCode: z.string().max(64).transform(code => code.split('/').map(part => part.trim()).join('/'))
    .pipe(channelCodeSchema).optional(),
  groupType: z.string().trim().min(1).max(50).optional(),
}).strict()
export const dgapNight = nightFields.refine(r => r.bookedDate === undefined ||
  (r.operation === 'NEW' && r.bookedDate <= r.recordedOn && r.bookedDate <= r.stayDate),
{ path: ['bookedDate'], message: '元の予約日は新規行に限り、記録日・宿泊日以前の日付を指定してください' }).refine(r => {
  const sign = r.operation === 'CANCEL' ? -1 : 1
  return r.rooms * sign > 0 && [r.guests, r.roomRevenueNet, r.mealRevenueNet].every(v => v * sign >= 0)
}, {message: '取消は負数、新規と変更は変更後の非負の残高で送信してください'})
export type DgapNight = z.infer<typeof dgapNight>
// One atomic night contains all charge lines. Cancellations use unsigned
// original amounts at the boundary; apply the sign once on normalisation.
const magnitude = z.number().int().min(0).max(9999999999)
const dgapV20 = nightFields.pick({
  operation:true, reservationCode:true, bookedDate:true, recordedOn:true, stayDate:true,
  roomTypeCode:true, accountCode:true, groupType:true,
}).extend({
  stayNightNo: z.number().int().min(1).max(401),
  checkInDate: importDateSchema,
  reservationRoute: z.string().min(1).max(300).regex(/^[^@\r\n]+$/),
  charges: z.array(z.object({
    chargeSeq: z.number().int().positive(), unitPrice: magnitude,
    guests: z.number().int().min(0).max(100000),
    roomGross:magnitude, roomTax:magnitude, mealGross:magnitude, mealTax:magnitude,
  }).strict().refine(c => c.roomGross >= c.roomTax && c.mealGross >= c.mealTax)).min(1).max(100),
  rooms: z.literal(1),
}).strict().refine(r => Date.parse(r.stayDate) - Date.parse(r.checkInDate) === (r.stayNightNo - 1)*86400000 &&
  r.charges.every((c,i) => c.chargeSeq === i+1), {message:'泊数目または明細順が不正です'})
export type DgapV20 = z.infer<typeof dgapV20>
const captureBase = z.object({
  hotelId: entityIdSchema,
  runId: z.string().trim().min(1).max(100),
  capturedAt: z.string().datetime({ offset: true }),
  stayFrom: importDateSchema,
  stayTo: importDateSchema,
  expectedChunks: z.number().int().min(1).max(24),
  chunkIndex: z.number().int().min(0).max(23),
})
export const reservationCaptureChunkSchema = z.discriminatedUnion('format', [
  captureBase.extend({ format: z.literal('FULL').optional(), rows: z.array(reservationImportRowSchema).max(10000) }).strict(),
  captureBase.extend({ format: z.literal('DGAP_V20'), rows: z.array(dgapV20).max(10000) }).strict(),
  captureBase.extend({ format: z.literal('DGAP_V12'), rows: z.array(dgapNight).max(10000) }).strict(),
]).refine((d) => d.chunkIndex < d.expectedChunks, { path: ['chunkIndex'], message: '分割番号が範囲外です' })
  .refine((d) => d.stayFrom <= d.stayTo && (Date.parse(d.stayTo) - Date.parse(d.stayFrom)) / 86_400_000 <= 400, { path: ['stayTo'], message: '対象期間は400日以内にしてください' })
export type ReservationCaptureChunkInput = z.infer<typeof reservationCaptureChunkSchema>
export const reservationCaptureCommitSchema = z.object({
  format: z.enum(['FULL','DGAP_V12','DGAP_V20']).optional(),
  hotelId: entityIdSchema,
  runId: z.string().trim().min(1).max(100),
  expectedRows: z.number().int().min(0).max(240000),
  complete: z.literal(true),
  // 先の予約が前回から半分未満に減った取得を、確かめたうえで確定する（全館休業・大口の取消など）
  confirmLargeDrop: z.boolean().optional(),
})
export type ReservationCaptureCommitInput = z.infer<typeof reservationCaptureCommitSchema>

// Complete date range from one TL rate group / room type. Missing dates cannot silently reuse old values.
export const siteControllerCaptureSchema = z.object({
  hotelId: entityIdSchema,
  runId: z.string().trim().min(1).max(100),
  source: z.literal('TL_LINCOLN'),
  capturedAt: z.string().datetime({ offset: true }),
  rateGroupCode: z.string().trim().min(1).max(100),
  roomTypeCode: z.string().trim().max(50).default(''),
  stayFrom: importDateSchema,
  stayTo: importDateSchema,
  complete: z.boolean(),
  dryRun: z.boolean().optional(),
  rows: z.array(z.object({
    date: importDateSchema,
    rankCode: z.string().trim().min(1).max(50).nullable(),
    price1P: z.number().int().min(0).max(10000000).nullable().optional(),
    price2P: z.number().int().min(0).max(10000000).nullable().optional(),
    price3P: z.number().int().min(0).max(10000000).nullable().optional(),
  }).strict()).min(1).max(401),
}).strict().refine(d => d.complete || d.dryRun === true, { path: ['complete'], message: '保存には全日分の確定が必要です' })
  .refine((d) => d.stayFrom <= d.stayTo && (Date.parse(d.stayTo) - Date.parse(d.stayFrom)) / 86400000 <= 400, { path: ['stayTo'], message: '対象期間は400日以内です' })
export type SiteControllerCaptureInput = z.infer<typeof siteControllerCaptureSchema>

export const dgapRmQuerySchema = z.object({
  hotelId: entityIdSchema,
  recordedOn: importDateSchema,
}).strict()
