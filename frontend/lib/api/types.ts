// バックエンドの API レスポンス・リクエストの型（#91 で lib/api.ts から分割）。
// 画面は @/lib/api から import する（このファイルを直接参照しない）。

import type {
  User,
  CompetitorOtaUrls,
  HotelType,
  RevenueBasis,
} from "@shared/types"

// ---- Response types (backend契約) ----

export interface LoginResult {
  user: User
  tokens: { accessToken: string; refreshToken: string }
}

/** GET /api/v1/auth/mfa — 本人の多要素認証（21-3・23-2） */
export interface MfaStatus {
  /** この環境で使えるか（サーバーに暗号化の鍵が設定されているか） */
  available: boolean
  enabled: boolean
  enabledAt: string | null
  recoveryCodesRemaining: number
}

/** POST /api/v1/auth/mfa/setup — 認証アプリに読ませる URI と、手で入れる鍵 */
export interface MfaSetup {
  secret: string
  otpauthUri: string
}

/** 1軸ぶんの比較結果（F-DASH-02）。比率は実績÷目標、目標未設定なら null */
export interface ComparisonAxis {
  budgetRevenue: number | null
  budgetRevenueRatio: number | null
  budgetAdr: number | null
  budgetAdrRatio: number | null
  budgetOccupancy: number | null
  budgetOccupancyRatio: number | null
  lastYearRevenue: number | null
  lastYearRevenueRatio: number | null
  lastYearAdr: number | null
  lastYearAdrRatio: number | null
  lastYearOccupancy: number | null
  lastYearOccupancyRatio: number | null
}

/** KPI進捗表に出す実績サマリー（F-DASH-01 の8指標＋集計日数） */
export interface ActualSummary {
  /** 室料の分かる日が無ければ null（未取り込みを 0円と見せない） */
  roomRevenue: number | null
  soldRooms: number | null
  /** 分母が 0 の指標は null（表示ルール A-10 — shared/pricing/kpi.ts） */
  adr: number | null
  occupancyRate: number | null
  revPar: number | null
  guests: number | null
  dor: number | null
  guestUnitPrice: number | null
  actualDays: number
  /** 期間のうち実績の無い日数（年度累計のみ。稼働率・REV-Per の分母から除いている — P2-2） */
  missingDays?: number
}

type AdrBucket = { roomRevenue?: number | null; adr: number | null; roomNights: number }

export interface DashboardKpi {
  segmentAdr?: {
    total: AdrBucket
    individual: AdrBucket
    group: AdrBucket
    unknownRoomNights: number
    unpricedRoomNights: number
    groupTypes: Array<AdrBucket & { groupType: string | null }>
  }
  budgetBridge?: { days: number; targetRevenue: number; gap: number; roomEffect: number; adrEffect: number } | null
  hotelId: string
  year: number
  month: number
  summary: ActualSummary
  comparison: {
    budgetRevenue: number | null
    budgetRevenueToDate: number | null
    budgetRatioToDate: number | null
    budgetAdr: number | null
    budgetOccupancy: number | null
    lastYearRevenue: number | null
    lastYearRatio: number | null
    lastYearAdr: number | null
    lastYearOccupancy: number | null
    /** 本日まで（経過日数按分した予算との比較） */
    toDate: ComparisonAxis
    /** 累計進捗（月間予算フルに対する到達率） */
    cumulative: ComparisonAxis
    /** 年度累計（年度開始月から当月までの累計どうしの比較） */
    fiscalYear: ComparisonAxis
    fiscalYearLabel: string
    /**
     * 比較軸ごとの実績サマリー（#54）。
     * 年度累計軸でも8指標すべてが年度累計の値で揃うため、
     * 画面側で月次実績にフォールバックしてはならない。
     */
    actualSummary: {
      toDate: ActualSummary
      cumulative: ActualSummary
      fiscalYear: ActualSummary
    }
  } | null
  dailyTrend: Array<{
    date: string
    occupancy: number | null
    adr: number | null
    predictedOccupancy: number | null
    predictedAdr: number | null
    /** 前年同月同日の実績（グラフ重ね描き用 — F-DASH-03） */
    lastYearOccupancy: number | null
    lastYearAdr: number | null
    isActual: boolean
  }>
  simulation: {
    projectedRevenue: number | null
    projectedAdr: number | null
    projectedOccupancy: number | null
    projectedRevPar: number | null
  } | null
}

/**
 * KPIスナップショット（F-DASH-04）。日次バッチで取得した「その時点の当月見込み」。
 * スナップショットが未取得の月は空配列が返る（画面側で値を捏造しないこと）。
 */
export interface KpiSnapshot {
  id: string
  hotelId: string
  /** 取得日（ISO日付文字列） */
  snapshotDate: string
  targetYear: number
  targetMonth: number
  revenue: number | null
  soldRooms: number | null
  adr: number | null
  occupancy: number | null
  revPar: number | null
  guests: number | null
}

export interface AlertItem {
  roomTypeId?: string | null
  roomType?: { id: string; name: string } | null
  id: string
  severity: "RED" | "YELLOW"
  /** 重要度 1-5（5が最重要）。ダッシュボードは5・4のみ表示（F-DASH-05） */
  level: number
  title: string
  message: string
  linkTab: string | null
  targetDate: string | null
  /** 自動生成の識別子（`LANDING_BELOW_BUDGET:2026-11` など）。手動・seed は null。":yyyy-MM" で終わるものは月単位のアラート */
  ruleKey?: string | null
  status: string
  detectedAt: string
}

export interface AiSummary {
  id: string
  section: string
  content: string
  /** 生成に使ったモデル。seed/demo で始まるものはデモ用の固定文 */
  modelVersion?: string | null
  generatedAt: string
}

