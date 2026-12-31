// ======================================
// Common types shared between frontend and backend
// ======================================

// ======================================
// Authentication Types
// ======================================

// 要件定義書 §4: ADMIN=システム提供側 / MANAGER=支配人 / OPERATOR=現場フロント
/**
 * ロール（要件定義書 §5 / #62）。
 * - PLATFORM_ADMIN（運営）: サービス提供側。tenantId は null。テナントを越えられる唯一のロール
 * - ADMIN（管理者）: テナント管理者。自テナント内で最上位。他テナントには一切アクセスできない
 * - MANAGER（マネージャー）: 支配人・レベニューマネージャー
 * - OPERATOR（オペレーター）: 現場フロント担当
 *
 * 画面表示名は ROLE_LABELS（同ファイル）を唯一の出所とする。
 */
export type UserRole = 'PLATFORM_ADMIN' | 'ADMIN' | 'MANAGER' | 'OPERATOR'

/** ロールの日本語表示名（UI でロールを描画するときは必ずこれを使う — #62） */
export const ROLE_LABELS: Record<UserRole, string> = {
  PLATFORM_ADMIN: '運営',
  ADMIN: '管理者',
  MANAGER: 'マネージャー',
  OPERATOR: 'オペレーター',
}

/** 表示・選択肢の並び順（上位ロールから） */
export const ROLE_ORDER: readonly UserRole[] = ['PLATFORM_ADMIN', 'ADMIN', 'MANAGER', 'OPERATOR']

/**
 * 設定変更・更新系を実行できるロール。
 * バックエンドの `requireRole('ADMIN', 'MANAGER')` ＋ PLATFORM_ADMIN（全ロールの上位集合）
 * と同じ判定を返す。UI で「403 になる操作を出さない／通る操作を隠さない」ために使う。
 */
export function canManage(role: UserRole | null | undefined): boolean {
  return role === 'PLATFORM_ADMIN' || role === 'ADMIN' || role === 'MANAGER'
}

export interface User {
  /** 運営コンソール専用の identity。ホテルテナントの API 権限は与えない */
  operationsAccess?: { id: string; role: "PLATFORM_ADMIN" | "AGENCY"; name: string; email: string }
  id: string
  tenantId: string | null
  email: string
  name: string
  role: UserRole
  hotelId: string | null
  isActive: boolean
  /** 管理者が一時パスワードを発行した後、本人が変更するまで true（#89） */
  mustChangePassword?: boolean
  /** 多要素認証（TOTP）を有効にしているか（21-3・23-2）。ユーザー一覧で管理者がリセットできるかの判断に使う */
  mfaEnabled?: boolean
  /** トライアル（デモ）のユーザーだけに付く期限。ログインと /auth/me が返す */
  trial?: { expiresAt: string } | null
  lastLoginAt: Date | null
  createdAt: Date
  updatedAt: Date
}

/** GET /api/v1/audit-logs の1行（#89） */
export interface AuditLogItem {
  id: string
  action: string
  entity: string
  entityId: string | null
  oldValue: unknown
  newValue: unknown
  ipAddress: string | null
  createdAt: string
  user: { name: string; email: string } | null
}

export interface Tenant {
  id: string
  name: string
  code: string
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}

export interface AuthTokens {
  accessToken: string
  refreshToken: string
}

export interface LoginResponse {
  user: Omit<User, 'password'>
  tokens: AuthTokens
}

// ======================================
// Hotel & Room Types
// ======================================

/** ホテルタイプ（#13。2026-08-01 クライアントMTGで整理した4区分） */
export type HotelType = 'FULL_SERVICE' | 'LIMITED_SERVICE' | 'RESORT' | 'RYOKAN'

/** ホテルタイプの表示名（唯一の出所） */
export const HOTEL_TYPE_LABELS: Record<HotelType, string> = {
  FULL_SERVICE: '総合型ホテル',
  LIMITED_SERVICE: '宿泊特化',
  RESORT: 'リゾートホテル',
  RYOKAN: '旅館',
}

