// デモモード用のサンプルデータ（#91 で lib/api.ts から分割）。
// NEXT_PUBLIC_DEMO_MODE=true でバックエンドに接続できないときだけ使われ、
// 本番ビルドではツリーシェイクで成果物から消える（scripts/verify-demo-mode.mjs で検証）。

import type {
  AlertStatus,
  AuditLogItem,
  BudgetYear,
  CompetitorSetting,
  Event as HotelEvent,
  PriceRank,
  ReviewScore,
  RoomType,
  User,
} from "@shared/types"
import { parseDateStr, parseWeekendDays, startOfTodayJst } from "@/lib/date"
import { createSeededRandom } from "@/lib/format"
import {
  MOCK_ACCOUNTS,
  MOCK_HOTEL_ID,
  MOCK_HOTEL,
  MOCK_TENANT_ID,
} from "./demo-identity"
import {
  ComparisonAxis,
  ActualSummary,
  DashboardKpi,
  AlertItem,
  AiSummary,
  PricingCalendarDay,
  PricingCalendar,
  PricingStrategy,
  PriceBoundPeriod,
  CreatePriceBoundInput,
  CompetitorPrices,
  MonthlyTrend,
  CompetitorAnalysis,
  KpiSnapshot,
  MonthlyBudgetRow,
  PricingSimulation,
  ChannelBreakdown,
  RoomTypeBreakdown,
  DashboardPreference,
} from "./types"

// ---- Dev-only demo data (ダッシュボード/ダイナミックプライシング画面用) ----
// バックエンドの seed データと近い分布になるよう簡易な季節・曜日変動を再現しているだけの
// ダミー値。実データではない。