export interface PricingCalendarDay {
  currentScRankCode?: string | null
  currentScReceiptId?: string | null
  currentScReceivedAt?: string | null
  currentScCapturedAt?: string | null
  currentScStale?: boolean
  recommendationHold?: string | null
  currentScRateGroupCode?: string | null
  date: string
  demandLevel: "A" | "B" | "C" | "D" | "E" | null
  recommendedRank: number | null
  recommendedPrice: number | null
  rankLabel: string | null
  price1P: number | null
  price2P: number | null
  price3P: number | null
  predictedOccupancy: number | null
  predictedAdr: number | null
  /** 結果の出た日か（室数不明で室料だけ分かる日を含む）。この列を返さない古いAPI・デモでは undefined */
  hasActual?: boolean | null
  actualOccupancy: number | null
  actualAdr: number | null
  /** 競合価格水準の代表値。1社の極端な価格に引きずられない中央値を使う（C-9） */
  competitorPeople?: 1 | 2
  competitorSampleCount?: number
  competitorMedianPrice: number | null
  competitorMinPrice: number | null
  competitorMaxPrice: number | null
  /** @deprecated `competitorMedianPrice` を使うこと（C-9）。バックエンド互換のため残置 */
  confidence: number | null
  /** 推奨理由（#24 E4）。推奨の無い日と古い推奨は null */
  rationale?: RecommendationRationale | null
  // ---- 2026-10 の画面修正（DP02 / DP03 / DP04）----
  /** 日割り予算（月次予算を前年同曜日の販売室数の比で配ったもの）。予算が無ければ null */
  budgetRooms: number | null
  budgetOccupancy: number | null
  /** 月の予算ADR（どの日も同じ値） */
  budgetAdr: number | null
  budgetRevenue: number | null
  /**
   * 日の予算の出どころ（D-13）。imported = 日別予算を登録した日、ai = 月の予算の残りを AI の予測売上の比で配った日（月の初日が90日以内）、
   * lastYear = 前年同曜日の比で配った日。予算が無ければ null（この列を返す前のバックエンドでは undefined）
   */
  budgetSource?: "imported" | "ai" | "lastYear" | null
  /** オンハンド（今の予約室数）。結果の出た日は販売室数 */
  onHandGuests?: number | null
  onHandRooms: number | null
  /** 現在稼働率（結果の出た日は実績、先の日はオンハンド ÷ 販売可能室数） */
  currentOccupancy: number | null
  /** 予約（オンハンド）のADR。結果の出た日は実績、先の日は予約明細の売上 ÷ 室数（予約明細が無ければ null） */
  onHandAdr: number | null
  /** 現在売上（結果の出た日は実績。先の日は室料の分かる予約明細の売上） */
  currentRevenue: number | null
  /** 現在売上に含まれる室数（先の日は室料の分かる予約だけ）。この列を返さない古いAPIでは undefined */
  currentRevenueRooms?: number | null
  /** 販売可能室数（客室数から故障・休館を除いた室数 — P1-3）。API が返さないとき（デモ）は undefined */
  availableRooms?: number | null
  /** 想定売上 = AI の予測稼働率 × 客室数 × 予測ADR */
  expectedRevenue: number | null
  /**
   * 日のタイプ（日のモデル。例 "平日A型"）。平日・週末・特日ごとに過去の結果から作った型のうち、今の予約の入り方に近い型。
   * 過去の実績が足りず型を作れないホテルは null
   */
  dayType: string | null
  /** 日のタイプの優先モデル（稼働優先・バランス・単価優先） */
  dayTypeModel: DayModel | null
  /** 型の平均の最終稼働率 */
  dayTypeTypicalOccupancy: number | null
  /** 今より前の残日数ごとの日のタイプ（残日数の大きい順） */
  dayTypeHistory: DayTypeHistoryPoint[]
  /** 特日の名前（祝日・祝前日・お盆など。ホテルの日の区分の指定を反映）。API が返さないとき（デモ）は undefined */
  specialDay?: string | null
  /** ホテルが指定した日の区分（設定タブ「休前日・休日の指定」）。指定なしは null */
  dayClass?: DayClassValue | null
}

/** 稼働と単価のどちらを優先して価格を決めるか（日のタイプで決まる — 2026-10） */
export type DayModel = "occupancy" | "balanced" | "adr"

export interface DayTypeHistoryPoint {
  daysBefore: number
  dayType: string | null
  otbRooms: number | null
}

/** 日の区分の指定（休前日・休日・平日） */
export type DayClassValue = "HOLIDAY_EVE" | "HOLIDAY" | "WEEKDAY"

export interface DayClassOverride {
  id: string
  hotelId: string
  /** yyyy-MM-dd */
  date: string
  dayClass: DayClassValue
  note: string | null
  updatedAt: string
}

export interface PricingCalendar {
  hotelId: string
  year: number
  month: number
  /** 客室数（2026-10 から）。タイプ別のときはそのタイプの室数 */
  totalRooms?: number
  /** そのホテルの料金ランクのいちばん上（ランクの色分けの基準）。ランク未登録なら null */
  maxRank?: number | null
  /** タイプ別のときのタイプ（roomTypeId を渡したとき — 2026-10-24）。ALL（全タイプの合計）は null */
  roomType?: { id: string; name: string; count: number } | null
  calendar: PricingCalendarDay[]
}

/** 月次着地シミュレーション（MonthlyLandingSimulation）。再計算バッチ／recompute で生成される */
export interface MonthlyLandingSimulation {
  id: string
  hotelId: string
  year: number
  month: number
  projectedRevenue: number | null
  projectedAdr: number | null
  projectedOccupancy: number | null
  projectedRevPar: number | null
  projectedRooms: number | null
  computedAt: string
}

/** 月次予算（MonthlyBudget）。未登録なら null */
export interface MonthlyBudgetRow {
  id: string
  hotelId: string
  year: number
  month: number
  budgetRevenue: number | null
  budgetRooms: number | null
  budgetAdr: number | null
  budgetOccupancy: number | null
  budgetGuests: number | null
  lastYearRevenue: number | null
  lastYearRooms: number | null
  lastYearAdr: number | null
  lastYearOccupancy: number | null
  lastYearGuests: number | null
}

/** GET /api/v1/pricing/simulation のレスポンス */
export interface PricingSimulation {
  simulation: MonthlyLandingSimulation | null
  budget: MonthlyBudgetRow | null
}

/** POST /api/v1/pricing/recompute のレスポンス */
export interface RecomputeForecastResult {
  count: number
  modelVersion: string
  startDate: string
  endDate: string
}

/** POST /api/v1/pricing/simulation/recompute のレスポンス */
export interface RecomputeSimulationResult {
  simulation: MonthlyLandingSimulation
  actualDays: number
  predictedDays: number
}