/** 客室売上の定義（施設ごと — P1-2、A-02） */
export type RevenueBasis = 'ROOM_NET' | 'ROOM_GROSS' | 'ROOM_MEAL_NET' | 'ROOM_MEAL_GROSS'
export const REVENUE_BASIS_LABELS: Record<RevenueBasis, string> = {
  ROOM_NET: '純部屋代（税・サービス料・食事を除く）',
  ROOM_GROSS: '部屋代（税込み）',
  ROOM_MEAL_NET: '食事込み（税抜き）',
  ROOM_MEAL_GROSS: '食事込み（税込み）',
}

export interface Hotel {
  id: string
  tenantId: string
  name: string
  address: string | null
  phone: string | null
  email: string | null
  totalRooms: number
  /**
   * 週末定義（チェックイン日基準の曜日番号、0=日曜）。デフォルト [5, 6] = 金・土。
   * DB では Json 列のため行の型としては `unknown` のままにしている。
   * APIレスポンス／フロントエンドで扱う際は必ず {@link HotelDto}（`number[]` 確定）を使う。
   */
  weekendDays: unknown
  /** ホテルタイプ（#13）。未設定の既存ホテルは null */
  hotelType: HotelType | null
  /** マーケット（#13）。都道府県コード（01〜47）・市区町村コード（6桁）・観光エリア名 */
  prefectureCode: string | null
  municipalityCode: string | null
  marketArea: string | null
  /** 販売開始: 宿泊日の何日前から売り始めるか（ホテル単位で固定 — 2026-10）。未設定は null */
  saleOpenDaysBefore: number | null
  /** 気象庁の府県予報区（6桁 — D-13）。null なら都道府県から決める */
  weatherAreaCode?: string | null
  /** 開業日（D-13）。API は ISO 文字列（"YYYY-MM-DDT00:00:00.000Z"）で返す。未設定は null */
  openedOn?: Date | string | null
  /** 年度の起算月（1〜12。既定4 — はいむるぶし導入計画 P1-12） */
  scRateGroupCode?: string | null
  fiscalYearStartMonth?: number
  /** 客室売上の定義（P1-2） */
  revenueBasis?: RevenueBasis
  /** COMP を販売室数に含めるか（A-01。ハウスユースは常に含めない） */
  compCountsAsSold?: boolean
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}

/**
 * APIレスポンスとしてのホテル。`weekendDays` は `number[]`（0=日〜6=土）で確定する。
 * フロントエンドはこの型を使い、`as number[]` のキャストを行わない。
 */
export type HotelDto = Omit<Hotel, 'weekendDays'> & { weekendDays: number[] }

export interface RoomType {
  id: string
  hotelId: string
  name: string
  code: string
  capacity: number
  count: number
  isActive: boolean
  sortOrder: number
}

// ======================================
// Pricing Types
// ======================================

export interface PriceRank {
  id: string
  hotelId: string
  rank: number
  label: string
  price1P: number
  price2P: number
  price3P?: number
  price4P?: number
  isActive: boolean
}

export interface PriceData {
  date: Date
  roomTypeId: string
  price1P?: number
  price2P?: number
  price3P?: number
  occupancy?: number
}

export interface PricingStrategy {
  id: string
  name: string
  type: 'balanced' | 'aggressive' | 'conservative'
}

export type DemandLevel = 'A' | 'B' | 'C' | 'D' | 'E'

// ======================================
// Daily Data Types
// ======================================

export interface DailyData {
  id: string
  hotelId: string
  date: Date
  
  // 実績データ
  occupancy?: number
  adr?: number
  revPar?: number
  totalRevenue?: number
  soldRooms?: number
  guests?: number
  
  // 予算データ
  budgetOccupancy?: number
  budgetAdr?: number
  budgetRevenue?: number
  
  // AI予測データ
  aiPredictedOccupancy?: number
  aiPredictedAdr?: number
  aiRecommendedRank?: number
  demandLevel?: DemandLevel
  
  // メタデータ
  isHoliday: boolean
  holidayName?: string
  eventInfo?: string
  externalFactors?: string
  notes?: string
}