export function toLocalDateStr(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function isMockWeekend(date: Date): boolean {
  return parseWeekendDays(MOCK_HOTEL.weekendDays).includes(date.getDay())
}

export function mockSeasonBoost(month: number): number {
  return 1 + 0.1 * Math.sin(((month + 1) / 12) * 2 * Math.PI)
}

export function mockDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

export function mockRankToPrice1P(rank: number): number {
  const ratio = (rank - 1) / 39
  return Math.round(6500 + ratio * 23500)
}

export function mockDashboardKpi(hotelId: string, year: number, month: number): DashboardKpi {
  const totalRooms = MOCK_HOTEL.totalRooms
  const numDays = mockDaysInMonth(year, month)
  const today = startOfTodayJst()
  const rng = createSeededRandom(year * 100 + month)
  const boost = mockSeasonBoost(month)

  let totalRevenue = 0
  let soldRoomsSum = 0
  let guestsSum = 0
  let actualDays = 0
  const dailyTrend: DashboardKpi["dailyTrend"] = []

  for (let d = 1; d <= numDays; d++) {
    const date = new Date(year, month - 1, d)
    const weekend = isMockWeekend(date)
    const occupancy = Math.min(1, Math.max(0.3, (weekend ? 0.9 : 0.72) * boost + (rng() - 0.5) * 0.12))
    const adr = Math.round((weekend ? 23000 : 16500) * boost + (rng() - 0.5) * 1000)
    const isActual = date <= today
    const soldRooms = Math.round(occupancy * totalRooms)

    if (isActual) {
      actualDays += 1
      totalRevenue += soldRooms * adr
      soldRoomsSum += soldRooms
      guestsSum += Math.round(soldRooms * (1.3 + rng() * 0.4))
    }

    dailyTrend.push({
      date: toLocalDateStr(date),
      occupancy: isActual ? Number(occupancy.toFixed(3)) : null,
      adr: isActual ? adr : null,
      predictedOccupancy: Number(Math.min(1, occupancy + (rng() - 0.5) * 0.06).toFixed(3)),
      predictedAdr: Math.round(adr * (1 + (rng() - 0.5) * 0.05)),
      // 前年同月同日の実績（モックでは当年から数%低い水準として生成）
      lastYearOccupancy: Number(Math.max(0.2, occupancy * (0.93 + rng() * 0.06)).toFixed(3)),
      lastYearAdr: Math.round(adr * (0.9 + rng() * 0.06)),
      isActual,
    })
  }

  const adr = soldRoomsSum > 0 ? Math.round(totalRevenue / soldRoomsSum) : 0
  const occupancyRate = actualDays > 0 ? soldRoomsSum / (totalRooms * actualDays) : 0
  const revPar = actualDays > 0 ? totalRevenue / (totalRooms * actualDays) : 0
  // DOR = 宿泊人数 / 販売室数（1室あたり平均利用人数）
  const dor = soldRoomsSum > 0 ? Math.round((guestsSum / soldRoomsSum) * 100) / 100 : 0
  const guestUnitPrice = guestsSum > 0 ? Math.round(totalRevenue / guestsSum) : 0

  const budgetOccupancy = 0.78
  const budgetAdr = 18500
  const budgetRevenue = Math.round(budgetAdr * budgetOccupancy * totalRooms * numDays)
  const budgetRevenueToDate = actualDays > 0 ? Math.round((budgetRevenue / numDays) * actualDays) : null
  const lastYearRevenue = Math.round(budgetRevenue * 0.95)
  const lastYearAdr = 17200
  const lastYearOccupancy = 0.74

  const mockRatio = (actual: number | null, target: number | null): number | null =>
    actual == null || target == null || target === 0 ? null : Number((actual / target).toFixed(3))

  const mockAxis = (
    budgetRev: number | null,
    lastYearRev: number | null,
    actualRevenue: number,
    actualAdr: number,
    actualOccupancy: number
  ): ComparisonAxis => ({
    budgetRevenue: budgetRev,
    budgetRevenueRatio: mockRatio(actualRevenue, budgetRev),
    budgetAdr,
    budgetAdrRatio: mockRatio(actualAdr, budgetAdr),
    budgetOccupancy,
    budgetOccupancyRatio: mockRatio(actualOccupancy, budgetOccupancy),
    lastYearRevenue: lastYearRev,
    lastYearRevenueRatio: mockRatio(actualRevenue, lastYearRev),
    lastYearAdr,
    lastYearAdrRatio: mockRatio(actualAdr, lastYearAdr),
    lastYearOccupancy,
    lastYearOccupancyRatio: mockRatio(actualOccupancy, lastYearOccupancy),
  })

  // 年度累計（4月始まり）のモック: 経過月数ぶんを当月実績から外挿する
  const fiscalMonth = MOCK_HOTEL.fiscalYearStartMonth ?? 4
  const fiscalStartYear = month >= fiscalMonth ? year : year - 1
  const elapsedFiscalMonths = (month - fiscalMonth + 12) % 12 + 1
  const fiscalRevenue = Math.round(totalRevenue * elapsedFiscalMonths * 0.98)
  const fiscalBudgetRevenue = Math.round((budgetRevenueToDate ?? 0) * elapsedFiscalMonths)
  const fiscalLastYearRevenue = Math.round(fiscalBudgetRevenue * 0.95)
  const fiscalSoldRooms = soldRoomsSum * elapsedFiscalMonths
  const fiscalGuests = guestsSum * elapsedFiscalMonths
  const fiscalAdr = fiscalSoldRooms > 0 ? Math.round(fiscalRevenue / fiscalSoldRooms) : 0

  const groupNights = Math.floor(soldRoomsSum * 0.22)
  const individualNights = soldRoomsSum - groupNights
  const groupAdr = Math.round(adr * 0.85)
  const monthSummary: ActualSummary = {
    roomRevenue: Math.round(totalRevenue),
    soldRooms: soldRoomsSum,
    adr,
    occupancyRate: Number(occupancyRate.toFixed(3)),
    revPar: Math.round(revPar),
    guests: guestsSum,
    dor,
    guestUnitPrice,
    actualDays,
  }

  return {
    hotelId,
    year,
    month,
    summary: monthSummary,
    segmentAdr: {
      total: { roomRevenue: soldRoomsSum ? totalRevenue : null, roomNights: soldRoomsSum, adr: soldRoomsSum ? adr : null },
      individual: { roomRevenue: individualNights ? totalRevenue - groupNights * groupAdr : null, roomNights: individualNights, adr: individualNights ? Math.round((totalRevenue - groupNights * groupAdr) / individualNights) : null },
      group: { roomRevenue: groupNights ? groupNights * groupAdr : null, roomNights: groupNights, adr: groupNights ? groupAdr : null },
      groupTypes: groupNights ? [{ groupType: "一般団体", roomRevenue: groupNights * groupAdr, roomNights: groupNights, adr: groupAdr }] : [],
      unpricedRoomNights: 0, unknownRoomNights: 0,
    },
    comparison:
      actualDays > 0 && budgetRevenueToDate
        ? {
            budgetRevenue,
            budgetRevenueToDate,
            budgetRatioToDate: Number((totalRevenue / budgetRevenueToDate).toFixed(3)),
            budgetAdr,
            budgetOccupancy,
            lastYearRevenue,
            lastYearRatio: Number((totalRevenue / (lastYearRevenue * (actualDays / numDays))).toFixed(3)),
            lastYearAdr,
            lastYearOccupancy,
            toDate: mockAxis(
              budgetRevenueToDate,
              Math.round(lastYearRevenue * (actualDays / numDays)),
              totalRevenue,
              adr,
              occupancyRate
            ),
            cumulative: mockAxis(budgetRevenue, lastYearRevenue, totalRevenue, adr, occupancyRate),
            fiscalYear: mockAxis(
              fiscalBudgetRevenue,
              fiscalLastYearRevenue,
              fiscalRevenue,
              fiscalAdr,
              occupancyRate
            ),
            fiscalYearLabel: `${fiscalStartYear}年度（${fiscalMonth}月〜${month}月）`,
            actualSummary: {
              toDate: monthSummary,
              cumulative: monthSummary,
              fiscalYear: {
                roomRevenue: fiscalRevenue,
                soldRooms: fiscalSoldRooms,
                adr: fiscalAdr,
                occupancyRate: Number(occupancyRate.toFixed(3)),
                revPar: Math.round(revPar),
                guests: fiscalGuests,
                dor: fiscalSoldRooms > 0 ? Number((fiscalGuests / fiscalSoldRooms).toFixed(2)) : 0,
                guestUnitPrice: fiscalGuests > 0 ? Math.round(fiscalRevenue / fiscalGuests) : 0,
                actualDays: actualDays * elapsedFiscalMonths,
              },
            },
          }
        : null,
    dailyTrend,
    simulation: {
      projectedRevenue: Math.round(budgetAdr * 1.02 * 0.81 * totalRooms * numDays),
      projectedAdr: Math.round(budgetAdr * 1.02),
      projectedOccupancy: 0.81,
      projectedRevPar: Math.round(budgetAdr * 1.02 * 0.81),
    },
  }
}

/** 先々の注意点に使う日（翌月1日・40日後）。アラートと AI 解説で同じ日を指す（2026-10-23 の画面修正 a01） */
function demoUpcomingDates(today = startOfTodayJst()) {
  const nextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 1)
  const ahead = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 40)
  return {
    nextMonth,
    ahead,
    aheadLabel: `${ahead.getMonth() + 1}/${ahead.getDate()}（${"日月火水木金土"[ahead.getDay()]}）`,
  }
}