export interface PricingStrategy {
  /** 未保存のホテルでは null（既定値の稼働率100%が返る） */
  id: string | null
  hotelId: string
  weightOccupancy: number
  weightAdr: number
  weightCompetitor: number
  /** 推奨ランクの調整（#17）。競合と比べる人数。null はホテルタイプから自動（宿泊特化=1名、それ以外=2名） */
  competitorOccupancy: 1 | 2 | null
  /** 競合の中央値に対する狙い（-30〜+30%） */
  competitorOffsetPct: number
  /** 推奨ランクの下限・上限（null は制限なし） */
  minRank: number | null
  maxRank: number | null
  /** 前回の推奨から1回の再計算で動かせるランク数（null は制限なし） */
  maxDailyRankChange: number | null
  /** 前回の推奨との差がこのランク数以内なら据え置く */
  hysteresisRanks: number
  /** 日のタイプの優先モデル（稼働優先・単価優先）に合わせて日ごとに重みを寄せるか（2026-10） */
  dayModelAdjust: boolean
  /** 日単位のシミュレーションの価格弾力性（価格を1%上げると予約が何%減るか） */
  priceElasticity: number
}

/** PUT /pricing/strategy に送る値。送った項目だけが変わる（重みは3つ揃えて送るか、まったく送らない） */
export type PricingStrategyInput = Partial<Omit<PricingStrategy, "id" | "hotelId">>

/** 推奨を固定する期間（#17）。期間内の日は再計算しても推奨が変わらない */
export interface PricingLockPeriod {
  id: string
  hotelId: string
  startDate: string
  endDate: string
  reason: string | null
}

/**
 * 期間・曜日ごとの価格の幅（推奨ランクの下限・上限 — D-11）。
 * ホテル全体の下限・上限より優先し、重なった期間は後から登録したものを優先する
 */
export interface PriceBoundPeriod {
  id: string
  hotelId: string
  startDate: string
  endDate: string
  /** 0=日〜6=土。空なら期間内の全日 */
  weekdays: number[]
  minRank: number | null
  maxRank: number | null
  reason: string | null
  createdAt: string
}

export interface CreatePriceBoundInput {
  hotelId: string
  startDate: string
  endDate: string
  weekdays: number[]
  minRank?: number | null
  maxRank?: number | null
  reason?: string
}

/** 推奨理由（#24 E4）。バックエンドの services/forecast/rationale.ts と同じ形 */
export interface RecommendationRationale {
  version: 1
  modelVersion: string
  recommendedRank: number | null
  factors: Array<{
    key: "occupancy" | "adr" | "competitor"
    rank: number
    weight: number
    input: Record<string, number | string | null>
  }>
  /** pace = 前年同曜日と比べた予約の入り方、otbFloor = 予約済みの室数を下限にした引き上げ（D-11）、pattern = 背景と入り方の近い過去の日の着地（D-13）、market = 外部要因エージェントが集めた市場の動き（±6pt まで。input は { signals: 件数 }） */
  adjustments: Array<{
    key: "event" | "weekend" | "pace" | "otbFloor" | "pattern" | "coldStart" | "market"
    impact: number
    input?: Record<string, number | string | null>
  }>
  excluded: Array<{ key: "occupancy" | "adr" | "competitor"; reason: "no_data" | "stale" | "zero_weight" }>
  /** periodMinRank / periodMaxRank は期間・曜日ごとの価格の幅（D-11） */
  guardrails: Array<{
    key: "minRank" | "maxRank" | "periodMinRank" | "periodMaxRank" | "maxDailyChange" | "hysteresis"
    from: number
    to: number
  }>
  /** 月の予算への向き合い方（D-13）。onTrack = 届いている、chase = 追う（優先モデルを1段稼働寄り）、giveUp = 未達前提で売上を最大化 */
  budget?: { stance: "onTrack" | "chase" | "giveUp"; gap: number }
}

export interface BookingCurvePoint {
  daysBefore: number
  roomsBooked: number
  /** 販売可能室数が0の日（休館）は null（A-10） */
  occupancy: number | null
}

export interface BookingCurve {
  hotelId: string
  stayDate: string
  totalRooms: number
  points: BookingCurvePoint[]
  /** 参考カーブ: 前年同曜日（364日前）の予約積上。前年同曜日が特殊日なら points は空 */
  reference?: {
    date: string
    points: BookingCurvePoint[]
    finalRooms: number | null
    finalOccupancy: number | null
    adr: number | null
  }
  /** その日の日割り予算 */
  budget?: { rooms: number | null; occupancy: number | null; adr: number | null }
  /** 今の AI の予測 */
  prediction?: { occupancy: number; rooms: number; adr: number | null } | null
  /** 結果（宿泊日を過ぎていれば） */
  actual?: { soldRooms: number | null; occupancy: number | null; adr: number | null } | null
  /**
   * adrHistory = 予約のADRの推移、groupRooms = 団体の予約室数（どちらも予約明細から。明細が無い日・団体の無い日は返さない）。
   * rateHistory = 販売価格（料金）の履歴（サイトコントローラー連携で入る。実 API はまだ返さず、デモデータだけが持つ）
   */
  adrHistory?: Array<{ daysBefore: number; adr: number | null; individualAdr?: number | null; groupAdr?: number | null }>
  rateHistory?: Array<{ daysBefore: number; price: number | null }>
  groupRooms?: Array<{ daysBefore: number; rooms: number }>
  /** 部屋タイプ別・利用人数別の予約の積み上がりと ADR の推移（予約明細から。明細が無い日は返さない） */
  breakdowns?: { roomType: BookingCurveSeries[]; guests: BookingCurveSeries[] }
}

export interface BookingCurveSeries {
  label: string
  points: Array<{ daysBefore: number; roomsBooked: number; adr: number | null }>
}

// ---- 日のAI分析（GET /pricing/day-insight・/pricing/day-simulation — 2026-10 PDF b01・b03）----

