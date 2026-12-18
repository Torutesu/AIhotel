"use client"
import { bookingBalance, type BookingComparison, type BookingLedgerRow } from "@shared/pricing"
import { mockPricingCalendarAllTypes } from "./demo-revenue"

// バックエンドAPIクライアント（C-6）。画面は必ず @/lib/api から import する。
// 呼び出し口（api オブジェクト）をここに置き、土台（client.ts）・型（types.ts）・
// デモ用データ（demo-data.ts）は別ファイルに分けている（#91）。
// ブラウザからは常に same-origin（相対パス）で呼び、app/api/[...path]/route.ts が
// サーバー専用の BACKEND_URL へ中継する（F-10）。

import type {
  User, HotelDto as Hotel, Event as HotelEvent, PriceRank, BudgetYear, UpsertBudgetsRequest,
  CompetitorSetting, RegisterUserRequest, UpdateUserRequest, UpdateAlertStatusRequest, ReviewScore,
  RoomType, RoomTypeInput, TenantSummary, AuditLogItem, RegisteredUser, RankApprovalState, ApproveRanksRequest
} from "@shared/types"
import {
  ApiClientError, getRefreshToken, storeTokens, clearTokens, MOCK_HOTEL, isDemoModeEnabled,
  markDemoDataInUse, storeMockUser, getMockUser, mockLoginAs, withDemoFallback, rawRequest,
  isDemoAdminConsole,
  rawBinaryRequest, type BinaryDownload
} from "./client"
import type {
  LoginResult, DashboardKpi, KpiSnapshot, AlertItem, AiSummary, PricingCalendar, PricingSimulation,
  RecomputeForecastResult, RecomputeSimulationResult, PricingStrategy, PricingStrategyInput, PricingLockPeriod, BookingCurve,
  DayInsight, DaySimulation,
  PriceBoundPeriod, CreatePriceBoundInput,
  CompetitorPrices, MonthlyTrend, CompetitorAnalysis, CreateEventInput, UpdateEventInput,
  CreatePriceRankInput, UpdateHotelSettingsInput, SetupStatus, CreateCompetitorInput, UpdateCompetitorInput,
  DashboardPreference, UserPreferences, CompetitorFetchSourceStatus, EventImportRow, ImportResult, NewHotelInput,
  NewHotelOpening, InventoryResponse, MfaStatus, MfaSetup, ChannelGrowthResponse
} from "./types"
import {
  mockDashboardKpi, mockAlerts, mockAiSummary,
  mockCompetitorPrices, mockMonthlyTrend, mockCompetitorAnalysis, getMockPriceRanks, mockStrategy,
  setMockStrategy, setMockEvents, getMockEvents, mockKpiSnapshots, mockPricingSimulation, mockBudgetYear,
  mockCompetitorSettings, mockUsers, mockReviewScores, updateMockAlertStatus, getMockDashboardPreference,
  setMockDashboardPreference, getMockPriceBounds, addMockPriceBound, removeMockPriceBound
} from "./demo-data"
import {
  mockPricingCalendarForRoomType, mockBookingCurveDetail, mockDayInsight, mockDaySimulation, getMockNewHotels, addMockNewHotel,
  updateMockNewHotel, removeMockNewHotel, importMockNewHotels, importMockEvents
} from "./demo-revenue"
import { adminEndpoints } from "./admin"
import { demoAdmin } from "./demo-admin"
import { mockChatReply } from "./demo-chat"
import { demoShared, demoSharedStatus } from "./demo-shared"
import { currentTrialId } from "@/lib/demo-trials/link"
import type { OperationsIdentity } from "@/lib/operations-types"
import { todayJstStr } from "@/lib/date"
import { analysisEndpoints } from "./analysis"
import { mockInventory, mockChannelGrowth } from "./demo-inventory"
import { externalSignalsEndpoints } from "./externalSignals"

/** AI チャットを待つ上限（ミリ秒） */
export const CHAT_TIMEOUT_MS = 60_000

// フロントエンドが扱うホテルは APIレスポンス型（weekendDays が number[] 確定）に統一する（U-6）
export type { Hotel, PriceRank, RoomType, RoomTypeInput, TenantSummary, AuditLogItem }
export type {
  TrialSummary, TrialKind, TrialStatus, CreateTrialRequest, UpdateTrialRequest, TrialCredentials,
  IpAllowEntry, IpRestrictionSettings
} from "@shared/types"
export type { Event as HotelEvent } from "@shared/types"
// Wave C の画面が使う型（X-1〜X-7）。backend の契約は shared/types が唯一の出所
export type {
  BudgetYear, MonthlyBudget, UpsertBudgetsRequest, CompetitorSetting, CompetitorOtaUrls,
  RegisterUserRequest, UpdateUserRequest, ReviewScore, AlertStatus, HotelType
} from "@shared/types"

export * from "./types"
export type * from "./externalSignals"
export {
  ApiClientError, getAccessToken, getRefreshToken, storeTokens, clearTokens, isDemoModeEnabled,
  isDemoDataInUse, subscribeDemoData, AUTH_EXPIRED_EVENT, isMfaCodeRequired
} from "./client"
export type { BinaryDownload } from "./client"