export function mockAlerts(minLevel?: number): AlertItem[] {
  const today = startOfTodayJst()
  const detectedAt = new Date().toISOString()
  const plusDays = (n: number) => {
    const d = new Date(today)
    d.setDate(d.getDate() + n)
    return toLocalDateStr(d)
  }
  const upcoming = demoUpcomingDates(today)
  const all: AlertItem[] = [
    {
      id: "mock-alert-1",
      severity: "RED",
      level: 5,
      title: "稼働率が予算を大幅に下回っています",
      message: "対象日の予約積上が予算比 -18pt です。価格ランクの引き下げを検討してください。",
      linkTab: "pricing",
      targetDate: plusDays(4),
      status: "OPEN",
      detectedAt,
    },
    {
      id: "mock-alert-2",
      severity: "YELLOW",
      level: 4,
      title: "競合価格との乖離が拡大",
      message: "対象日の自社価格が競合水準より 12% 高くなっています。経過観察してください。",
      linkTab: "daily",
      targetDate: plusDays(2),
      status: "OPEN",
      detectedAt,
    },
    // 先々（翌月以降）の注意点（バックエンドの seed と同じ内容）
    {
      id: "mock-alert-6",
      severity: "YELLOW",
      level: 4,
      title: `${upcoming.nextMonth.getMonth() + 1}月の平日の予約の入りが前年より遅れています`,
      message: `${upcoming.nextMonth.getMonth() + 1}月の平日の予約室数が前年同時期の88%です。早期割引の販売期間の延長や平日プランを検討してください。`,
      linkTab: "pricing",
      targetDate: toLocalDateStr(upcoming.nextMonth),
      // 月単位のアラート（バックエンドの seed と同じ ruleKey）
      ruleKey: `DEMO_WEEKDAY_PACE:${toLocalDateStr(upcoming.nextMonth).slice(0, 7)}`,
      status: "OPEN",
      detectedAt,
    },
    {
      id: "mock-alert-7",
      severity: "YELLOW",
      level: 4,
      title: `${upcoming.aheadLabel} の予約の入りが前年同曜日より早くなっています`,
      message: "予約室数が前年同時期の1.3倍です。料金ランクの引き上げを検討してください。",
      linkTab: "pricing",
      targetDate: toLocalDateStr(upcoming.ahead),
      status: "OPEN",
      detectedAt,
    },
    {
      id: "mock-alert-3",
      severity: "YELLOW",
      level: 3,
      title: "OTA別の予約構成比に変化",
      message: "公式サイト経由の構成比が前月比 -4pt です。チャネル分析で推移を確認してください。",
      linkTab: "analysis",
      targetDate: plusDays(7),
      status: "OPEN",
      detectedAt,
    },
    {
      id: "mock-alert-4",
      severity: "YELLOW",
      level: 2,
      title: "翌月の予算未登録",
      message: "翌月の予算データが未登録です。設定画面から登録してください。",
      linkTab: "settings",
      targetDate: null,
      status: "OPEN",
      detectedAt,
    },
    {
      id: "mock-alert-5",
      severity: "YELLOW",
      level: 1,
      title: "料金ランクの見直し推奨",
      message: "直近30日で未使用の料金ランクが3件あります。マスタ整理を検討してください。",
      linkTab: "settings",
      targetDate: null,
      status: "OPEN",
      detectedAt,
    },
  ]
  all.push(...mockRoomTypes(MOCK_HOTEL_ID).filter(t => t.isActive).slice(0, 2).map((t, index): AlertItem => ({
    id: `mock-alert-type-${t.id}`, roomTypeId: t.id, roomType: {id:t.id,name:t.name},
    severity: index === 0 ? "RED" : "YELLOW", level: index === 0 ? 5 : 4,
    title: index === 0 ? "予約の積み上がりが遅れています" : "高需要日の販売状況を確認してください",
    message: index === 0 ? "この部屋タイプの予約室数が前年同時期を下回っています。料金と販売条件を確認してください。" : "この部屋タイプの予測稼働率が90%を超えています。残室と推奨ランクを確認してください。",
    linkTab: "pricing", targetDate: plusDays(4), status:"OPEN", detectedAt:detectedAt,
  })))
  // 画面で「確認済み」「解決済み」にした状態を反映する。解決済みはバックエンドと同じく一覧から外す
  const withStatus = all.map((a) => ({ ...a, status: mockAlertStatuses.get(a.id) ?? a.status }))
  const open = withStatus.filter((a) => a.status !== "RESOLVED")
  return minLevel != null ? open.filter((a) => a.level >= minLevel) : open
}

/** デモ表示中にアラートの状態を変えたもの（ページを再読み込みすると元に戻る） */
const mockAlertStatuses = new Map<string, AlertStatus>()

export function updateMockAlertStatus(id: string, status: AlertStatus): AlertItem | null {
  const target = mockAlerts().find((a) => a.id === id)
  if (!target) return null
  mockAlertStatuses.set(id, status)
  return { ...target, status }
}