export interface DayInsight {
  date: string
  /** 日の区分（平日・週末・特日） */
  category: string
  dayType: { name: string; model: DayModel; typicalOccupancy: number } | null
  /** AI が推奨に優先モデルを使っているか（価格戦略の「日のタイプに合わせて重みを寄せる」） */
  modelApplied: boolean
  history: DayTypeHistoryPoint[]
  /** 選んだ日の型の典型（平均稼働・典型カーブ） */
  typeProfile: {
    name: string
    model: DayModel
    /** 着地の象限（例: 高稼働・高単価 — D-13。デモデータには無い） */
    quadrantLabel?: string
    days: number
    avgOccupancy: number
    minOccupancy: number
    maxOccupancy: number
    avgAdr: number | null
    referenceCurve: Array<{ daysBefore: number; roomsBooked: number }>
  } | null
  /** 同じ区分の型の一覧（AI が作った型の数と構成） */
  categoryTypes: Array<{ name: string; model: DayModel; quadrantLabel?: string; days: number; avgOccupancy: number; avgAdr: number | null }>
  /** マイルストーン別のピックアップと、背景・入り方の近い過去の日からの着地（D-13）。先の日だけ。材料が足りなければ null */
  pattern?: {
    predictedOccupancy: number
    predictedAdr: number | null
    pickupRooms: number | null
    neighbors: number
    spread: number
    similarDates: string[]
    paceCluster: {
      id: string
      shape: "先行型" | "標準型" | "直前型"
      days: number
      finalOccupancy: number
      terms: Array<{ label: string; pickup: number }>
    } | null
    paceClusterCount: number
  } | null
  /** 同じタイプの日（参考に5日まで。結果の出た日は実績、先の日は AI の予測） */
  similarDays: Array<{ date: string; dayType: string; isActual: boolean; occupancy: number | null; adr: number | null; recommendedPrice: number | null }>
  /** その日の外部要因（登録したイベント） */
  events: Array<{ name: string; type: string; location: string | null; expectedImpact: string | null; excludeFromHistory: boolean }>
  /** 天気（気象庁の予報 — D-13。過ぎた日は最後に取った予報。予報が無ければ null。表示するときは attribution を添える） */
  weather: {
    weatherCode: string
    weatherText: string | null
    pop: number | null
    tempMax: number | null
    tempMin: number | null
    reliability: string | null
    reportedAt: string
    attribution: string
  } | null
}

export interface DaySimulationOption {
  /** 優先モデル。ランクを指定した試算は "manual" */
  model: DayModel | "manual"
  rank: number | null
  price: number | null
  adr: number | null
  weights: { occupancy: number; adr: number; competitor: number } | null
  isCurrent: boolean
  occupancy: number
  rooms: number
  revenue: number | null
  revPar: number | null
}

export interface DaySimulation {
  date: string
  totalRooms: number
  otbRooms: number | null
  /** 価格弾力性（価格を1%上げると予約が何%減るか） */
  elasticity: number
  /** AI が今この日に割り当てているモデル */
  aiModel: DayModel | null
  dayType: string | null
  base: { rank: number | null; price: number | null; adr: number | null; occupancy: number; rooms: number; revenue: number | null; revPar: number | null }
  options: DaySimulationOption[]
  manual: DaySimulationOption | null
}

// ---- 日別パフォーマンス（GET /analysis/daily-performance — 2026-10）----

export interface DayMetrics {
  soldRooms: number | null
  occupancy: number | null
  adr: number | null
  revPar: number | null
  revenue: number | null
  /** 売上に含まれる室数（予約実数では室料の分かる予約だけ）。この列を返さない古いAPIでは undefined */
  revenueRooms?: number | null
}

export interface DailyPerformanceDay {
  date: string
  /** 販売可能室数（故障・休館を除く — A-01）。この項目を返す前のバックエンド・デモでは undefined（客室数を使う） */
  availableRooms?: number
  /** 実績（まだ結果の出ていない日は null） */
  actual: DayMetrics | null
  /** 予約実数（結果の出ていない日の今の予約室数・稼働率。単価・売上は予約明細に売上があるときだけ） */
  onHand: DayMetrics | null
  /** 日割り予算 */
  budget: DayMetrics
  /** AI の予測（推奨を作った日だけ） */
  ai: DayMetrics | null
  /** 前年同曜日（364日前）。availableRooms は前年のその日の販売可能室数（無ければ null） */
  lastYearDate: string
  lastYear: (DayMetrics & { availableRooms?: number | null }) | null
}

export interface DailyPerformance {
  hotelId: string
  year: number
  month: number
  totalRooms: number
  days: DailyPerformanceDay[]
}

/** 月の予約の積み上がり（GET /analysis/month-pace — 日別パフォーマンスの月のグラフ） */
export interface MonthPacePoint {
  daysBefore: number
  /** 月の予約室数の合計（その時点） */
  rooms: number
  /** 月の販売可能室数の合計に対する割合。販売可能室数が0なら null */
  occupancy: number | null
  /** 前年同曜日の記録がある日だけの、今年と前年の予約室数の合計 */
  comparableRooms: number | null
  lastYearRooms: number | null
}

export interface MonthPace {
  hotelId: string
  year: number
  month: number
  totalRooms: number
  days: number
  budgetRooms: number | null
  budgetOccupancy: number | null
  aiRooms: number | null
  aiOccupancy: number | null
  /** 残日数の大きい順（180日前 → 結果）。月のどこかの日に記録が欠ける残日数・まだ来ていない残日数は含まない */
  points: MonthPacePoint[]
}

// ---- 周辺の新規ホテル（/new-hotels — 外部需要動向 2026-10）----

export type ImpactLevel = "high" | "medium" | "low"

export interface NewHotelOpening {
  id: string
  hotelId: string
  name: string
  openingDate: string
  rooms: number | null
  category: string | null
  location: string | null
  distanceKm: number | null
  expectedImpact: ImpactLevel | null
  notes: string | null
}

export interface NewHotelInput {
  name: string
  openingDate: string
  rooms?: number | null
  category?: string | null
  location?: string | null
  distanceKm?: number | null
  expectedImpact?: ImpactLevel | null
  notes?: string | null
}

/** 取り込み API（dryRun で確認 → 取り込み）の要約 */
export interface ImportResult {
  dryRun: boolean
  total: number
  created: number
  updated: number
  startDate: string
  endDate: string
}

export interface EventImportRow {
  name: string
  type: string
  startDate: string
  endDate: string
  location?: string
  expectedImpact?: ImpactLevel
  description?: string
  excludeFromHistory?: boolean
}

export interface CompetitorPrices {
  hotelId: string
  startDate: string
  endDate: string
  /**
   * 自館の日別価格。`price` は人数非依存の代表値（実績日はADR、未来日はAI推奨価格）、
   * `price1P`〜`price3P` は利用人数別の価格（#57）。値が無い人数は null。
   */
  ownPrices: Array<{
    source2P?: string | null
    publicObservedAt?: string | null
    date: string
    price: number | null
    isActual: boolean
    price1P: number | null
    price2P: number | null
    price3P: number | null
  }>
  competitors: Array<{
    id: string
    name: string
    category: string | null
    prices: Array<{
      date: string
      price1P: number | null
      price2P: number | null
      price3P: number | null
      reliability: string | null
      source?: string
      status?: string
      observedAt?: string
    }>
  }>
}