// ---- API surface ----

/** デモのトライアルの ID でログインした状態（画面はデモの管理者と同じサンプルデータ） */
function demoTrialResult(email: string, trial: { name: string; expiresAt: string }): LoginResult {
  const base = mockLoginAs("admin@demo-hotel.example.com")
  return {
    ...base,
    user: { ...base.user, id: `mock-trial-${email}`, email, name: trial.name, trial: { expiresAt: trial.expiresAt } },
  }
}

/** 運営コンソールの identity。AGENCY をテナント側の管理ロールへ昇格させない */
function demoOperationsResult(identity: OperationsIdentity): LoginResult {
  const role = identity.role === "PLATFORM_ADMIN" ? "PLATFORM_ADMIN" : "OPERATOR"
  const base = mockLoginAs(identity.email, { name: identity.name, role })
  return {
    ...base,
    user: { ...base.user, id: identity.id, email: identity.email, hotelId: null, tenantId: null, operationsAccess: identity },
  }
}

/**
 * デモモードのログイン（バックエンド未接続のとき）。
 * 共有保存が設定されていれば、運営（運営用 URL だけ）とトライアルの ID はサーバーで確認する。
 * 無ければこのタブの中で発行したトライアルだけを使う。固定の共通パスワードは使わない
 */
async function demoLogin(email: string, password: string): Promise<LoginResult> {
  const loginEmail = email.trim().toLowerCase()
  const trialId = currentTrialId()
  if ((await demoSharedStatus()).shared) {
    if (isDemoAdminConsole() && !trialId) {
      try {
        const result = await demoShared.adminLogin(loginEmail, password)
        if (result.loggedIn && result.identity) return demoOperationsResult(result.identity)
      } catch (error) {
        // 運営・代理店アカウントでなければトライアルとして試す。判別できないよう、
        // サーバーはアカウントの有無・誤ったパスワードを同じ401にそろえる
        if (!(error instanceof ApiClientError && error.status === 401)) throw error
      }
    }
    const trial = await demoShared.trialLogin(loginEmail, password, trialId ?? undefined)
    return demoTrialResult(trial.email, trial)
  } else {
    if (trialId) throw new ApiClientError(503, "トライアルの共有保存に接続できません。時間をおいて再度お試しください")
    const trial = demoAdmin.trialLogin(loginEmail, password)
    if (trial) return demoTrialResult(loginEmail, trial)
  }
  throw new ApiClientError(401, "メールアドレスまたはパスワードが正しくありません")
}

/**
 * リロード後にデモのユーザーを戻す。共有保存のトライアルは、停止・期限切れ・パスワード再発行・削除で
 * 使えなくなっていないかをサーバーに確かめ、使えなければログアウトさせる（401）
 */
async function restoreDemoUser(user: User): Promise<User & { hotel?: Hotel | null }> {
  const trialId = currentTrialId()
  if (trialId && !user.trial) {
    clearTokens()
    throw new ApiClientError(401, "このトライアルのパスワードでログインしてください")
  }
  if (user.operationsAccess || user.role === "PLATFORM_ADMIN") {
    try {
      const session = isDemoAdminConsole() ? await demoShared.adminSession() : null
      if (!session?.loggedIn || !session.identity) {
        throw new ApiClientError(401, "運営としてログインし直してください")
      }
      const identity = session.identity
      user = {
        ...user,
        id: identity.id,
        name: identity.name,
        email: identity.email,
        role: identity.role === "PLATFORM_ADMIN" ? "PLATFORM_ADMIN" : "OPERATOR",
        operationsAccess: identity,
        hotelId: null,
        tenantId: null,
      }
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) clearTokens()
      throw err
    }
  }
  const shared = user.trial ? (await demoSharedStatus()).shared : false
  if (trialId && !shared) throw new ApiClientError(503, "トライアルの共有保存に接続できません。再試行してください")
  if (user.trial && shared) {
    const session = await demoShared.trialSession(trialId ?? undefined)
    if (!session.active) {
      clearTokens()
      throw new ApiClientError(401, session.message)
    }
    return { ...user, name: session.name, trial: { expiresAt: session.expiresAt }, hotel: MOCK_HOTEL }
  }
  return { ...user, hotel: MOCK_HOTEL }
}