export interface DailyRoomData {
  id: string
  dailyDataId: string
  roomTypeId: string
  priceRank?: number
  price1P?: number
  price2P?: number
  price3P?: number
  soldRooms?: number
  revenue?: number
}

// ======================================
// KPI Types
// ======================================

export interface KPIData {
  label: string
  baseValue: number
  unit?: string
  isPercentage?: boolean
  budgetRatio: number
  budgetComparison: number
  lastYearRatio: number
  lastYearComparison: number
  aiPredictionValue: number
}

export interface KPISummary {
  roomRevenue: number | null
  soldRooms: number | null
  /** 分母が 0 の指標は null（表示ルール A-10 — shared/pricing/kpi.ts） */
  adr: number | null
  occupancyRate: number | null
  revPar: number | null
  guests: number | null
  dor: number | null
  guestUnitPrice: number | null
}

// ======================================
// Campaign Types
// ======================================

export interface Campaign {
  id: string
  hotelId: string
  name: string
  channel: string
  source: 'ota' | 'manual'
  startDate: Date
  endDate: Date
  description?: string
  targetRooms?: number
  actualRooms?: number
  adrImpact?: number
  revParImpact?: number
  isActive: boolean
}

// ======================================
// Competitor Types
// ======================================

export interface Competitor {
  id: string
  hotelId: string
  name: string
  address?: string
  category?: string
  isActive: boolean
}

export interface CompetitorPriceData {
  date: string
  competitorAveragePrice: number
  ourPrice: number
  priceDifference: number
  priceDifferencePercent: number
  dataSource: string
  dataTimestamp: Date
  sampleSize?: number
  reliability?: 'high' | 'medium' | 'low'
}

export interface CompetitorComparisonData {
  period: string
  ourAveragePrice: number
  competitorAveragePrice: number
  priceDifference: number
  priceDifferencePercent: number
  marketPosition: 'high' | 'medium' | 'low'
  competitivenessScore: number
  dataSource: string
  dataTimestamp: Date
  sampleSize?: number
}

export interface CompetitorDayOfWeekData {
  dayOfWeek: string
  ourPrice: number
  competitorAveragePrice: number
  priceDifference: number
  priceDifferencePercent: number
}

// ======================================
// Event Types
// ======================================

export interface Event {
  id: string
  hotelId: string
  name: string
  type: string
  startDate: Date
  endDate: Date
  location?: string
  expectedImpact?: 'high' | 'medium' | 'low'
  description?: string
  /** 特殊日（年末年始・台風など）。期間内の実績を需要予測の基準から外す（D-11） */
  excludeFromHistory?: boolean
  /** 出どころ（D-13）: manual = 人が登録、agent = 外部要因エージェントが Web 検索で見つけて登録 */
  source?: 'manual' | 'agent'
  /** エージェントが根拠にしたページ */
  sourceUrl?: string | null
}

// ======================================
// Analysis Types
// ======================================

export type AnalysisType = 'channel' | 'region' | 'group' | 'cancel' | 'other'
export type DisplayMode = 'table' | 'graph'
export type GraphType = 'total' | 'daily'

export interface AnalysisSettings {
  key: string
  selection: string
  showRooms: boolean
  showGuests: boolean
  showADR: boolean
  showReservations: boolean
  individualGroupTotal: 'individual' | 'group' | 'total'
  includeRoomType?: boolean
}

export interface SegmentCrossAnalysisSettings {
  dateFrom: Date
  dateTo: Date
  displayMode: DisplayMode
  graphType: GraphType
  channelAnalysis: AnalysisSettings
  regionAnalysis: AnalysisSettings
  groupAnalysis: AnalysisSettings
  cancelAnalysis: AnalysisSettings
  otherAnalysis: AnalysisSettings
  reservationTypeView: 'reservation' | 'group'
  includeBatch: boolean
}

// ======================================
// Chat Types
// ======================================

export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
}

// ======================================
// Navigation Types
// ======================================