export interface MonthlyTrend {
  hotelId: string
  year: number
  months: Array<{
    month: number
    revenue: number
    soldRooms: number
    guests: number
    adr: number | null
    occupancy: number | null
    revPar: number | null
    budgetRevenue: number | null
    lastYearRevenue: number | null
    hasActuals: boolean
  }>
}

export interface CompetitorAnalysis {
  hotelId: string
  startDate: string
  endDate: string
  competitors: Array<{
    id: string
    name: string
    category: string | null
    lastObservedAt?: string | null
    stale?: number
    unverified?: number
    availabilityNotes?: { date: string; status: "closed" | "soldOut"; observedAt: string }[]
    breakfastReference?: { source?: string; stale?: boolean; date: string; price: number; observedAt: string }[]
    byOccupancy?: Partial<Record<number, {
      sampleSize: number
      minPrice: number | null
      maxPrice: number | null
      medianPrice: number | null
    }>>
    sampleSize: number
    minPrice: number | null
    maxPrice: number | null
    /** 競合価格水準の代表値（中央値 — C-9） */
    medianPrice: number | null
    /** @deprecated `medianPrice` を使うこと（C-9）。バックエンド互換のため残置 */
  }>
}

export interface CreateEventInput {
  hotelId: string
  name: string
  type: string
  startDate: string
  endDate: string
  location?: string
  expectedImpact?: "high" | "medium" | "low"
  description?: string
  /** 特殊日として予測の基準から外す（D-11） */
  excludeFromHistory?: boolean
}

export type UpdateEventInput = Partial<Omit<CreateEventInput, "hotelId">>

/** POST /api/v1/settings/price-ranks のリクエスト（rank は 1〜40 — F-SET-02） */
export interface CreatePriceRankInput {
  hotelId: string
  rank: number
  label: string
  price1P: number
  price2P: number
  /** 未設定は null。省略（undefined）は更新時に「変更しない」を意味する（R-2） */
  price3P?: number | null
  price4P?: number | null
}

export interface UpdateHotelSettingsInput {
  scRateGroupCode?: string | null
  name?: string
  address?: string
  phone?: string
  email?: string
  totalRooms?: number
  weekendDays?: number[]
  /** ホテルタイプとマーケット（#13）。null で未設定に戻す */
  hotelType?: HotelType | null
  prefectureCode?: string | null
  municipalityCode?: string | null
  marketArea?: string | null
  /** 販売開始: 宿泊日の何日前（2026-10）。null で未設定に戻す */
  saleOpenDaysBefore?: number | null
  /** 気象庁の府県予報区（6桁 — D-13）。null で都道府県からの自動に戻す */
  weatherAreaCode?: string | null
  /** 開業日（YYYY-MM-DD — D-13）。開業1年未満のホテルの初期設定の基準と需要予測に使う */
  openedOn?: string | null
  /** 年度の起算月（P1-12）・客室売上の定義（P1-2）・COMP を販売室数に含めるか（A-01） */
  fiscalYearStartMonth?: number
  revenueBasis?: RevenueBasis
  compCountsAsSold?: boolean
}

/** 初期設定の進み具合（#13）。GET /hotels/:id/setup-status */
export interface SetupStatus {
  hotelId: string
  /** 必須項目がすべて完了しているか */
  ready: boolean
  items: Array<{
    key: "basic" | "roomTypes" | "priceRanks" | "competitors" | "actuals" | "users" | "budget" | "strategy" | "saleOpen" | "otb"
    label: string
    required: boolean
    done: boolean
    detail: string | null
  }>
}

/** POST /api/v1/settings/competitors のリクエスト（最大5件 — F-SET-03 / X-2） */
export interface CreateCompetitorInput {
  hotelId: string
  name: string
  address?: string | null
  category?: string | null
  otaUrls?: CompetitorOtaUrls | null
}

/** PUT /api/v1/settings/competitors/:id のリクエスト（hotelId はクエリで渡す） */
export type UpdateCompetitorInput = Partial<Omit<CreateCompetitorInput, "hotelId">> & { collectionPaused?: boolean }

/** ダッシュボードの表示設定（#51-2。サーバ保存され端末間で共有される） */
export interface DashboardPreference {
  /** 「販売サイト別実績」セクションを表示するか */
  showTopSitesSection: boolean
  /** KPI進捗表に表示する指標キー。1件以上必須 */
  kpiItems: string[]
}

export interface UserPreferences {
  hotelId: string
  dashboard: DashboardPreference
}

/** GET /api/v1/analysis/channels（#88） */
export interface ChannelBreakdown {
  hotelId: string
  year: number
  month: number
  totalRooms: number
  /** 実績のある日数 */
  days: number
  /** daily = チャネル別の日次実績、reservations = 予約明細から（日次実績が無い月） */
  source?: "daily" | "reservations"
  /** 売上順 */
  channels: Array<{
    channel: string
    roomsSold: number
    revenue: number
    /** 室料の分かる販売室数（ADRの分母） */
    revenueRoomsSold: number
    /** 室料の分かる行の室料（ADRの分子。この列を返さない古いAPIでは undefined） */
    revenueForAdr?: number
    adr: number | null
    /** 稼働率への寄与 = 販売室数 ÷（客室数 × 実績のある日数） */
    occupancy: number | null
    /** 室料売上に占める割合（%） */
    revenueShare: number
    /** 販売室数に占める割合（%） */
    roomsShare: number
    lastYearRoomsSold: number | null
    lastYearRevenue: number | null
    /** 室料売上の前年同月比（%）。前年の実績が無ければ null（2026-10: 前月比はやめた） */
    revenueYoy: number | null
    /** 販売チャネルのマスタ（設定 → 販売チャネル）の表示名・区分・手数料率。マスタに無ければ null */
    name?: string | null
    category?: string | null
    commissionRate?: number | null
    /** 手数料を引いた売上・ネット ADR（A-06）。手数料率が未設定なら null */
    netRevenue?: number | null
    netAdr?: number | null
  }>
  /** 区分（OTA・リアルAGT・直販 など）ごとの集計。区分の無いチャネルは「未分類」 */
  categories?: ChannelCategoryRow[]
  /** 販売チャネルのマスタが登録されているか */
  hasChannelMaster?: boolean
}