export function mockAiSummary(section?: string): AiSummary {
  const upcoming = demoUpcomingDates()
  if (section === "pricing") {
    // 価格の提案は {level, text} の配列の JSON（日次バッチが Claude API で作る形と同じ — D-13）
    return {
      id: "mock-ai-pricing",
      section,
      content: JSON.stringify([
        { level: "high", text: "週末の需要が高まる見込みです。週末（既定は金・土曜日）にかけて段階的な価格引き上げを推奨します。" },
        { level: "medium", text: "平日の稼働が予算を下回っています。平日の料金ランクの引き下げか、平日限定プランを検討してください。" },
        { level: "low", text: "競合価格は直近で大きな動きがありません。今の価格の幅を維持してください。" },
      ]),
      modelVersion: "demo-v1",
      generatedAt: new Date().toISOString(),
    }
  }
  if (section === "analysis-insights") {
    // 分析タブのインサイト（当月。日次バッチが Claude API で作る形と同じ — D-13）
    const now = startOfTodayJst()
    return {
      id: "mock-ai-analysis",
      section,
      content: JSON.stringify({
        year: now.getFullYear(),
        month: now.getMonth() + 1,
        segments: [
          { segment: "部屋タイプ", text: "ツインの販売比率が高く、ADR もダブルを上回っています。週末はツインから先に埋まります。" },
          { segment: "利用人数", text: "2名利用が販売室数の過半を占め、1名利用は平日に偏っています。" },
          { segment: "チャネル", text: "公式サイトと楽天トラベルで室料売上の約半分を占めます。" },
        ],
        composition: ["上位2チャネルの前年同月比はともにプラスで、伸びの中心は公式サイトです。"],
        leadTime: ["8-14日前と15-30日前の予約で販売室数の約4割を占めます。この期間の料金ランクが月の売上に大きく効きます。"],
      }),
      modelVersion: "demo-v1",
      generatedAt: now.toISOString(),
    }
  }
  if (section === "external-outlook") {
    return {
      id: "mock-ai-outlook",
      section,
      content:
        "【総合見通し】年末年始と春節に向けて需要が強まる見込みです。直行便の増便でインバウンドも追い風です。\n" +
        "【注意事項】正月明けは1年で稼働が最も落ちる時期です。周辺で新規ホテルの開業が予定されています。\n" +
        "【推奨アクション】年末年始は価格の幅の上限を確かめ、正月明けは早めに平日プランを準備してください。",
      modelVersion: "demo-v1",
      generatedAt: new Date().toISOString(),
    }
  }
  return {
    id: "mock-ai-summary",
    section: section ?? "dashboard-summary",
    content:
      "【当月】今月の稼働率は予算比 +2.1pt と好調に推移しています。週末（金・土）のADRは前年比 +6% で、" +
      "特に土曜日は満室に近い水準です。一方、平日火曜・水曜の稼働が予算を下回っており、" +
      "平日限定プランまたは料金ランク引き下げの検討を推奨します。\n" +
      `【先々】${upcoming.nextMonth.getMonth() + 1}月は平日の予約の入りが前年同時期の88%と遅れています。` +
      "早期割引の販売期間の延長を検討してください。" +
      `${upcoming.aheadLabel}は予約の入りが前年同曜日の1.3倍と早く、料金ランクの引き上げ余地があります。`,
    modelVersion: "demo-v1",
    generatedAt: new Date().toISOString(),
  }
}

/** 料金カレンダーのデモのうち、推奨・実績・競合の部分（予算・オンハンド・日のタイプは demo-revenue.ts が足す） */
export type MockPricingCalendarBaseDay = Omit<
  PricingCalendarDay,
  | "budgetRooms" | "budgetOccupancy" | "budgetAdr" | "budgetRevenue" | "onHandRooms" | "currentOccupancy" | "onHandAdr"
  | "currentRevenue" | "expectedRevenue" | "dayType" | "dayTypeModel" | "dayTypeTypicalOccupancy" | "dayTypeHistory"
>

export function mockPricingCalendar(
  hotelId: string,
  year: number,
  month: number,
): Omit<PricingCalendar, "calendar"> & { calendar: MockPricingCalendarBaseDay[] } {
  const numDays = mockDaysInMonth(year, month)
  const today = startOfTodayJst()
  const rng = createSeededRandom(year * 100 + month + 7)
  const boost = mockSeasonBoost(month)
  const calendar: MockPricingCalendarBaseDay[] = []

  for (let d = 1; d <= numDays; d++) {
    const date = new Date(year, month - 1, d)
    const weekend = isMockWeekend(date)
    const isPast = date <= today
    const predictedOccupancy = Number(
      Math.min(1, Math.max(0.3, (weekend ? 0.9 : 0.72) * boost + (rng() - 0.5) * 0.1)).toFixed(3)
    )
    const predictedAdr = Math.round((weekend ? 24000 : 17000) * boost)
    const recommendedRank = Math.min(40, Math.max(1, Math.round(predictedOccupancy * 40)))
    const price1P = mockRankToPrice1P(recommendedRank)
    const demandLevel: PricingCalendarDay["demandLevel"] =
      predictedOccupancy > 0.9 ? "A" : predictedOccupancy > 0.8 ? "B" : predictedOccupancy > 0.65 ? "C" : predictedOccupancy > 0.5 ? "D" : "E"
    const competitorMedianPrice = Math.round((weekend ? 22000 : 15500) * boost * (0.95 + rng() * 0.15))

    calendar.push({
      date: toLocalDateStr(date),
      demandLevel,
      recommendedRank,
      recommendedPrice: price1P,
      rankLabel: `R${String(recommendedRank).padStart(2, "0")}`,
      price1P,
      price2P: Math.round(price1P * 1.4),
      price3P: Math.round(price1P * 1.8),
      predictedOccupancy,
      predictedAdr,
      actualOccupancy: isPast ? Number(Math.min(1, predictedOccupancy + (rng() - 0.5) * 0.1).toFixed(3)) : null,
      actualAdr: isPast ? Math.round(predictedAdr * (1 + (rng() - 0.5) * 0.06)) : null,
      competitorMedianPrice,
      competitorMinPrice: Math.round(competitorMedianPrice * 0.88),
      competitorMaxPrice: Math.round(competitorMedianPrice * 1.14),
      confidence: Number((0.7 + rng() * 0.25).toFixed(2)),
    })
  }

  return { hotelId, year, month, calendar }
}

/** 中央値（デモデータ生成用） */
export function mockMedian(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid]
}

// 競合ホテル（seedと同等の3社構成）
export const MOCK_COMPETITOR_DEFS = [
  { id: "mock-comp-1", name: "コンペティターホテルA", category: "アップスケール", factor: 1.08 },
  { id: "mock-comp-2", name: "コンペティターホテルB", category: "ミッドスケール", factor: 0.94 },
  { id: "mock-comp-3", name: "コンペティターホテルC", category: "アップスケール", factor: 1.02 },
]

export function eachMockDate(startDate: string, endDate: string): Date[] {
  const start = parseDateStr(startDate)
  const end = parseDateStr(endDate)
  const dates: Date[] = []
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    dates.push(new Date(d))
  }
  return dates
}