export const api = {
  rankApprovals(hotelId: string, year: number, month: number): Promise<RankApprovalState> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/rank-approvals?hotelId=${encodeURIComponent(hotelId)}&year=${year}&month=${month}`),
      () => demoShared.rankApprovals(hotelId, year, month),
    )
  },
  approveRanks(input: ApproveRanksRequest): Promise<RankApprovalState> {
    return withDemoFallback(
      () => rawRequest("/api/v1/pricing/rank-approvals", { method: "POST", body: JSON.stringify(input) }),
      () => demoShared.approveRanks(input),
    )
  },
  // 運営・管理者向け（取り込み・ホテル・部屋タイプ・テナント・一時パスワード・監査ログ）は admin.ts
  ...adminEndpoints,
  // 分析タブの内訳（チャネル別・部屋タイプ別・曜日別 — #88）は analysis.ts
  ...analysisEndpoints,
  ...externalSignalsEndpoints,

  async resumeOperatorSession(): Promise<LoginResult | null> {
    if (!isDemoModeEnabled() || !isDemoAdminConsole()) return null
    try {
      const session = await demoShared.adminSession()
      if (!session.loggedIn || !session.identity) return null
      const result = demoOperationsResult(session.identity)
      markDemoDataInUse()
      storeTokens(result.tokens.accessToken, result.tokens.refreshToken)
      storeMockUser(result.user)
      return result
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 401) return null
      throw error
    }
  },

  async resumeTrialSession(trialId: string): Promise<LoginResult | null> {
    if (!isDemoModeEnabled()) return null
    const session = await demoShared.trialSession(trialId)
    if (!session.active) return null
    const result = demoTrialResult(session.email, session)
    markDemoDataInUse()
    storeTokens(result.tokens.accessToken, result.tokens.refreshToken)
    storeMockUser(result.user)
    return result
  },

  async loginTrialLink(trialId: string, accessToken: string): Promise<LoginResult> {
    if (!isDemoModeEnabled()) throw new ApiClientError(403, "デモ専用のリンクです")
    const trial = await demoShared.trialLinkLogin(trialId, accessToken)
    const result = demoTrialResult(trial.email, trial)
    markDemoDataInUse()
    storeTokens(result.tokens.accessToken, result.tokens.refreshToken)
    storeMockUser(result.user)
    return result
  },

  /**
   * ログイン。多要素認証を有効にしている人は mfaCode（6桁のコードか回復コード）が要る。
   * 要るのに無いときは 401 で fieldErrors に mfaCode が入る（isMfaCodeRequired で判定する）
   */
  async login(email: string, password: string, mfaCode?: string): Promise<LoginResult> {
    if (isDemoModeEnabled() && currentTrialId()) {
      const result = await demoLogin("", password)
      markDemoDataInUse()
      storeTokens(result.tokens.accessToken, result.tokens.refreshToken)
      storeMockUser(result.user)
      return result
    }
    try {
      const result = await rawRequest<LoginResult>("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password, ...(mfaCode && { mfaCode }) }),
      })
      storeTokens(result.tokens.accessToken, result.tokens.refreshToken)
      return result
    } catch (err) {
      if (isDemoModeEnabled() && err instanceof ApiClientError && err.isBackendUnreachable) {
        markDemoDataInUse()
        const result = await demoLogin(email, password)
        storeTokens(result.tokens.accessToken, result.tokens.refreshToken)
        storeMockUser(result.user)
        return result
      }
      throw err
    }
  },

  async logout(): Promise<void> {
    if (isDemoModeEnabled() && getMockUser() && (await demoSharedStatus()).shared) {
      await Promise.all([demoShared.adminLogout(), demoShared.trialLogout()])
    }
    const refreshToken = getRefreshToken()
    if (refreshToken && !getMockUser()) {
      try {
        await rawRequest("/api/v1/auth/logout", {
          method: "POST",
          body: JSON.stringify({ refreshToken }),
        })
      } catch {
        // トークン失効済みでもローカルは消す
      }
    }
    clearTokens()
  },

  /**
   * 本人のパスワード変更（#89）。ほかの端末のセッションは失効し、この端末には新しいトークンが返る
   */
  async changePassword(currentPassword: string, newPassword: string): Promise<User> {
    const result = await rawRequest<LoginResult>("/api/v1/auth/password", {
      method: "PUT",
      body: JSON.stringify({ currentPassword, newPassword }),
    })
    storeTokens(result.tokens.accessToken, result.tokens.refreshToken)
    return result.user
  },

  /** すべての端末からログアウトする（#89）。この端末のトークンも消す */
  async logoutAll(): Promise<void> {
    try {
      await rawRequest("/api/v1/auth/logout-all", { method: "POST" })
    } finally {
      clearTokens()
    }
  },

  /** 本人の多要素認証の状態（21-3・23-2） */
  mfaStatus(): Promise<MfaStatus> {
    // デモ（バックエンド無し）では「この環境では使えない」と出す
    return withDemoFallback(
      () => rawRequest("/api/v1/auth/mfa"),
      () => ({ available: false, enabled: false, enabledAt: null, recoveryCodesRemaining: 0 }),
    )
  },

  /** 多要素認証の設定を始める。認証アプリに読ませる otpauth URI と、手で入れる鍵を返す */
  startMfaSetup(): Promise<MfaSetup> {
    return rawRequest("/api/v1/auth/mfa/setup", { method: "POST" })
  },

  /** パスワードと認証アプリのコードで有効にする。回復コードはこの戻り値で1回だけ得られる */
  enableMfa(password: string, code: string): Promise<{ recoveryCodes: string[] }> {
    return rawRequest("/api/v1/auth/mfa/enable", { method: "POST", body: JSON.stringify({ password, code }) })
  },

  /** パスワードとコード（か回復コード）で無効にする */
  async disableMfa(password: string, code: string): Promise<void> {
    await rawRequest("/api/v1/auth/mfa/disable", { method: "POST", body: JSON.stringify({ password, code }) })
  },

  /** 回復コードを作り直す。古い回復コードは使えなくなる */
  regenerateRecoveryCodes(code: string): Promise<{ recoveryCodes: string[] }> {
    return rawRequest("/api/v1/auth/mfa/recovery-codes", { method: "POST", body: JSON.stringify({ code }) })
  },

  me(): Promise<User & { hotel?: Hotel | null }> {
    if (isDemoModeEnabled()) {
      const mockUser = getMockUser()
      if (mockUser) {
        // リロード後にデモユーザーを復元した場合もデモ表示バナーを出す
        markDemoDataInUse()
        return restoreDemoUser(mockUser)
      }
    }
    return rawRequest("/api/v1/auth/me")
  },

  hotels(): Promise<Hotel[]> {
    return withDemoFallback(
      () => rawRequest("/api/v1/hotels"),
      () => [MOCK_HOTEL]
    )
  },

  bookingComparison(hotelId: string, year: number, month: number, baseDate: string): Promise<BookingComparison> {
    const params = new URLSearchParams({ hotelId, year: String(year), month: String(month), baseDate })
    return withDemoFallback(
      () => rawRequest(`/api/v1/dashboard/bookings/comparison?${params}`),
      () => {
        const today = todayJstStr()
        const shift = (isoDate: string, days: number) =>
          new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
        const rows: BookingLedgerRow[] = Array.from({ length: 80 }, (_, i) => {
          const checkInDate = new Date(Date.UTC(year, month - 1, (i % 28) + 1)).toISOString().slice(0, 10)
          return {
            bookedDate: shift(checkInDate, -(20 + (i % 90))),
            checkInDate,
            cancelledDate: i % 9 === 0 ? shift(checkInDate, -(1 + (i % 5))) : null,
            nights: 2,
            rooms: 1 + (i % 3),
            revenue: 24000 + (i % 5) * 5000,
            guests: 2,
          }
        })
        return {
          hotelId,
          year,
          month,
          baseDate,
          currentDate: today,
          records: rows.length,
          source: "sample" as const,
          before: bookingBalance(rows, year, month, baseDate, MOCK_HOTEL.totalRooms),
          current: bookingBalance(rows, year, month, today, MOCK_HOTEL.totalRooms),
        }
      }
    )
  },

  dashboardKpi(hotelId: string, year: number, month: number): Promise<DashboardKpi> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/dashboard/kpi?hotelId=${hotelId}&year=${year}&month=${month}`),
      () => mockDashboardKpi(hotelId, year, month)
    )
  },

  /**
   * KPI比較（月初比較・日付比較 — F-DASH-04）。
   * baseDate を省略すると対象月に紐づく全スナップショットを取得日の昇順で返す。
   */
  kpiComparison(
    hotelId: string,
    year: number,
    month: number,
    baseDate?: string
  ): Promise<KpiSnapshot[]> {
    const baseDateParam = baseDate ? `&baseDate=${baseDate}` : ""
    return withDemoFallback(
      () =>
        rawRequest(
          `/api/v1/dashboard/kpi/comparison?hotelId=${hotelId}&year=${year}&month=${month}${baseDateParam}`
        ),
      () => mockKpiSnapshots(hotelId, year, month, baseDate)
    )
  },

  /** 在庫表（F-DASH-08）。start から days 日、比較時点は今日 − compareDays */
  inventory(hotelId: string, start: string, days: number, compareDays: number): Promise<InventoryResponse> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/dashboard/inventory?hotelId=${hotelId}&start=${start}&days=${days}&compareDays=${compareDays}`),
      () => mockInventory(MOCK_HOTEL.totalRooms, start, days, compareDays)
    )
  },

  /** 伸び率の高いサイト（予約明細から。直近 days 日とその前の days 日） */
  channelGrowth(hotelId: string, days = 7): Promise<ChannelGrowthResponse> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/dashboard/channel-growth?hotelId=${hotelId}&days=${days}`),
      async () => mockChannelGrowth(days)
    )
  },

  /** minLevel を指定するとその重要度以上のみ取得（ダッシュボードは4＝Level 5・4のみ） */
  alerts(hotelId: string, minLevel?: number): Promise<AlertItem[]> {
    const levelParam = minLevel != null ? `&minLevel=${minLevel}` : ""
    return withDemoFallback(
      () => rawRequest(`/api/v1/dashboard/alerts?hotelId=${hotelId}${levelParam}`),
      () => mockAlerts(minLevel)
    )
  },

  /**
   * AI チャット（D-13）。会話はブラウザが持ち、毎回まとめて送る。context は開いている画面と月（質問に月が無いときの材料）。
   * 60秒で諦める（サーバーは45秒で Claude API を打ち切る）
   */
  chat(
    hotelId: string,
    messages: Array<{ role: "user" | "assistant"; content: string }>,
    context?: { tab?: string; year?: number; month?: number }
  ): Promise<{ reply: string }> {
    return withDemoFallback(
      async () => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS)
        try {
          return await rawRequest<{ reply: string }>("/api/v1/chat", {
            method: "POST",
            body: JSON.stringify({ hotelId, messages, ...(context ? { context } : {}) }),
            signal: controller.signal,
          })
        } catch (err) {
          if (controller.signal.aborted) throw new ApiClientError(504, "AI の答えに時間がかかっています。少し待ってから、質問を短くしてもう一度お試しください")
          throw err
        } finally {
          clearTimeout(timer)
        }
      },
      async () => ({ reply: mockChatReply(messages[messages.length - 1]?.content ?? "") })
    )
  },

  aiSummary(hotelId: string, section?: string): Promise<AiSummary | null> {
    const sectionParam = section ? `&section=${encodeURIComponent(section)}` : ""
    return withDemoFallback(
      () => rawRequest(`/api/v1/dashboard/ai-summary?hotelId=${hotelId}${sectionParam}`),
      () => mockAiSummary(section)
    )
  },

  /** 日別価格カレンダー。roomTypeId を渡すとそのタイプの数値（省くと ALL = 全タイプの合計 — 2026-10-24） */
  pricingCalendar(hotelId: string, year: number, month: number, roomTypeId?: string): Promise<PricingCalendar> {
    const typeQuery = roomTypeId ? `&roomTypeId=${encodeURIComponent(roomTypeId)}` : ""
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/calendar?hotelId=${hotelId}&year=${year}&month=${month}${typeQuery}`),
      () =>
        roomTypeId
          ? mockPricingCalendarForRoomType(hotelId, year, month, roomTypeId)
          : mockPricingCalendarAllTypes(hotelId, year, month)
    )
  },

  /** 日のAI分析: 日のタイプと推移・型の典型・同じタイプの日・その日の外部要因（2026-10 PDF b03） */
  dayInsight(hotelId: string, date: string): Promise<DayInsight> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/day-insight?hotelId=${hotelId}&date=${date}`),
      () => mockDayInsight(hotelId, date)
    )
  },

  /** 日単位のシミュレーション（保存しない — 2026-10 PDF b01）。rank を渡すとそのランクでも試算する */
  daySimulation(hotelId: string, date: string, rank?: number): Promise<DaySimulation> {
    const params = new URLSearchParams({ hotelId, date })
    if (rank != null) params.set("rank", String(rank))
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/day-simulation?${params.toString()}`),
      () => mockDaySimulation(hotelId, date, rank)
    )
  },

  pricingStrategy(hotelId: string): Promise<PricingStrategy> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/strategy?hotelId=${hotelId}`),
      () => ({ ...mockStrategy, hotelId })
    )
  },

  updatePricingStrategy(hotelId: string, input: PricingStrategyInput): Promise<PricingStrategy> {
    return withDemoFallback(
      () =>
        rawRequest("/api/v1/pricing/strategy", {
          method: "PUT",
          body: JSON.stringify({ hotelId, ...input }),
        }),
      () => {
        return setMockStrategy({ ...mockStrategy, hotelId, ...input })
      }
    )
  },

  /** 推奨を固定する期間（#17）。今日以降に終わるものだけが返る */
  pricingLocks(hotelId: string): Promise<PricingLockPeriod[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/locks?hotelId=${hotelId}`),
      () => []
    )
  },

  createPricingLock(input: { hotelId: string; startDate: string; endDate: string; reason?: string }): Promise<PricingLockPeriod> {
    return rawRequest("/api/v1/pricing/locks", { method: "POST", body: JSON.stringify(input) })
  },

  deletePricingLock(hotelId: string, id: string): Promise<void> {
    return rawRequest(`/api/v1/pricing/locks/${id}?hotelId=${hotelId}`, { method: "DELETE" })
  },

  /** 期間・曜日ごとの価格の幅（推奨ランクの下限・上限 — D-11）。今日以降に終わるものだけが返る */
  priceBounds(hotelId: string): Promise<PriceBoundPeriod[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/bounds?hotelId=${hotelId}`),
      () => getMockPriceBounds()
    )
  },

  createPriceBound(input: CreatePriceBoundInput): Promise<PriceBoundPeriod> {
    return withDemoFallback(
      () => rawRequest("/api/v1/pricing/bounds", { method: "POST", body: JSON.stringify(input) }),
      () => addMockPriceBound(input)
    )
  },

  deletePriceBound(hotelId: string, id: string): Promise<void> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/bounds/${id}?hotelId=${hotelId}`, { method: "DELETE" }),
      () => removeMockPriceBound(id)
    )
  },

  /**
   * 月次着地シミュレーション（F-DP-04）。
   * 行が無い月は simulation が null で返る。フロントエンドで平均値を捏造しないこと。
   */
  pricingSimulation(hotelId: string, year: number, month: number): Promise<PricingSimulation> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/pricing/simulation?hotelId=${hotelId}&year=${year}&month=${month}`),
      () => mockPricingSimulation(hotelId, year, month)
    )
  },

  /**
   * 需要予測の再計算（F-DP-03「AI予測値へリセット」／F-DP-05）。MANAGER 以上。
   * startDate は本日（JST）以降でなければバックエンドが 400 を返す。
   */
  recomputeForecast(
    hotelId: string,
    range?: { startDate?: string; endDate?: string }
  ): Promise<RecomputeForecastResult> {
    return rawRequest("/api/v1/pricing/recompute", {
      method: "POST",
      body: JSON.stringify({ hotelId, ...range }),
    })
  },

  /**
   * 月間着地シミュレーションの再計算（F-DP-04 / N-5）。MANAGER 以上。
   * 需要予測（recomputeForecast）を更新しただけでは着地予測は変わらないため、
   * 「AI予測値へリセット」では予測の再計算に続けてこれを呼ぶ（#77）。
   */
  recomputeSimulation(hotelId: string, year: number, month: number): Promise<RecomputeSimulationResult> {
    return rawRequest("/api/v1/pricing/simulation/recompute", {
      method: "POST",
      body: JSON.stringify({ hotelId, year, month }),
    })
  },

  /**
   * 月次レポート（PDF / Excel）のダウンロード（F-REP-01/02）。
   * レスポンスはバイナリのため Blob を返す。保存はコンポーネント側で行う。
   */
  monthlyReport(
    hotelId: string,
    year: number,
    month: number,
    format: "pdf" | "excel" | "csv"
  ): Promise<BinaryDownload> {
    return rawBinaryRequest(
      `/api/v1/reports/monthly?hotelId=${hotelId}&year=${year}&month=${month}&format=${format}`
    )
  },

  /** 期間レポート（四半期・年次・カスタム）。開始の年月から months か月（24か月まで） */
  periodReport(
    hotelId: string,
    range: { fromYear: number; fromMonth: number; months: number; kind: "quarterly" | "annual" | "custom" },
    format: "pdf" | "excel" | "csv"
  ): Promise<BinaryDownload> {
    return rawBinaryRequest(
      `/api/v1/reports/period?hotelId=${hotelId}&fromYear=${range.fromYear}&fromMonth=${range.fromMonth}&months=${range.months}&kind=${range.kind}&format=${format}`
    )
  },

  bookingCurve(hotelId: string, date: string): Promise<BookingCurve> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/daily/booking-curve?hotelId=${hotelId}&date=${date}`),
      () => mockBookingCurveDetail(hotelId, date)
    )
  },

  competitorPrices(hotelId: string, startDate: string, endDate: string): Promise<CompetitorPrices> {
    return withDemoFallback(
      () =>
        rawRequest(
          `/api/v1/daily/competitor-prices?hotelId=${hotelId}&startDate=${startDate}&endDate=${endDate}`
        ),
      () => mockCompetitorPrices(hotelId, startDate, endDate)
    )
  },

  monthlyTrend(hotelId: string, year: number): Promise<MonthlyTrend> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/monthly?hotelId=${hotelId}&year=${year}`),
      () => mockMonthlyTrend(hotelId, year)
    )
  },

  competitorAnalysis(hotelId: string, startDate: string, endDate: string): Promise<CompetitorAnalysis> {
    return withDemoFallback(
      () =>
        rawRequest(
          `/api/v1/analysis/competitor?hotelId=${hotelId}&startDate=${startDate}&endDate=${endDate}`
        ),
      () => mockCompetitorAnalysis(hotelId, startDate, endDate)
    )
  },

  priceRanks(hotelId: string): Promise<PriceRank[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/price-ranks?hotelId=${hotelId}`),
      () => getMockPriceRanks(hotelId)
    )
  },

  /** 料金ランクの追加（MANAGER以上。最大40段階 — F-SET-02） */
  createPriceRank(input: CreatePriceRankInput): Promise<PriceRank> {
    return rawRequest("/api/v1/settings/price-ranks", {
      method: "POST",
      body: JSON.stringify(input),
    })
  },

  /** 料金ランクの削除（MANAGER以上 — F-SET-02） */
  deletePriceRank(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/price-ranks/${id}?hotelId=${hotelId}`, {
      method: "DELETE",
    })
  },

  updatePriceRank(
    id: string,
    hotelId: string,
    data: Partial<Omit<CreatePriceRankInput, "hotelId" | "rank">>
  ): Promise<PriceRank> {
    return withDemoFallback(
      () =>
        rawRequest<PriceRank>(`/api/v1/settings/price-ranks/${id}?hotelId=${hotelId}`, {
          method: "PUT",
          body: JSON.stringify(data),
        }),
      () => {
        // デモ時はメモリ上のランクを書き換えて、保存操作の結果を画面で確認できるようにする
        const ranks = getMockPriceRanks(hotelId)
        const target = ranks.find((r) => r.id === id)
        if (!target) throw new ApiClientError(404, "料金ランクが見つかりません")
        Object.assign(target, data)
        return target
      }
    )
  },

  /** 初期設定の進み具合（#13）。デモでは完了扱いにする */
  hotelSetupStatus(hotelId: string): Promise<SetupStatus> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/hotels/${hotelId}/setup-status`),
      () => ({ hotelId, ready: true, items: [] })
    )
  },

  updateHotelSettings(hotelId: string, data: UpdateHotelSettingsInput): Promise<Hotel> {
    return withDemoFallback(
      () =>
        rawRequest<Hotel>(`/api/v1/settings/hotel/${hotelId}`, {
          method: "PUT",
          body: JSON.stringify(data),
        }),
      () => {
        // デモ時はメモリ上のホテル設定を書き換えて保存操作を確認できるようにする
        Object.assign(MOCK_HOTEL, data, { updatedAt: new Date() })
        return MOCK_HOTEL
      }
    )
  },

  events(hotelId: string, startDate?: string, endDate?: string): Promise<HotelEvent[]> {
    const params = new URLSearchParams({ hotelId })
    if (startDate) params.set("startDate", startDate)
    if (endDate) params.set("endDate", endDate)
    return withDemoFallback(
      () => rawRequest(`/api/v1/events?${params.toString()}`),
      () => getMockEvents(hotelId)
    )
  },

  createEvent(input: CreateEventInput): Promise<HotelEvent> {
    return withDemoFallback(
      () =>
        rawRequest("/api/v1/events", {
          method: "POST",
          body: JSON.stringify(input),
        }),
      () => {
        const newEvent: HotelEvent = {
          id: `mock-event-${Date.now()}`,
          hotelId: input.hotelId,
          name: input.name,
          type: input.type,
          startDate: new Date(input.startDate),
          endDate: new Date(input.endDate),
          location: input.location,
          expectedImpact: input.expectedImpact,
          description: input.description,
          excludeFromHistory: input.excludeFromHistory,
        }
        getMockEvents(input.hotelId).push(newEvent)
        return newEvent
      }
    )
  },

  updateEvent(id: string, hotelId: string, input: UpdateEventInput): Promise<HotelEvent> {
    return withDemoFallback(
      () =>
        rawRequest(`/api/v1/events/${id}?hotelId=${hotelId}`, {
          method: "PUT",
          body: JSON.stringify(input),
        }),
      () => {
        const list = getMockEvents(hotelId)
        const found = list.find((e) => e.id === id)
        if (!found) throw new ApiClientError(404, "イベントが見つかりません")
        const { startDate, endDate, ...rest } = input
        const updated: HotelEvent = {
          ...found,
          ...rest,
          ...(startDate ? { startDate: new Date(startDate) } : {}),
          ...(endDate ? { endDate: new Date(endDate) } : {}),
        }
        setMockEvents(list.map((e) => (e.id === id ? updated : e)))
        return updated
      }
    )
  },

  deleteEvent(id: string, hotelId: string): Promise<void> {
    return withDemoFallback(
      () =>
        rawRequest(`/api/v1/events/${id}?hotelId=${hotelId}`, {
          method: "DELETE",
        }),
      () => {
        setMockEvents(getMockEvents(hotelId).filter((e) => e.id !== id))
      }
    )
  },

  /** イベントの取り込み（外部需要動向の規定フォーム。dryRun で確認 → 取り込み。MANAGER 以上） */
  importEvents(hotelId: string, rows: EventImportRow[], dryRun: boolean): Promise<ImportResult> {
    return withDemoFallback(
      () => rawRequest("/api/v1/events/import", { method: "POST", body: JSON.stringify({ hotelId, rows, dryRun }) }),
      () => importMockEvents(hotelId, rows, dryRun)
    )
  },

  // ---- 周辺の新規ホテル（外部需要動向 — 2026-10） ----

  newHotels(hotelId: string): Promise<NewHotelOpening[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/new-hotels?hotelId=${encodeURIComponent(hotelId)}`),
      () => getMockNewHotels(hotelId)
    )
  },

  createNewHotel(hotelId: string, input: NewHotelInput): Promise<NewHotelOpening> {
    return withDemoFallback(
      () => rawRequest("/api/v1/new-hotels", { method: "POST", body: JSON.stringify({ hotelId, ...input }) }),
      () => addMockNewHotel(hotelId, input)
    )
  },

  updateNewHotel(hotelId: string, id: string, input: Partial<NewHotelInput>): Promise<NewHotelOpening> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/new-hotels/${id}?hotelId=${encodeURIComponent(hotelId)}`, { method: "PUT", body: JSON.stringify(input) }),
      () => updateMockNewHotel(hotelId, id, input)
    )
  },

  deleteNewHotel(hotelId: string, id: string): Promise<void> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/new-hotels/${id}?hotelId=${encodeURIComponent(hotelId)}`, { method: "DELETE" }),
      () => removeMockNewHotel(hotelId, id)
    )
  },

  importNewHotels(hotelId: string, rows: NewHotelInput[], dryRun: boolean): Promise<ImportResult> {
    return withDemoFallback(
      () => rawRequest("/api/v1/new-hotels/import", { method: "POST", body: JSON.stringify({ hotelId, rows, dryRun }) }),
      () => importMockNewHotels(hotelId, rows, dryRun)
    )
  },

  // ---- 月次予算（X-1 / N-1 / F-SET-04） ----

  /** 年単位の月次予算。未登録の月も budget: null で必ず12件返る */
  budgets(hotelId: string, year: number): Promise<BudgetYear> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/budgets?hotelId=${hotelId}&year=${year}`),
      () => mockBudgetYear(hotelId, year)
    )
  },

  /**
   * 月次予算の一括保存（MANAGER以上）。送った月だけが upsert される。
   * 稼働率は 0〜1 の比率で送ること（UI 側のパーセント入力は呼び出し元で変換する）。
   */
  saveBudgets(input: UpsertBudgetsRequest): Promise<BudgetYear> {
    return rawRequest("/api/v1/settings/budgets", {
      method: "PUT",
      body: JSON.stringify(input),
    })
  },

  // ---- 競合ホテル（X-2 / N-2 / F-SET-03） ----

  /** 競合ホテル一覧（有効なもののみ。最大5件） */
  competitorSettings(hotelId: string): Promise<CompetitorSetting[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/competitors?hotelId=${hotelId}`, { headers: { "X-Revest-Include-Paused": "1" } }),
      () => mockCompetitorSettings(hotelId)
    )
  },

  /** 競合価格の取得状況（取得元ごとの最後の実行・最後の成功・連続失敗 — #9 段階C） */
  competitorFetchStatus(hotelId: string): Promise<CompetitorFetchSourceStatus[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/competitors/fetch-status?hotelId=${hotelId}`),
      () => []
    )
  },

  /** 競合ホテルの追加（MANAGER以上）。6件目は 400 になる */
  createCompetitor(input: CreateCompetitorInput): Promise<CompetitorSetting> {
    return rawRequest("/api/v1/settings/competitors", {
      method: "POST",
      body: JSON.stringify(input),
    })
  },

  /** 競合ホテルの更新（MANAGER以上） */
  updateCompetitor(
    id: string,
    hotelId: string,
    input: UpdateCompetitorInput
  ): Promise<CompetitorSetting> {
    return rawRequest(`/api/v1/settings/competitors/${id}?hotelId=${hotelId}`, {
      method: "PUT",
      body: JSON.stringify(input),
    })
  },

  /** 競合ホテルの削除（MANAGER以上・論理削除） */
  deleteCompetitor(id: string, hotelId: string): Promise<void> {
    return rawRequest(`/api/v1/settings/competitors/${id}?hotelId=${hotelId}`, {
      method: "DELETE",
    })
  },

  // ---- ユーザー管理（X-3 / N-3 / #62） ----
  // いずれも自テナント内に限定される（ADMIN も例外ではない）。テナントを越えられるのは運営のみ。

  /** 同一テナントのユーザー一覧（ADMIN / MANAGER のみ。OPERATOR は 403） */
  users(hotelId: string): Promise<User[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/users?hotelId=${hotelId}`),
      () => mockUsers(hotelId)
    )
  },

  /** ユーザーの名前・ロール・有効/無効の変更（自テナント内の ADMIN / MANAGER。運営ロールの付与は運営のみ） */
  updateUser(id: string, input: UpdateUserRequest): Promise<User> {
    return rawRequest(`/api/v1/users/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    })
  },

  /** ユーザーの招待（ADMIN / MANAGER）。作成先テナントは常に呼び出し元のテナント。MANAGER はホテル指定が必須 */
  registerUser(input: RegisterUserRequest): Promise<RegisteredUser> {
    return rawRequest("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(input),
    })
  },

  // ---- アラート操作（X-4 / N-4） ----

  /**
   * アラートの状態遷移。ACKNOWLEDGED は全ロール、RESOLVED は MANAGER 以上。
   * RESOLVED から ACKNOWLEDGED へ戻す操作はバックエンドが 400 で拒否する。
   */
  updateAlertStatus(
    id: string,
    hotelId: string,
    status: UpdateAlertStatusRequest["status"]
  ): Promise<AlertItem> {
    return withDemoFallback(
      () =>
        rawRequest(`/api/v1/dashboard/alerts/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ hotelId, status }),
        }),
      () => {
        // デモ時はメモリ上のアラートの状態を変え、確認済み・解決済みの操作を画面で確かめられるようにする
        const updated = updateMockAlertStatus(id, status)
        if (!updated) throw new ApiClientError(404, "アラートが見つかりません")
        return updated
      }
    )
  },

  // ---- 口コミ評価点（X-6 / N-7 / F-ANA-04） ----

  /** OTA別の口コミ評価点（取得日の降順・最大50件） */
  reviewScores(hotelId: string): Promise<ReviewScore[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/reviews?hotelId=${hotelId}`),
      () => mockReviewScores(hotelId)
    )
  },

  // ---- KPIスナップショット取得（X-7 / N-5） ----

  /**
   * 当日時点のKPIスナップショットを保存する（MANAGER以上）。
   * 通常は日次バッチが実行する処理で、同じ日・同じ対象月に対して冪等。
   */
  createKpiSnapshot(hotelId: string, year: number, month: number): Promise<KpiSnapshot> {
    return rawRequest("/api/v1/dashboard/kpi/snapshot", {
      method: "POST",
      body: JSON.stringify({ hotelId, year, month }),
    })
  },

  // ---- 画面表示設定（#51-2） ----

  /** 自分の表示設定を取得する。未保存ならバックエンドが既定値を返す */
  getPreferences(hotelId: string): Promise<UserPreferences> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/preferences?hotelId=${hotelId}`),
      () => ({ hotelId, dashboard: getMockDashboardPreference() })
    )
  },

  /** 自分の表示設定を保存する（ロール不問。他人の設定には影響しない） */
  updatePreferences(
    hotelId: string,
    dashboard: DashboardPreference
  ): Promise<UserPreferences> {
    return withDemoFallback(
      () =>
        rawRequest("/api/v1/preferences", {
          method: "PUT",
          body: JSON.stringify({ hotelId, dashboard }),
        }),
      () => ({ hotelId, dashboard: setMockDashboardPreference(dashboard) })
    )
  },
}