export interface ChannelCategoryRow {
  category: string
  roomsSold: number
  revenue: number
  adr: number | null
  /** 手数料率の分からないチャネルは売上のまま足す */
  netRevenue: number
  netAdr: number | null
  revenueShare: number
}

/** GET /api/v1/analysis/room-types（#88） */
/** GET /api/v1/analysis/segment-curves — チャネル・部屋タイプごとの月の予約の積み上がり（予約明細から） */
export interface SegmentCurves {
  by: "channel" | "roomType"
  /** 対象月にかかる予約明細の件数（0 なら取り込み前） */
  reservations: number
  segments: Array<{
    /** チャネルの値、または部屋タイプの ID（不明は「（不明）」） */
    key: string
    roomNights: number
    revenue: number | null
    /** 室料の分かる予約の室泊（ADRの分母） */
    revenueRoomNights: number
    curve: Array<{ lead: number; rooms: number | null; lastYear: number | null }>
  }>
}

export interface RoomTypeBreakdown {
  hotelId: string
  year: number
  month: number
  actualDays: number
  /** daily = 部屋タイプ別の日次実績、reservations = 予約明細から（先の日は予約済みの室数） */
  source?: "daily" | "reservations"
  roomTypes: Array<{
    roomTypeId: string
    name: string
    code: string
    count: number
    soldRooms: number | null
    revenue: number
    /** 室料の分かる販売室数（ADRの分母） */
    revenueRoomsSold: number
    adr: number | null
    occupancy: number | null
    revenueShare: number
    roomsShare: number | null
    lastYearSoldRooms: number | null
    lastYearRevenue: number | null
    /** 室料売上の前年同月比（%） */
    revenueYoy: number | null
  }>
}

/**
 * 曜日別・日のタイプ別パフォーマンスの1行（2026-10: 前月以前は実績、当月以降は実績＋予約）。
 * 販売室数・稼働率は実績＋予約、ADR・REV-Per・室料売上は実績＋予約明細の予約の売上（明細の無い日は結果の出た日だけ）
 */
export interface PerformanceRow {
  /** 数えた日数（実績か予約の記録がある日） */
  days: number
  /** うち結果の出た日 */
  actualDays: number
  /** 販売室数 = 実績＋予約 */
  soldRooms: number
  /** うち予約（結果の出ていない日の今の予約室数） */
  onHandRooms: number
  revenue: number
  occupancy: number | null
  adr: number | null
  revPar: number | null
  /** 前年同曜日（364日前）の実績の合計（比べられる日だけ） */
  lastYear: { days: number; soldRooms: number; revenue: number; occupancy: number | null; adr: number | null } | null
  /** 対象の日（"yyyy-MM-dd"） */
  dates: string[]
}

/** GET /api/v1/analysis/day-of-week（#88） */
export interface DayOfWeekBreakdown {
  hotelId: string
  year: number
  month: number
  days: Array<PerformanceRow & { dayOfWeek: number; isWeekend: boolean }>
}

/** GET /api/v1/analysis/day-type（日のタイプ別パフォーマンス — 2026-10） */
export interface DayTypeBreakdown {
  hotelId: string
  year: number
  month: number
  /** 型を作れなかった日（過去の実績が足りない） */
  untypedDays: number
  types: Array<PerformanceRow & { dayType: string; model: DayModel }>
}

// ---- 初期設定を速くする仕組み（#13） ----

export type IntegrationKind = "PMS" | "SITE_CONTROLLER"
export type IntegrationStatus = "PLANNED" | "TESTING" | "ACTIVE"

export interface HotelIntegration {
  id: string
  hotelId: string
  kind: IntegrationKind
  product: string
  connectionMethod: string | null
  status: IntegrationStatus
  note: string | null
  updatedAt: string
}

export type HotelIntegrationInput = Pick<HotelIntegration, "kind" | "product" | "connectionMethod" | "status" | "note">

/** 連携キー（#141）。ホテルの PC の取得プログラムが受け口を呼ぶための鍵。鍵そのものは発行時の1回しか返らない */
export interface IntegrationKeySummary {
  id: string
  hotelId: string
  name: string
  /** 見分けるための先頭部分（例: rsk_AbCd1234） */
  keyPrefix: string
  createdByUserId: string | null
  expiresAt: string | null
  revokedAt: string | null
  lastUsedAt: string | null
  lastUsedIp: string | null
  createdAt: string
}

/** 部屋タイプ別の日次実績の取り込み行（R-4-4）。optional の項目は、送らなければ既存の値を残し、null を送れば消す */
export interface DailyRoomDataImportRow {
  date: string
  roomTypeCode: string
  priceRank?: number | null
  price1P?: number | null
  price2P?: number | null
  price3P?: number | null
  soldRooms?: number | null
  revenue?: number | null
}

export type IntegrationRunStatus = "SUCCEEDED" | "FAILED" | "ABORTED"
export type IntegrationIngestKind = "reservations" | "otb" | "daily-data"

/** 受信の記録（#141・#144）。最後に届いた日時と、新しい順の記録 */
export interface IntegrationRunsView {
  latestTl?: { receiptId: string; receivedAt: string; capturedAt: string; rateGroupCode: string; stayFrom: string; stayTo: string } | null
  lastReceivedAt: string | null
  lastReceivedByKind: Record<IntegrationIngestKind, string | null>
  lastReport: { status: IntegrationRunStatus; at: string; message: string | null } | null
  staleHours: number
  stale: boolean
  hasActiveKey: boolean
  runs: Array<{
    id: string
    kind: IntegrationIngestKind | "site-controller-rates" | "reservation-stage" | "recompute" | "room-closures" | "groups" | "ota-promotions" | "competitor-prices" | "booking-curve" | "daily-room-data" | "ota-channel-data" | "review-scores" | "dgap-logon" | "agent-report"
    status: IntegrationRunStatus
    dryRun: boolean
    rowCount: number | null
    httpStatus: number | null
    message: string | null
    startedAt: string | null
    finishedAt: string | null
    clientIp: string | null
    createdAt: string
    integrationKeyName: string | null
  }>
}

export interface IssuedIntegrationKey extends IntegrationKeySummary {
  /** 鍵そのもの。この応答でしか取り出せない */
  key: string
}

export type CopyableSettingsItem = "roomTypes" | "priceRanks" | "strategy"