export function mockCompetitorPrices(hotelId: string, startDate: string, endDate: string): CompetitorPrices {
  const dates = eachMockDate(startDate, endDate)
  const today = startOfTodayJst()

  const basePrice = (date: Date, rng: () => number) => {
    const weekend = isMockWeekend(date)
    return Math.round((weekend ? 23000 : 16500) * mockSeasonBoost(date.getMonth() + 1) * (0.97 + rng() * 0.08))
  }

  const ownPrices = dates.map((date) => {
    const rng = createSeededRandom(date.getTime() / 86400000)
    const price1P = basePrice(date, rng)
    return {
      date: toLocalDateStr(date),
      price: price1P,
      isActual: date <= today,
      // 利用人数別の自館価格（料金ランク相当。1名を基準に2名・3名を積み上げる）
      price1P,
      price2P: Math.round(price1P * 1.4),
      price3P: Math.round(price1P * 1.8),
    }
  })

  const competitors = MOCK_COMPETITOR_DEFS.map((comp, ci) => ({
    id: comp.id,
    name: comp.name,
    category: comp.category,
    prices: dates.map((date) => {
      const rng = createSeededRandom(date.getTime() / 86400000 + ci * 977)
      const price1P = Math.round(basePrice(date, rng) * comp.factor)
      return {
        date: toLocalDateStr(date),
        price1P,
        price2P: Math.round(price1P * 1.38),
        price3P: Math.round(price1P * 1.75),
        reliability: rng() > 0.15 ? "HIGH" : "MEDIUM",
      }
    }),
  }))

  return { hotelId, startDate, endDate, ownPrices, competitors }
}

export function mockMonthlyTrend(hotelId: string, year: number): MonthlyTrend {
  const today = startOfTodayJst()
  const totalRooms = MOCK_HOTEL.totalRooms

  const months = Array.from({ length: 12 }, (_, i) => {
    const month = i + 1
    const rng = createSeededRandom(year * 100 + month)
    const boost = mockSeasonBoost(month)
    const days = mockDaysInMonth(year, month)
    const hasActuals = new Date(year, month - 1, 1) <= today

    const occupancy = Number(Math.min(0.97, 0.76 * boost + (rng() - 0.5) * 0.08).toFixed(3))
    const adr = Math.round(18000 * boost * (0.97 + rng() * 0.06))
    const soldRooms = Math.round(totalRooms * days * occupancy)
    const revenue = soldRooms * adr
    const guests = Math.round(soldRooms * 1.5)

    return {
      month,
      revenue: hasActuals ? revenue : 0,
      soldRooms: hasActuals ? soldRooms : 0,
      guests: hasActuals ? guests : 0,
      adr: hasActuals ? adr : null,
      occupancy: hasActuals ? occupancy : null,
      revPar: hasActuals ? Math.round(adr * occupancy) : null,
      budgetRevenue: Math.round(revenue * 0.97),
      lastYearRevenue: Math.round(revenue * 0.93),
      hasActuals,
    }
  })

  return { hotelId, year, months }
}

export function mockCompetitorAnalysis(
  hotelId: string,
  startDate: string,
  endDate: string
): CompetitorAnalysis {
  const prices = mockCompetitorPrices(hotelId, startDate, endDate)

  const competitors = prices.competitors.map((comp) => {
    const values = comp.prices
      .map((p) => p.price1P)
      .filter((v): v is number => v != null)
    return {
      id: comp.id,
      name: comp.name,
      category: comp.category,
      sampleSize: values.length,
      minPrice: values.length > 0 ? Math.min(...values) : null,
      maxPrice: values.length > 0 ? Math.max(...values) : null,
      medianPrice: mockMedian(values),
    }
  })

  return { hotelId, startDate, endDate, competitors }
}

// 料金ランク40段階（F-SET-02）。更新はメモリ上に保持してUI操作を確認できるようにする
export let mockPriceRanks: PriceRank[] | null = null

export function getMockPriceRanks(hotelId: string): PriceRank[] {
  if (mockPriceRanks) return mockPriceRanks
  mockPriceRanks = Array.from({ length: 40 }, (_, i) => {
    const rank = i + 1
    const price1P = mockRankToPrice1P(rank)
    return {
      id: `mock-rank-${rank}`,
      hotelId,
      rank,
      label: `R${String(rank).padStart(2, "0")}`,
      price1P,
      price2P: Math.round(price1P * 1.4),
      price3P: Math.round(price1P * 1.8),
      price4P: Math.round(price1P * 2.1),
      isActive: true,
    } as PriceRank
  })
  return mockPriceRanks
}

export let mockStrategy: PricingStrategy = {
  id: "mock-strategy",
  hotelId: MOCK_HOTEL_ID,
  weightOccupancy: 40,
  weightAdr: 40,
  weightCompetitor: 20,
  competitorOccupancy: null,
  competitorOffsetPct: 0,
  minRank: null,
  maxRank: null,
  maxDailyRankChange: 3,
  hysteresisRanks: 1,
  dayModelAdjust: true,
  priceElasticity: 1,
}

export let mockEvents: HotelEvent[] | null = null

export function getMockEvents(hotelId: string): HotelEvent[] {
  if (mockEvents) return mockEvents
  // API と同じく日付は UTC の 0時で持つ（画面は ISO 文字列の先頭10文字を日付として読む）
  const today = startOfTodayJst()
  mockEvents = [
    {
      id: "mock-event-1",
      hotelId,
      name: "地域花火大会",
      type: "festival",
      startDate: new Date(Date.UTC(today.getFullYear(), today.getMonth(), 15)),
      endDate: new Date(Date.UTC(today.getFullYear(), today.getMonth(), 15)),
      location: "近隣河川敷",
      expectedImpact: "high",
      description: "周辺ホテルの需要増加が見込まれます。",
    },
    // 今日から数えた先のイベント（外部需要動向の「今後のイベント」に出す — 2026-10）
    ...([
      { name: "国際医学会", type: "conference", start: 16, end: 18, location: "国際会議場", expectedImpact: "high" },
      { name: "アリーナ公演（2日間）", type: "concert", start: 23, end: 24, location: "市営アリーナ", expectedImpact: "medium" },
      { name: "プロ野球 公式戦", type: "sports", start: 30, end: 31, location: "ドーム球場", expectedImpact: "medium" },
      { name: "秋祭り", type: "festival", start: 44, end: 45, location: "中心市街地", expectedImpact: "low" },
    ] as const).map((e, i): HotelEvent => ({
      id: `mock-event-${i + 2}`,
      hotelId,
      name: e.name,
      type: e.type,
      startDate: new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + e.start)),
      endDate: new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + e.end)),
      location: e.location,
      expectedImpact: e.expectedImpact,
    })),
  ]
  return mockEvents
}