export type Tab = 'dashboard' | 'pricing' | 'analysis' | 'reports' | 'settings' | 'ai-summary'

// ======================================
// API Response Types
// ======================================

export interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  message?: string
  errors?: Array<{ field: string; message: string }>
  meta?: PaginationMeta
}

export interface PaginationMeta {
  page: number
  limit: number
  total: number
  totalPages: number
}

export interface PaginatedResponse<T> extends ApiResponse<T[]> {
  meta: PaginationMeta
}

// ======================================
// Request Types
// ======================================

export interface PaginationParams {
  page?: number
  limit?: number
}

export interface DateRangeParams {
  startDate: Date | string
  endDate: Date | string
}

export interface HotelQueryParams extends PaginationParams {
  hotelId: string
}

// ======================================
// External Factors Types (for AI Summary)
// ======================================

export interface ExternalFactorCategory {
  name: string
  factors: ExternalFactor[]
}

export interface ExternalFactor {
  name: string
  status: 'positive' | 'warning' | 'normal'
  trend: 'up' | 'down' | 'neutral'
  note: string
}

export interface SeasonalEvent {
  id: string
  name: string
  period: string
  impact: '特高' | '高' | '中' | '低'
  type: 'inbound' | 'domestic' | 'both' | 'climate'
  description: string
}

export interface MonthlyForecast {
  month: string
  demandIndex: number
  climate: number
  inbound: number
  events: number
  access: number
  label: string
}

// ======================================
// Monthly Budget Types（N-1 / F-SET-04）
// ======================================

/** 月次予算。稼働率は 0〜1 の比率（実績側の occupancyRate と同じスケール） */
export interface MonthlyBudget {
  id: string
  tenantId: string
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
  createdAt: Date
  updatedAt: Date
}

/** GET/PUT /settings/budgets のレスポンス。未登録の月も budget: null で必ず含まれる */
export interface BudgetYear {
  hotelId: string
  year: number
  months: Array<{
    month: number
    budget: MonthlyBudget | null
  }>
}

/** PUT /settings/budgets のリクエストボディ。送った月だけが upsert される */
export interface UpsertBudgetsRequest {
  hotelId: string
  year: number
  months: Array<{
    month: number
    budgetRevenue?: number | null
    budgetRooms?: number | null
    budgetAdr?: number | null
    budgetOccupancy?: number | null
    budgetGuests?: number | null
    lastYearRevenue?: number | null
    lastYearRooms?: number | null
    lastYearAdr?: number | null
    lastYearOccupancy?: number | null
    lastYearGuests?: number | null
  }>
}

// ======================================
// Competitor Settings Types（N-2 / F-SET-03）
// ======================================

/** 競合ホテルの OTA 別 URL。キーは対応OTAに固定する（F-SET-03） */
export interface CompetitorOtaUrls {
  rakuten?: string | null
  jalan?: string | null
  ikkyu?: string | null
  expedia?: string | null
  agoda?: string | null
  booking?: string | null
  jtb?: string | null
  tripcom?: string | null
  /** 公式サイト（最安値保証のため取得対象 — #9） */
  official?: string | null
}

/** GET/POST/PUT /settings/competitors が返す競合ホテル（論理削除済みは返らない） */
export interface CompetitorSetting {
  id: string
  tenantId: string
  hotelId: string
  name: string
  address: string | null
  category: string | null
  otaUrls: CompetitorOtaUrls | null
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}

/** 1ホテルあたりに登録できる競合ホテルの上限（F-SET-03） */
export const MAX_COMPETITORS_PER_HOTEL = 5

// ======================================
// User Management Types（N-3）
// ======================================

/** PUT /users/:id のリクエストボディ。省略した項目は変更しない */
export interface UpdateUserRequest {
  name?: string
  role?: UserRole
  isActive?: boolean
}

/**
 * POST /auth/register のリクエストボディ。
 * tenantId は受け取らず、常に hotelId の所属テナントから導出される。
 * MANAGER が呼ぶ場合は hotelId 必須・自テナント内・role は ADMIN 以外に限る。
 */