/** 初期設定シートの取り込み結果（シートごとの新規・更新の件数） */
export interface SetupWorkbookResult {
  deferred?: string[]
  dryRun: boolean
  basicUpdated: boolean
  roomTypes: { created: number; updated: number }
  priceRanks: { created: number; updated: number }
  competitors: { created: number; updated: number }
  budgets: { created: number; updated: number }
  /** 販売チャネル（区分・手数料率）。このシートを足す前のバックエンドでは undefined */
  salesChannels?: { created: number; updated: number }
  /** 価格戦略をシートの値に更新するか */
  strategyUpdated?: boolean
}

/** GET /settings/competitors/fetch-status の1行（取得元ごとの取得状況 — #9 段階C） */
export interface CompetitorFetchSourceStatus {
  source: string
  /** 自動取得の処理が登録されているか。false なら CSV の取り込みで入れる */
  automated: boolean
  competitorsWithUrl: number
  lastRun: {
    startedAt: string
    finishedAt: string | null
    status: "running" | "succeeded" | "failed" | string
    observations: number
    errorMessage: string | null
  } | null
  lastSucceededAt: string | null
  consecutiveFailures: number
  failuresMayBeHigher?: boolean
}

/** 予約動向（リードタイム別の予約とキャンセル — GET /analysis/booking-windows。予約明細から — D-13） */
export interface BookingWindows {
  bookings: Array<{
    window: string
    soldRooms: number
    occupancy: number | null
    adr: number | null
    guestUnitPrice: number | null
    revenue: number | null
    /** 室料売上の構成比（%） */
    revenueShare: number | null
    /** CXL率（%） */
    cancelRate: number | null
    dor: number | null
    avgNights: number | null
    /** 前年同月比（%）。前年の明細が無ければ null */
    yoy: number | null
  }>
  cancels: Array<{
    window: string
    rooms: number
    cancelRate: number | null
    adr: number | null
    guestUnitPrice: number | null
    revenue: number | null
    share: number | null
    dor: number | null
    avgNights: number | null
    yoy: number | null
  }>
  /**
   * 月のキャンセル率とノーショー率（表示ルール A-08。%、分母0は null）。
   * キャンセル率 = 取消室泊 ÷ 予約室泊、ノーショー率 = ノーショー室数 ÷ 到着予定の室数（今日より前の到着）。この項目を返す前のバックエンドでは undefined
   */
  summary?: {
    bookedRoomNights: number
    cancelledRoomNights: number
    cancelRate: number | null
    expectedArrivalRooms: number
    noShowRooms: number
    noShowRate: number | null
  }
  /** 対象月の泊にかかる予約明細の件数（0 なら未取り込み） */
  reservations: number
}

/** 利用人数別（GET /analysis/guest-counts。予約明細から — D-13） */
export interface GuestCounts {
  segments: Array<{
    key: string
    name: string
    soldRooms: number
    occupancy: number | null
    adr: number | null
    guestUnitPrice: number | null
    revenue: number | null
    revenueShare: number | null
    roomsShare: number | null
    dor: number | null
    avgNights: number | null
    yoy: number | null
    /** 区分ごとの月の予約の積み上がり（残日数 → 予約室数・前年） */
    curve: Array<{ lead: number; rooms: number | null; lastYear: number | null }>
  }>
  reservations: number
}

/** 月単位のブッキングカーブ（GET /analysis/month-curve — 予約明細から。D-13） */
export interface MonthCurve {
  year: number
  month: number
  totalRooms: number
  /** 月の予算の室数（最終の目標） */
  budgetRooms: number | null
  /** 利用人数の区分の名前（segments のキー） */
  segmentNames: string[]
  reservations: number
  /** 残月数 6 → 0（0 は月末＝最終）。monthly はその月に入った室数 */
  points: Array<{
    monthsBefore: number
    /** まだ来ていない時点は null */
    cumulative: number | null
    monthly: number | null
    lastYearCumulative: number | null
    segments: Record<string, number | null>
  }>
}

/** フリー分析（GET /analysis/free — 予約明細から。D-13） */
export type FreeAnalysisAxis = "channel" | "booking" | "guests" | "roomType" | "segment" | "dayofweek" | "date"
export type FreeAnalysisMetric = "rooms" | "occupancy" | "adr" | "revpar" | "revenue" | "bookings"
export interface FreeAnalysis {
  year: number
  month: number
  axis1: FreeAnalysisAxis
  axis2: Exclude<FreeAnalysisAxis, "date"> | null
  metric: FreeAnalysisMetric
  axis1Values: string[]
  axis2Values: string[]
  /** 値は metric ごと: 室数・稼働率（%）・円・予約数。室料の無いセルの ADR などは null */
  rows: Array<{ axis1: string; axis2: string | null; value: number | null }>
  reservations: number
}

/** 販売停止の種類（P1-3） */
export type RoomClosureKind = "OUT_OF_ORDER" | "RENOVATION" | "CLOSED"

/** 販売停止（故障・改装・休館）。GET /settings/room-closures */
export interface RoomClosure {
  id: string
  roomTypeId: string | null
  roomTypeName: string | null
  kind: RoomClosureKind
  startDate: string
  endDate: string
  rooms: number
  reason: string | null
  /** 取得 PC から PMS の故障部屋として入ったもの（画面では直せない） */
  fromPms: boolean
}

export interface RoomClosureInput {
  roomTypeId: string | null
  kind: RoomClosureKind
  startDate: string
  endDate: string
  rooms: number
  reason: string | null
}

// ---- 在庫表（F-DASH-08 — GET /dashboard/inventory） ----

export interface InventoryGroupFigures {
  booked: number
  wash: number
  expected: number
}

export interface InventoryDayRow {
  /** yyyy-MM-dd */
  date: string
  dow: number
  types: Array<{ id: string; remaining: number; diff: number; outOfOrder: number }>
  /** 部屋タイプの無い予約の室数（合計には入る） */
  unassignedBooked: number
  totalRemaining: number
  totalDiff: number
  totalOutOfOrder: number
  individualBooked: number
  unknownBooked?: number
  group: InventoryGroupFigures
  segments: Record<string, InventoryGroupFigures>
  /** 残室想定 = 残室 ＋ wash 想定 */
  sellable: number
}