/** デモモードで保存した価格戦略を差し替える（ES モジュールの import は再代入できないため関数で行う） */
export function setMockStrategy(next: PricingStrategy): PricingStrategy {
  mockStrategy = next
  return mockStrategy
}

// ---- 価格の幅・販売開始チェック（D-11） ----

let mockPriceBounds: PriceBoundPeriod[] = []

export function getMockPriceBounds(): PriceBoundPeriod[] {
  return mockPriceBounds
}

export function addMockPriceBound(input: CreatePriceBoundInput): PriceBoundPeriod {
  const bound: PriceBoundPeriod = {
    id: `mock-bound-${Date.now()}`,
    hotelId: input.hotelId,
    startDate: input.startDate,
    endDate: input.endDate,
    weekdays: [...input.weekdays].sort((a, b) => a - b),
    minRank: input.minRank ?? null,
    maxRank: input.maxRank ?? null,
    reason: input.reason ?? null,
    createdAt: new Date().toISOString(),
  }
  mockPriceBounds = [...mockPriceBounds, bound]
  return bound
}

export function removeMockPriceBound(id: string): void {
  mockPriceBounds = mockPriceBounds.filter((b) => b.id !== id)
}

/** デモモードで編集したイベント一覧を差し替える */
export function setMockEvents(next: HotelEvent[]): HotelEvent[] {
  mockEvents = next
  return mockEvents
}

// ---- KPI比較・着地予測・分析の内訳・設定タブ ----
// 構成は seed（backend/prisma/seed.ts）と揃えている（部屋タイプ5種・販売チャネル6種・口コミ5サイト）。
// 値はダッシュボードのモック（mockDashboardKpi）から導き、画面間で数字が大きく食い違わないようにする。

/** KPIスナップショット。対象月の実績がある日だけ1日1件。未来月の実績を生成しない */
export function mockKpiSnapshots(hotelId: string, year: number, month: number, baseDate?: string): KpiSnapshot[] {
  const { summary, dailyTrend } = mockDashboardKpi(hotelId, year, month)
  const actual = dailyTrend.filter(day => day.isActual)
  const snapshots: KpiSnapshot[] = actual.map((day, index) => {
    const recorded = actual.slice(0, index + 1)
    const capacity = MOCK_HOTEL.totalRooms * recorded.length
    const soldRooms = recorded.reduce((sum, d) => sum + Math.round((d.occupancy ?? 0) * MOCK_HOTEL.totalRooms), 0)
    const revenue = recorded.reduce((sum, d) => sum + Math.round((d.occupancy ?? 0) * MOCK_HOTEL.totalRooms) * (d.adr ?? 0), 0)
    // 実APIは当日時点の実績を保存する。月末予測を実績と比較しない。
    // 最新記録は表示中の実績と厳密に一致させる（グラフの丸め誤差を持ち込まない）。
    const latest = index === actual.length - 1
    return {
      id: `mock-snapshot-${day.date}`, hotelId, snapshotDate: day.date,
      targetYear: year, targetMonth: month,
      revenue: latest ? summary.roomRevenue : revenue,
      soldRooms: latest ? summary.soldRooms : soldRooms,
      adr: latest ? summary.adr : soldRooms > 0 ? Math.round(revenue / soldRooms) : 0,
      occupancy: latest ? summary.occupancyRate : soldRooms / capacity,
      revPar: latest ? summary.revPar : revenue / capacity,
      guests: latest ? summary.guests : null,
    }
  })
  return baseDate ? snapshots.filter(s => s.snapshotDate === baseDate) : snapshots
}

/** 月次予算（季節変動つき）と前年実績 */
export function mockBudgetValues(year: number, month: number): Omit<MonthlyBudgetRow, "id" | "hotelId" | "year" | "month"> {
  const capacity = MOCK_HOTEL.totalRooms * mockDaysInMonth(year, month)
  const boost = mockSeasonBoost(month)
  const budgetOccupancy = Number(Math.min(0.95, 0.78 * boost).toFixed(3))
  const budgetAdr = Math.round((18500 * boost) / 100) * 100
  const budgetRooms = Math.round(capacity * budgetOccupancy)
  const lastYearOccupancy = Number((budgetOccupancy * 0.95).toFixed(3))
  const lastYearAdr = Math.round((budgetAdr * 0.93) / 100) * 100
  const lastYearRooms = Math.round(capacity * lastYearOccupancy)
  return {
    budgetRevenue: budgetRooms * budgetAdr,
    budgetRooms,
    budgetAdr,
    budgetOccupancy,
    budgetGuests: Math.round(budgetRooms * 1.45),
    lastYearRevenue: lastYearRooms * lastYearAdr,
    lastYearRooms,
    lastYearAdr,
    lastYearOccupancy,
    lastYearGuests: Math.round(lastYearRooms * 1.42),
  }
}

export function mockBudgetYear(hotelId: string, year: number): BudgetYear {
  const now = new Date()
  return {
    hotelId,
    year,
    months: Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      budget: {
        id: `mock-budget-${year}-${i + 1}`,
        tenantId: MOCK_TENANT_ID,
        hotelId,
        year,
        month: i + 1,
        ...mockBudgetValues(year, i + 1),
        createdAt: now,
        updatedAt: now,
      },
    })),
  }
}