export interface RegisterUserRequest {
  email: string
  /** 省略すると招待（一時パスワードを発行し、初回ログインで変更させる — #89） */
  password?: string
  name: string
  role?: UserRole
  hotelId?: string
  /** 所属テナントの直接指定。運営（PLATFORM_ADMIN）だけが使える（#81） */
  tenantId?: string
}

/**
 * パスワードを省略した登録（招待）の結果（#89）。
 * メールで本人に届けられたら temporaryPassword は null。届けられなければ作成者に1回だけ返る
 */
export interface UserInvitation {
  emailSent: boolean
  temporaryPassword: string | null
}

export interface RegisteredUser extends User {
  invitation: UserInvitation | null
}

/** 一時パスワードの発行結果（#89）。temporaryPassword はメールで届けられなかったときだけ返る */
export interface TemporaryPasswordResult {
  user: User
  emailSent: boolean
  temporaryPassword: string | null
}

// ======================================
// Platform（運営）Types（#81）
// ======================================

/** GET /api/v1/platform/tenants の1行 */
export interface TenantSummary {
  id: string
  name: string
  code: string
  isActive: boolean
  /** IP 制限（#12）が有効か */
  ipRestrictionEnabled: boolean
  createdAt: string
  updatedAt: string
  hotelCount: number
  userCount: number
}

// ======================================
// IP 制限（#12）
// ======================================

export interface IpAllowEntry {
  /** 単一アドレス（203.0.113.10）か範囲（203.0.113.0/24） */
  cidr: string
  label: string | null
}

/** GET /api/v1/settings/ip-restriction */
export interface IpRestrictionSettings {
  enabled: boolean
  entries: IpAllowEntry[]
  /** 呼び出した本人のアクセス元 IP */
  currentIp: string | null
}

// ======================================
// Trial（トライアル — 運営専用）
// ======================================

export type TrialKind = 'DEALER' | 'PROSPECT_HOTEL'

export const TRIAL_KIND_LABELS: Record<TrialKind, string> = {
  DEALER: '販売店様',
  PROSPECT_HOTEL: 'お客様',
}

export type TrialStatus = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED'

/** GET /api/v1/platform/trials の1行 */
export interface TrialSummary {
  /** 運営コンソール上の担当。未割当は全体管理者だけが操作できる */
  agencyId?: string | null
  id: string
  name: string
  kind: TrialKind
  note: string | null
  status: TrialStatus
  expiresAt: string
  /** 残り日数（切り上げ）。期限切れなら 0 */
  daysLeft: number
  /** 期限切れのとき、自動削除される日時 */
  purgeAt: string | null
  loginEmail: string | null
  lastLoginAt: string | null
  createdAt: string
}

export interface CreateTrialRequest {
  name: string
  kind: TrialKind
  days?: number
  note?: string | null
  loginEmail?: string
}

export interface UpdateTrialRequest {
  name?: string
  note?: string | null
  isActive?: boolean
  extendDays?: number
}

/** 運営だけが取得できる配布用情報。旧データのパスワードは復元できない */
export interface TrialLoginInfo {
  trial: TrialSummary
  password: string | null
  loginUrl?: string
  /** 期限付き・デモ専用の入力不要リンク。運営だけが取得する */
  shareUrl?: string
  redisplayable?: boolean
}

export interface TrialCredentials extends TrialLoginInfo {
  password: string
}

export interface RoomTypeInput {
  name: string
  code: string
  capacity: number
  count: number
  sortOrder?: number
}

// ======================================
// Alert Status Types（N-4）
// ======================================

export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED'

/**
 * PATCH /dashboard/alerts/:id のリクエストボディ。
 * ACKNOWLEDGED は OPERATOR も実行できるが、RESOLVED は MANAGER 以上に限る。
 */
export interface UpdateAlertStatusRequest {
  hotelId: string
  status: Extract<AlertStatus, 'ACKNOWLEDGED' | 'RESOLVED'>
}

// ======================================
// KPI Snapshot / Landing Simulation Types（N-5）
// ======================================