export interface InventoryResponse {
  start: string
  days: number
  compareDays: number
  compareDate: string
  roomTypes: Array<{ id: string; name: string; code: string; count: number }>
  totalRooms: number
  hasReservations: boolean
  groupTypes: string[]
  washRates: Record<string, number>
  rows: InventoryDayRow[]
}

// ---- 団体（P1-4 — GET /settings/groups） ----

export type GroupStatus = "tentative" | "confirmed" | "cancelled"

export interface GroupBooking {
  id: string
  code: string | null
  name: string
  groupType: string | null
  agent: string | null
  stayStartDate: string
  stayEndDate: string
  nights: number
  /** ブロック室数（1泊あたり） */
  rooms: number
  guests: number | null
  /** 確度・催行率（0〜100） */
  certainty: number | null
  washRate: number | null
  effectiveWashRate: number
  washRateSource: "registered" | "historical" | "none"
  notes: string | null
  status: GroupStatus
  pickup: { pickedUpRooms: number; pickedUpRoomNights: number; cancelledRoomNights: number; revenue: number }
  remainingBlock: number
  expectedRooms: number
}

export interface GroupBookingsView {
  groups: GroupBooking[]
  historicalWashRates: Record<string, number>
  groupTypes: string[]
}

export interface GroupBookingInput {
  code: string | null
  name: string
  groupType: string | null
  agent: string | null
  stayStartDate: string
  stayEndDate: string
  rooms: number
  certainty: number | null
  washRate: number | null
  notes: string | null
  status: GroupStatus
}

// ---- 販売チャネルのマスタ（P1-5・A-06 — GET /settings/sales-channels） ----

export interface SalesChannel {
  id: string
  code: string
  name: string
  category: string | null
  commissionRate: number | null
  sortOrder: number
}

export interface SalesChannelInput {
  code: string
  name: string
  category: string | null
  commissionRate: number | null
}

// ---- OTA 販促（c分析06 — GET/POST/PUT/DELETE /settings/ota-promotions・/settings/ota-accounts） ----

export type OtaParticipation = "JOINED" | "DECLINED" | "UNDECIDED"
export type OtaLastYear = "JOINED" | "DECLINED" | "NONE"

export interface OtaPromotion {
  id: string
  name: string
  channel: string
  /** 内容 */
  description: string | null
  /** 処理期限（参加の申込・設定の締切） */
  deadline: string | null
  /** 実施期間 */
  startDate: string
  endDate: string
  /** 予約対象期間（宿泊日） */
  stayStartDate: string | null
  stayEndDate: string | null
  participation: OtaParticipation
  /** 前年の同じ販促への参加。imported = OTA の画面の値、matched = 前年の同じ名前の販促から */
  lastYearParticipation: OtaLastYear
  lastYearSource: "imported" | "matched" | "none"
  soldRooms: number | null
  sales: number | null
  /** 消費数（クーポンなど） */
  redeemed: number | null
  /** 実費用 */
  cost: number | null
  /** OTA から取り込んだもの（画面では直さない） */
  fromOta: boolean
  fetchedAt: string | null
}

export interface OtaPromotionInput {
  name: string
  channel: string
  description: string | null
  deadline: string | null
  startDate: string
  endDate: string
  stayStartDate: string | null
  stayEndDate: string | null
  participation: OtaParticipation
  soldRooms: number | null
  sales: number | null
  redeemed: number | null
  cost: number | null
}

/** OTA の管理画面のアカウント（取得元）。パスワードそのものは取得 PC だけが持つ */
export interface OtaAccount {
  id: string
  channel: string
  facilityId: string | null
  passwordExpiresOn: string | null
  /** 今日から期限までの日数（期限切れは負） */
  passwordDaysLeft: number | null
  status: "OK" | "FAILED" | null
  message: string | null
  lastFetchedAt: string | null
  /** 画面の「更新」で取り直しを頼んだ時刻（取り込みが済むと null） */
  refreshRequestedAt: string | null
  sortOrder: number
}

export interface OtaAccountInput {
  channel: string
  facilityId: string | null
  passwordExpiresOn: string | null
}

// ---- セグメント別クロス分析（GET /analysis/segment-cross・GET/PUT /preferences/analysis） ----

export type CrossKey = "channel" | "region" | "segment" | "roomType" | "typeGroup" | "market" | "source"
export type CrossScope = "individual" | "group" | "total"

export interface SegmentCrossRow {
  key: string
  /** 部屋タイプを掛け合わせたときの部屋タイプ名 */
  roomType: string | null
  roomNights: number
  guestNights: number | null
  revenue: number | null
  adr: number | null
  reservations: number
  /** 室泊の構成比（%） */
  share: number
}

export interface SegmentCross {
  key: CrossKey
  from: string
  to: string
  scope: CrossScope
  cancelled: boolean
  includeRoomType: boolean
  /** 期間にかかりうる予約明細の件数（0 なら取り込み前） */
  reservations: number
  rows: SegmentCrossRow[]
  daily: Array<{ date: string; values: Record<string, number> }>
  totalRoomNights: number
}

export interface CrossAnalysisItem {
  selection: "全体" | "主要チャネルまで" | "カスタム選択"
  showRooms: boolean
  showGuests: boolean
  showADR: boolean
  showReservations: boolean
  individualGroupTotal: CrossScope
  includeRoomType?: boolean
  otherKey?: CrossKey
}

export interface AnalysisPreference {
  dateFrom: string
  dateTo: string
  displayMode: "table" | "graph"
  graphType: "total" | "daily"
  channelAnalysis: CrossAnalysisItem
  regionAnalysis: CrossAnalysisItem
  groupAnalysis: CrossAnalysisItem
  cancelAnalysis: CrossAnalysisItem
  otherAnalysis: CrossAnalysisItem
  reservationTypeView: "reservation" | "group"
  includeBatch: boolean
}

/** 伸び率の高いサイト（GET /dashboard/channel-growth — 予約明細の予約日で直近と前の期間を比べる） */
export interface ChannelGrowthRow {
  channel: string
  name: string
  roomNights: number
  previousRoomNights: number
  revenue: number
  /** (直近 − 前) ÷ 前。前の期間が 0 なら null（新規） */
  growthRate: number | null
}

export interface ChannelGrowthResponse {
  current: { from: string; to: string }
  previous: { from: string; to: string }
  days: number
  top: ChannelGrowthRow[]
  channels: ChannelGrowthRow[]
  totals: { roomNights: number; previousRoomNights: number }
  hasReservations: boolean
}