/** 月次着地シミュレーション（予測値はダッシュボードのモックと同じ） */
export function mockPricingSimulation(hotelId: string, year: number, month: number): PricingSimulation {
  const { simulation } = mockDashboardKpi(hotelId, year, month)
  const capacity = MOCK_HOTEL.totalRooms * mockDaysInMonth(year, month)
  return {
    simulation: simulation && {
      id: `mock-simulation-${year}-${month}`,
      hotelId,
      year,
      month,
      projectedRevenue: simulation.projectedRevenue,
      projectedAdr: simulation.projectedAdr,
      projectedOccupancy: simulation.projectedOccupancy,
      projectedRevPar: simulation.projectedRevPar,
      projectedRooms: simulation.projectedOccupancy == null ? null : Math.round(simulation.projectedOccupancy * capacity),
      computedAt: new Date().toISOString(),
    },
    budget: { id: `mock-budget-${year}-${month}`, hotelId, year, month, ...mockBudgetValues(year, month) },
  }
}

// チャネル数が多い施設もあるため（100を超えることもある）、上位10社＋その他の表示が確かめられる数にしている
const MOCK_CHANNELS = [
  { channel: "公式サイト", share: 0.26, adrFactor: 1.05 },
  { channel: "楽天トラベル", share: 0.21, adrFactor: 0.98 },
  { channel: "じゃらん", share: 0.17, adrFactor: 0.97 },
  { channel: "一休", share: 0.08, adrFactor: 1.15 },
  { channel: "Booking.com", share: 0.06, adrFactor: 0.96 },
  { channel: "Expedia", share: 0.05, adrFactor: 0.95 },
  { channel: "Agoda", share: 0.04, adrFactor: 0.92 },
  { channel: "るるぶトラベル", share: 0.03, adrFactor: 0.99 },
  { channel: "JTB", share: 0.03, adrFactor: 1.02 },
  { channel: "近畿日本ツーリスト", share: 0.02, adrFactor: 1.0 },
  { channel: "Trip.com", share: 0.02, adrFactor: 0.9 },
  { channel: "Yahoo!トラベル", share: 0.015, adrFactor: 0.97 },
  { channel: "日本旅行", share: 0.01, adrFactor: 1.01 },
  { channel: "電話・直接", share: 0.005, adrFactor: 1.08 },
]

/** 内訳を分ける元の実績。実績の無い月は 0 として扱う（内訳の行を作らない） */
function actualTotals(hotelId: string, year: number, month: number) {
  const { summary } = mockDashboardKpi(hotelId, year, month)
  return { ...summary, soldRooms: summary.soldRooms ?? 0, roomRevenue: summary.roomRevenue ?? 0 }
}

/** チャネル別の実績（対象月の実績を seed と同じ比率で分ける。前年同月は 5〜10% 低い水準） */
export function mockChannelBreakdown(hotelId: string, year: number, month: number): ChannelBreakdown {
  const summary = actualTotals(hotelId, year, month)
  const totalRooms = MOCK_HOTEL.totalRooms
  const rng = createSeededRandom(year * 100 + month + 11)
  const weightSum = MOCK_CHANNELS.reduce((sum, c) => sum + c.share * c.adrFactor, 0)
  const rows = summary.soldRooms === 0 ? [] : MOCK_CHANNELS.map((c) => {
    const roomsSold = Math.round(summary.soldRooms * c.share)
    const revenue = Math.round((summary.roomRevenue * c.share * c.adrFactor) / weightSum)
    const lastYearRevenue = Math.round(revenue * (0.82 + rng() * 0.26))
    return {
      channel: c.channel,
      roomsSold,
      revenue,
      revenueRoomsSold: roomsSold,
      adr: roomsSold > 0 ? Math.round(revenue / roomsSold) : null,
      occupancy: summary.actualDays > 0 ? Number((roomsSold / (totalRooms * summary.actualDays)).toFixed(3)) : null,
      revenueShare: Number(((revenue / summary.roomRevenue) * 100).toFixed(1)),
      roomsShare: Number(((roomsSold / summary.soldRooms) * 100).toFixed(1)),
      lastYearRoomsSold: Math.round(roomsSold * (lastYearRevenue / revenue) * 1.02),
      lastYearRevenue,
      revenueYoy: Number((((revenue - lastYearRevenue) / lastYearRevenue) * 100).toFixed(1)),
    }
  })
  return { hotelId, year, month, totalRooms, days: summary.actualDays, channels: rows.sort((a, b) => b.revenue - a.revenue) }
}

const MOCK_ROOM_TYPE_DEFS = [
  { code: "STD_SINGLE", name: "スタンダードシングル", capacity: 1, count: 80 },
  { code: "STD_DOUBLE", name: "スタンダードダブル", capacity: 2, count: 40 },
  { code: "MOD_TWIN", name: "モデレートツイン", capacity: 2, count: 50 },
  { code: "DLX_TWIN", name: "デラックスツイン", capacity: 2, count: 20 },
  { code: "TRIPLE", name: "トリプル", capacity: 3, count: 10 },
]

export function mockRoomTypes(hotelId: string): RoomType[] {
  return MOCK_ROOM_TYPE_DEFS.map((t, i) => ({
    id: `mock-room-type-${i + 1}`,
    hotelId,
    name: t.name,
    code: t.code,
    capacity: t.capacity,
    count: t.count,
    isActive: true,
    sortOrder: i + 1,
  }))
}