/** POST /dashboard/kpi/snapshot・POST /pricing/simulation/recompute のリクエストボディ */
export interface MonthTargetRequest {
  hotelId: string
  year: number
  month: number
}

/** 当日時点のKPIスナップショット（月初比較・日付比較の比較元 — F-DASH-04） */
export interface KpiSnapshot {
  id: string
  tenantId: string
  hotelId: string
  /** スナップショット取得日（YYYY-MM-DD） */
  snapshotDate: string
  targetYear: number
  targetMonth: number
  revenue: number | null
  soldRooms: number | null
  adr: number | null
  occupancy: number | null
  revPar: number | null
  guests: number | null
  createdAt: Date
}

/** 月間着地シミュレーション（F-DP-04） */
export interface MonthlyLandingSimulation {
  id: string
  tenantId: string
  hotelId: string
  year: number
  month: number
  projectedRevenue: number | null
  projectedAdr: number | null
  projectedOccupancy: number | null
  projectedRevPar: number | null
  projectedRooms: number | null
  computedAt: Date
}

/** POST /pricing/simulation/recompute のレスポンス */
export interface RecomputeSimulationResponse {
  simulation: MonthlyLandingSimulation
  /** 実績で積み上げた日数 */
  actualDays: number
  /** AI予測で積み上げた日数 */
  predictedDays: number
}

// ======================================
// Review Score Types（N-7 / F-ANA-04）
// ======================================

/**
 * OTA・レビューサイトごとの口コミ評価点（GET /analysis/reviews）。
 * 実運用では Phase 4 のスクレイピングが書き込む想定のテーブルで、
 * 現在は seed データが入っている（値そのものは実APIの応答）。
 */
export interface ReviewScore {
  id: string
  tenantId: string
  hotelId: string
  /** 取得元（rakuten / jalan / ikkyu / google / tripadvisor 等） */
  source: string
  /** 評価点（5点満点） */
  score: number
  /** 口コミ件数（取得できない場合は null） */
  reviewCount: number | null
  /** 取得日時（ISO 8601 文字列） */
  capturedAt: string
}

export type UsageEventType =
  | 'view_dashboard'
  | 'view_pricing'
  | 'view_analysis'
  | 'view_reports'
  | 'view_ai-summary'
  | 'view_settings'
  | 'pricing_saved'
  | 'report_exported'
  | 'chat_completed'
  | 'chat_sent'
  | 'chat_failed'
  | 'chat_retried'

export interface UsageDay {
  day: string
  counts: Partial<Record<UsageEventType, number>>
  lastAt: string
  lastByEvent?: Partial<Record<UsageEventType, string>>
  events?: Array<{ event: UsageEventType; at: string }>
}

export interface UsageAccount {
  userId?: string
  userName?: string
  userRole?: string
  tenantId?: string
  tenantName?: string
  hotelId?: string
  hotelName?: string
  agencyId?: string | null
  agencyName?: string
  createdAt?: string
  id: string
  name: string
  days: UsageDay[]
  email?: string | null
  lastLoginAt?: string | null
  expiresAt?: string
  status?: TrialStatus
}

export interface ProductionUsageTenant {
  id: string
  name: string
  isActive: boolean
  agencyId?: string | null
}

export interface UsageReport {
  generatedAt?: string
  startedAt: string | null
  accounts: UsageAccount[]
  source: 'trial' | 'customer'
}

/** App-approved ranks; never imply transmission to an external rate controller. */
export interface RankChange { date: string; roomTypeId: string; rank: number; keep?: boolean }
export interface ApprovedRank extends RankChange { decision?: "KEEP" | "UP" | "DOWN" | "SET"; previousRank?: number; label: string; approvedBy: string; approvedAt: string }
export interface RankApprovalState { hotelId: string; year: number; month: number; version: number; entries: ApprovedRank[]; previousDay?: { date: string; entries: ApprovedRank[] | null } }
export interface ApproveRanksRequest { hotelId: string; year: number; month: number; expectedVersion: number; password: string; changes: RankChange[] }