/** 部屋タイプ別の実績（上位の部屋ほど単価が高い） */
export function mockRoomTypeBreakdown(hotelId: string, year: number, month: number): RoomTypeBreakdown {
  const summary = actualTotals(hotelId, year, month)
  const types = mockRoomTypes(hotelId)
  const totalCount = types.reduce((sum, t) => sum + t.count, 0)
  const weightSum = types.reduce((sum, t) => sum + t.count * (1 + t.sortOrder * 0.12), 0)
  return {
    hotelId,
    year,
    month,
    actualDays: summary.actualDays,
    roomTypes: types.map((t) => {
      const soldRooms = Math.round((summary.soldRooms * t.count) / totalCount)
      const revenue = Math.round((summary.roomRevenue * t.count * (1 + t.sortOrder * 0.12)) / weightSum)
      return {
        roomTypeId: t.id,
        name: t.name,
        code: t.code,
        count: t.count,
        soldRooms,
        revenue,
        revenueRoomsSold: soldRooms,
        adr: soldRooms > 0 ? Math.round(revenue / soldRooms) : null,
        occupancy: summary.actualDays > 0 ? Number((soldRooms / (t.count * summary.actualDays)).toFixed(3)) : null,
        revenueShare: summary.roomRevenue > 0 ? Number(((revenue / summary.roomRevenue) * 100).toFixed(1)) : 0,
        roomsShare: summary.soldRooms > 0 ? Number(((soldRooms / summary.soldRooms) * 100).toFixed(1)) : 0,
        lastYearSoldRooms: Math.round(soldRooms * 0.94),
        lastYearRevenue: Math.round(revenue * (0.88 + t.sortOrder * 0.015)),
        revenueYoy: revenue > 0 ? Number(((1 / (0.88 + t.sortOrder * 0.015) - 1) * 100).toFixed(1)) : null,
      }
    }),
  }
}

export function mockCompetitorSettings(hotelId: string): CompetitorSetting[] {
  const now = new Date()
  return MOCK_COMPETITOR_DEFS.map((c) => ({
    id: c.id,
    tenantId: MOCK_TENANT_ID,
    hotelId,
    name: c.name,
    address: null,
    category: c.category,
    otaUrls: null,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  }))
}

export function mockUsers(hotelId: string): User[] {
  const now = new Date()
  return Object.entries(MOCK_ACCOUNTS).map(([email, account]) => ({
    id: `mock-${account.role.toLowerCase()}`,
    tenantId: MOCK_TENANT_ID,
    email,
    name: account.name,
    role: account.role,
    hotelId,
    isActive: true,
    lastLoginAt: now,
    createdAt: now,
    updatedAt: now,
  }))
}

/** 口コミ評価点（seed と同じ5サイト × 直近6か月の月初時点。新しい順） */
export function mockReviewScores(hotelId: string): ReviewScore[] {
  const sources = [
    { source: "rakuten", base: 4.32, reviewCount: 1840 },
    { source: "jalan", base: 4.18, reviewCount: 1260 },
    { source: "ikkyu", base: 4.45, reviewCount: 430 },
    { source: "google", base: 4.05, reviewCount: 2210 },
    { source: "tripadvisor", base: 4.21, reviewCount: 760 },
  ]
  const rng = createSeededRandom(4242)
  const today = startOfTodayJst()
  const rows: ReviewScore[] = []
  for (let monthsAgo = 0; monthsAgo <= 5; monthsAgo++) {
    const capturedAt = new Date(Date.UTC(today.getFullYear(), today.getMonth() - monthsAgo, 1)).toISOString()
    for (const src of sources) {
      const drift = (5 - monthsAgo) * 0.02 + (rng() - 0.5) * 0.06
      rows.push({
        id: `mock-review-${src.source}-${monthsAgo}`,
        tenantId: MOCK_TENANT_ID,
        hotelId,
        source: src.source,
        score: Math.round(Math.min(5, Math.max(1, src.base + drift)) * 100) / 100,
        reviewCount: src.reviewCount - monthsAgo * 25,
        capturedAt,
      })
    }
  }
  return rows
}

export function mockAuditLogs(action?: string): { items: AuditLogItem[]; nextCursor: string | null } {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000).toISOString()
  const admin = { name: MOCK_ACCOUNTS["admin@demo-hotel.example.com"].name, email: "admin@demo-hotel.example.com" }
  const manager = { name: MOCK_ACCOUNTS["manager@demo-hotel.example.com"].name, email: "manager@demo-hotel.example.com" }
  const items: AuditLogItem[] = [
    { id: "mock-audit-1", action: "LOGIN", entity: "User", entityId: "mock-admin", oldValue: null, newValue: null, ipAddress: "203.0.113.10", createdAt: at(0.1), user: admin },
    { id: "mock-audit-2", action: "UPDATE", entity: "PricingStrategy", entityId: "mock-strategy", oldValue: { weightOccupancy: 50 }, newValue: { weightOccupancy: 40 }, ipAddress: "203.0.113.24", createdAt: at(5), user: manager },
    { id: "mock-audit-3", action: "UPDATE", entity: "PriceRank", entityId: "mock-rank-12", oldValue: { price1p: 14200 }, newValue: { price1p: 14800 }, ipAddress: "203.0.113.24", createdAt: at(26), user: manager },
    { id: "mock-audit-4", action: "CREATE", entity: "Event", entityId: "mock-event-1", oldValue: null, newValue: { name: "東京国際展示会" }, ipAddress: "203.0.113.10", createdAt: at(50), user: admin },
    { id: "mock-audit-5", action: "LOGIN_FAILED", entity: "User", entityId: null, oldValue: null, newValue: null, ipAddress: "198.51.100.7", createdAt: at(73), user: null },
  ]
  return { items: action ? items.filter((i) => i.action === action) : items, nextCursor: null }
}

/** ダッシュボードの表示設定（デモ表示中に保存したもの。ページを再読み込みすると既定に戻る） */
let mockDashboardPreference: DashboardPreference = {
  showTopSitesSection: false,
  // バックエンドの既定（services/preferencesService.ts の DASHBOARD_KPI_KEYS）と同じ
  kpiItems: ["roomRevenue", "soldRooms", "adr", "occupancyRate", "revPar", "guests", "dor", "guestUnitPrice"],
}

export function getMockDashboardPreference(): DashboardPreference {
  return mockDashboardPreference
}

export function setMockDashboardPreference(next: DashboardPreference): DashboardPreference {
  mockDashboardPreference = next
  return next
}
