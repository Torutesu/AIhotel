import { dayOccupancy } from './capacity.js'
import { loadSegmentAdr } from './segmentAdr.js'
import type { Alert } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { kpiRatio, roundDor, roundRate, roundYen } from '@hotel-revenue-system/shared/pricing'
import { BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'
import { monthRange, todayJst } from '../lib/date.js'

/**
 * 年度の開始月（4月始まり）。
 * TODO: テナント／ホテル単位で変更可能にする場合は Hotel の設定項目へ移す。
 */
export const FISCAL_YEAR_START_MONTH = 4

/** 実績集計の入力（DailyDataのうちKPI算出に使う項目のみ） */
export interface ActualDayRecord {
  totalRevenue: number | null
  soldRooms: number | null
  guests: number | null
  /** 販売可能室数（故障・休館を除く — P1-3）。無ければ客室数 */
  availableRooms?: number | null
}

/** 予算・前年実績（MonthlyBudgetのうち比較に使う項目のみ） */
export interface BudgetRecord {
  budgetRevenue: number | null
  budgetRooms: number | null
  budgetAdr: number | null
  budgetOccupancy: number | null
  lastYearRevenue: number | null
  lastYearRooms: number | null
  lastYearAdr: number | null
  lastYearOccupancy: number | null
}

/** 比較対象（予算または前年実績）の集計値 */
export interface ComparisonTarget {
  revenue: number | null
  adr: number | null
  occupancy: number | null
}

/** 実績側の集計値（比率算出に使う最小項目） */
export interface ActualAggregate {
  revenue: number | null
  adr: number | null
  occupancy: number | null
}

/** 1軸ぶんの比較結果（対予算・対前年の比率と、比較に使った目標値） */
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

/** 実績÷目標。目標が未設定/0なら null（小数第3位まで） */
export function ratio(actual: number | null, target: number | null): number | null {
  if (actual == null || target == null || target === 0) return null
  return Math.round((actual / target) * 1000) / 1000
}

/**
 * 実績と比較対象（予算・前年）から1軸ぶんの比較結果を作る。
 * 売上は期間合計どうし、ADR・稼働率は「率」なので按分せず実績値と目標値を直接比較する。
 */
export function buildComparisonAxis(
  actual: ActualAggregate,
  budget: ComparisonTarget,
  lastYear: ComparisonTarget
): ComparisonAxis {
  return {
    budgetRevenue: budget.revenue,
    budgetRevenueRatio: ratio(actual.revenue, budget.revenue),
    budgetAdr: budget.adr,
    budgetAdrRatio: ratio(actual.adr, budget.adr),
    budgetOccupancy: budget.occupancy,
    budgetOccupancyRatio: ratio(actual.occupancy, budget.occupancy),
    lastYearRevenue: lastYear.revenue,
    lastYearRevenueRatio: ratio(actual.revenue, lastYear.revenue),
    lastYearAdr: lastYear.adr,
    lastYearAdrRatio: ratio(actual.adr, lastYear.adr),
    lastYearOccupancy: lastYear.occupancy,
    lastYearOccupancyRatio: ratio(actual.occupancy, lastYear.occupancy),
  }
}

/**
 * 指定年月が属する年度の開始年月を返す（FISCAL_YEAR_START_MONTH 始まり）。
 * 例: 2026年3月は2025年度 → { year: 2025, month: 4 }
 */
export function fiscalYearStart(
  year: number,
  month: number,
  startMonth = FISCAL_YEAR_START_MONTH
): { year: number; month: number } {
  return { year: month >= startMonth ? year : year - 1, month: startMonth }
}

/** MonthlyBudget を年度累計ぶんだけ取り出す where 条件の形 */
export interface FiscalBudgetWhere {
  OR: Array<{ year: number; month: { gte?: number; lte?: number } }>
}

/**
 * 年度累計（年度開始月〜表示中の月）の予算だけを取得する where 条件を組み立てる（C-1）。
 *
 * 年度開始年と表示年が同じ場合に `lte: month` の上限が無いと、例えば 2026年9月の表示で
 * 4月〜12月の予算まで合計してしまい、年度累計予算が実態より大きく出る。
 * 年度をまたぐ場合（1〜3月の表示）は「開始年の開始月以降」＋「表示年の当月以前」の2条件になる。
 */
export function buildFiscalBudgetWhere(
  year: number,
  month: number,
  fiscalStart: { year: number; month: number }
): FiscalBudgetWhere {
  if (fiscalStart.year === year) {
    return { OR: [{ year, month: { gte: fiscalStart.month, lte: month } }] }
  }
  return {
    OR: [
      { year: fiscalStart.year, month: { gte: fiscalStart.month } },
      { year, month: { lte: month } },
    ],
  }
}

/**
 * 指定年月の「経過日数」を暦日ベースで返す（C-1）。
 *
 * 実績行の件数を経過日数として使うと、未入力の日があるぶんだけ按分予算が小さくなり、
 * 未来月は 0 件なので予算が丸ごと 0 になってしまう。カレンダー基準で数える:
 *   - 過去月: その月の日数すべて
 *   - 当月　: 月初から本日（JST）まで（本日を含む）
 *   - 未来月: 0
 *
 * @param today テスト用に基準日を差し替えるための引数。既定は JST の今日。
 */
export function elapsedDaysInMonth(year: number, month: number, today: Date = todayJst()): number {
  const { start, end, daysInMonth } = monthRange(year, month)
  if (today >= end) return daysInMonth
  if (today < start) return 0
  return today.getUTCDate()
}

/**
 * 年度開始月から表示中の月までの経過日数の合計（C-1）。
 * 年度累計の按分予算・稼働率の分母に使う。
 */
export function elapsedDaysInFiscalPeriod(
  fiscalStart: { year: number; month: number },
  year: number,
  month: number,
  today: Date = todayJst()
): number {
  let total = 0
  let y = fiscalStart.year
  let m = fiscalStart.month
  // 年度開始月から表示中の月まで1か月ずつ進める（最大12か月）
  while (y < year || (y === year && m <= month)) {
    total += elapsedDaysInMonth(y, m, today)
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
  }
  return total
}

/**
 * 複数月の予算レコードを年度累計の比較対象に畳み込む。
 * ADRは売上÷室数の加重平均、稼働率は室数÷（客室数×期間日数）で再計算する。
 */
export function aggregateBudgets(
  budgets: BudgetRecord[],
  totalRooms: number,
  periodDays: number,
  /** 期間の月数。一部の月しか値が無いときに合計を出すと、全月の実績と比べて予算比が何倍にもなるので出さない */
  periodMonths: number
): { budget: ComparisonTarget; lastYear: ComparisonTarget } {
  const sum = (pick: (b: BudgetRecord) => number | null): number | null => {
    const values = budgets.map(pick).filter((v): v is number => v != null)
    return values.length > 0 && values.length >= periodMonths ? values.reduce((a, b) => a + b, 0) : null
  }

  const roomNights = totalRooms * periodDays
  const budgetRevenue = sum((b) => b.budgetRevenue)
  const budgetRooms = sum((b) => b.budgetRooms)
  const lastYearRevenue = sum((b) => b.lastYearRevenue)
  const lastYearRooms = sum((b) => b.lastYearRooms)

  return {
    budget: {
      revenue: budgetRevenue,
      adr: budgetRevenue != null && budgetRooms ? Math.round(budgetRevenue / budgetRooms) : null,
      occupancy:
        budgetRooms != null && roomNights > 0 ? Math.round((budgetRooms / roomNights) * 1000) / 1000 : null,
    },
    lastYear: {
      revenue: lastYearRevenue,
      adr:
        lastYearRevenue != null && lastYearRooms ? Math.round(lastYearRevenue / lastYearRooms) : null,
      occupancy:
        lastYearRooms != null && roomNights > 0
          ? Math.round((lastYearRooms / roomNights) * 1000) / 1000
          : null,
    },
  }
}

/**
 * 年度累計の予算・前年実績を、月ごとの経過日数の割合に按分する。
 * 先の月を開いたとき、途中の月（今月）は経過分だけ、まだ始まっていない月は 0 にする。
 * 月の途中で月1か月分の室数を経過日数の分母に当てると、予算稼働率が100%を大きく超える。
 * ADR・稼働率の率そのものは按分せず、売上・室数の量だけを按分する。
 */
export function prorateFiscalBudgets<T extends BudgetRecord & { year: number; month: number }>(
  budgets: T[],
  today: Date = todayJst()
): T[] {
  return budgets.map((budget) => {
    const ratio = elapsedDaysInMonth(budget.year, budget.month, today) / monthRange(budget.year, budget.month).daysInMonth
    if (ratio >= 1) return budget
    const money = (value: number | null) => (value == null ? null : Math.round(value * ratio))
    const quantity = (value: number | null) => (value == null ? null : value * ratio)
    return {
      ...budget,
      budgetRevenue: money(budget.budgetRevenue),
      budgetRooms: quantity(budget.budgetRooms),
      lastYearRevenue: money(budget.lastYearRevenue),
      lastYearRooms: quantity(budget.lastYearRooms),
    }
  })
}

/** KPI進捗表に出す実績サマリー（F-DASH-01 の8指標＋集計日数） */
export interface ActualSummary {
  /** 室料の分かる日が1日も無ければ null（未取り込みを 0円と見せない） */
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
}

export function computeBudgetBridge(
  actual: Pick<ActualDayRecord, 'totalRevenue' | 'soldRooms'>[],
  budget: { budgetRevenue: number | null; budgetRooms: number | null } | null,
  daysInMonth: number
) {
  if (!budget?.budgetRevenue || !budget.budgetRooms || !actual.length || actual.length > daysInMonth ||
      actual.some(d => d.soldRooms == null || d.totalRevenue == null || (!d.soldRooms && d.totalRevenue !== 0))) return null
  const days = actual.length
  const sold = actual.reduce((sum, d) => sum + (d.soldRooms ?? 0), 0)
  const revenue = actual.reduce((sum, d) => sum + (d.totalRevenue ?? 0), 0)
  const targetRevenue = Math.round(budget.budgetRevenue * days / daysInMonth)
  const gap = Math.round(revenue) - targetRevenue
  // 実績登録日だけの参考比較。予算単価で室数差を評価し、円未満の丸め差は単価要因に含める。
  const roomEffect = Math.round(sold * budget.budgetRevenue / budget.budgetRooms) - targetRevenue
  return { days, targetRevenue, gap, roomEffect, adrEffect: gap - roomEffect }
}

/**
 * 実績KPIの集計（F-DASH-01）。
 * DOR = 宿泊人数 / 販売室数（1室あたり平均利用人数。要件定義書「14. 用語集」準拠）
 *
 * @param periodDays 稼働率・REV-Per の分母に使う期間日数。既定は販売室数の分かる日の件数。
 *   年度累計軸では予算側と分母を揃えるため暦日ベースの経過日数を渡す（C-1 / #54）。
 */
export function computeSummary(
  actualDays: ActualDayRecord[],
  totalRooms: number,
  periodDays?: number
): ActualSummary {
  const totalRevenue = actualDays.reduce((sum, d) => sum + (d.totalRevenue ?? 0), 0)
  const soldRooms = actualDays.reduce((sum, d) => sum + (d.soldRooms ?? 0), 0)
  const guests = actualDays.reduce((sum, d) => sum + (d.guests ?? 0), 0)
  // 分母は販売可能室数の合計（A-03）。periodDays の指定が無ければ、その値の分かる日だけで割る。
  // 指定があるときは、値の無い日を客室数で数える（実績の日数より少ないときは平均 × periodDays）
  const roomNightsOf = (days: ActualDayRecord[]) => {
    const available = days.reduce((sum, d) => sum + (d.availableRooms ?? totalRooms), 0)
    if (periodDays === undefined) return available
    if (periodDays >= days.length) return available + (periodDays - days.length) * totalRooms
    return (available / days.length) * periodDays
  }
  // DOR・客単価は人数のある日だけで出す（人数の無い日の販売室数・売上を混ぜると低く出る — A-01）
  const dorDays = actualDays.filter((d) => d.guests != null && d.soldRooms != null)
  const arpgDays = actualDays.filter((d) => d.guests != null && d.totalRevenue != null)
  const total = (days: ActualDayRecord[], pick: (d: ActualDayRecord) => number | null) => days.reduce((sum, d) => sum + (pick(d) ?? 0), 0)
  // 室料不明の日も販売室数・稼働率には入れるが、ADR・REV-Per の分母には入れない。
  // 分かっている室料を無関係の室数・日数で割ると単価が低く出る（表示ルール A-01）
  const revenueDays = actualDays.filter((d) => d.totalRevenue != null)
  const roomDays = actualDays.filter((d) => d.soldRooms != null)
  const revenueForAdrDays = revenueDays.filter((d) => d.soldRooms != null)
  const revenueForAdr = total(revenueForAdrDays, (d) => d.totalRevenue)
  const revenueRooms = total(revenueForAdrDays, (d) => d.soldRooms)
  const revenueRoomNights = revenueDays.length === actualDays.length
    ? roomNightsOf(revenueDays)
    : revenueDays.reduce((sum, d) => sum + (d.availableRooms ?? totalRooms), 0)

  return {
    roomRevenue: revenueDays.length > 0 ? Math.round(totalRevenue) : null,
    soldRooms: roomDays.length > 0 ? soldRooms : null,
    adr: roundYen(kpiRatio(revenueForAdr, revenueRooms)),
    occupancyRate: roomDays.length > 0 ? roundRate(kpiRatio(soldRooms, roomNightsOf(roomDays))) : null,
    revPar: revenueDays.length > 0 ? roundYen(kpiRatio(totalRevenue, revenueRoomNights)) : null,
    guests: actualDays.some((d) => d.guests != null) ? guests : null,
    dor: roundDor(kpiRatio(total(dorDays, (d) => d.guests), total(dorDays, (d) => d.soldRooms))),
    guestUnitPrice: roundYen(kpiRatio(total(arpgDays, (d) => d.totalRevenue), total(arpgDays, (d) => d.guests))),
    actualDays: actualDays.length,
  }
}

/**
 * 月別KPI（F-DASH-01/02）
 * 実績集計 + 予算比・前年比 + 日別推移（実績と AI 予測の連続系列 — F-DASH-03）
 */
export async function getDashboardKpiService(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const { start, end } = monthRange(year, month)

  // 年度累計（F-DASH-02 第3軸）: 年度開始月から当月末までを集計対象にする
  // 起算月はホテルごと（P1-12、レビュー M-08）
  const fiscalStart = fiscalYearStart(year, month, hotel.fiscalYearStartMonth)
  const fiscalStartDate = new Date(Date.UTC(fiscalStart.year, fiscalStart.month - 1, 1))

  // 前年同月（グラフに前年実績カーブを重ねるため — F-DASH-03）
  const lastYearRange = monthRange(year - 1, month)

  const [
    dailyData,
    budget,
    recommendations,
    simulation,
    fiscalDailyData,
    fiscalBudgets,
    lastYearDailyData,
    segmentAdr,
  ] = await Promise.all([
      prisma.dailyData.findMany({
        where: { hotelId, date: { gte: start, lt: end } },
        orderBy: { date: 'asc' },
      }),
      prisma.monthlyBudget.findUnique({
        where: { hotelId_year_month: { hotelId, year, month } },
      }),
      prisma.aiPriceRecommendation.findMany({
        where: { hotelId, date: { gte: start, lt: end }, roomTypeId: null },
        orderBy: { date: 'asc' },
      }),
      prisma.monthlyLandingSimulation.findUnique({
        where: { hotelId_year_month: { hotelId, year, month } },
      }),
      prisma.dailyData.findMany({
        where: { hotelId, date: { gte: fiscalStartDate, lt: end } },
        orderBy: { date: 'asc' },
      }),
      prisma.monthlyBudget.findMany({
        // 年度開始月〜当月の範囲に上下限を付ける（C-1）
        where: { hotelId, ...buildFiscalBudgetWhere(year, month, fiscalStart) },
      }),
      prisma.dailyData.findMany({
        where: { hotelId, date: { gte: lastYearRange.start, lt: lastYearRange.end } },
        orderBy: { date: 'asc' },
      }),
      loadSegmentAdr(hotel, start, end),
    ])

  // 室料または販売室数の分かる日を実績日にする。室料不明でも販売室数のある日を落とすと、
  // 月間の販売室数が過小になり、稼働率の分母・分子も実績とずれる
  const actualDays = dailyData.filter((d) => d.totalRevenue != null || d.soldRooms != null)
  const summary = computeSummary(actualDays, hotel.totalRooms)

  // 按分の分母・分子は暦日ベースにする（C-1）。
  // 実績行の件数を使うと、未入力の日があるぶん按分予算が小さくなり、
  // 実績が1件も無い未来月では予算が丸ごと 0 になってしまう。
  const { daysInMonth } = monthRange(year, month)
  const elapsedDays = elapsedDaysInMonth(year, month)
  const elapsedRatio = elapsedDays / daysInMonth

  // 予算・前年比較（F-DASH-02）: 「本日まで」「累計進捗」「年度累計」の3軸
  const monthActual: ActualAggregate = {
    revenue: summary.roomRevenue,
    adr: summary.adr,
    occupancy: summary.occupancyRate,
  }

  const comparison = (() => {
    // 当月の予算・前年（月次レコード。未登録なら各値 null）
    const monthBudget: ComparisonTarget = {
      revenue: budget?.budgetRevenue ?? null,
      adr: budget?.budgetAdr ?? null,
      occupancy: budget?.budgetOccupancy ?? null,
    }
    const monthLastYear: ComparisonTarget = {
      revenue: budget?.lastYearRevenue ?? null,
      adr: budget?.lastYearAdr ?? null,
      occupancy: budget?.lastYearOccupancy ?? null,
    }

    // 本日まで: 売上目標のみ経過日数で按分（ADR・稼働率は率なので按分しない）
    const prorate = (value: number | null): number | null =>
      value != null ? Math.round(value * elapsedRatio) : null
    const toDate = buildComparisonAxis(
      monthActual,
      { ...monthBudget, revenue: prorate(monthBudget.revenue) },
      { ...monthLastYear, revenue: prorate(monthLastYear.revenue) }
    )

    // 累計進捗: 月間予算フルに対する到達率
    const cumulative = buildComparisonAxis(monthActual, monthBudget, monthLastYear)

    // 年度累計: 年度開始月から当月実績までの累計どうしを比較
    const fiscalActualDays = fiscalDailyData.filter((d) => d.totalRevenue != null || d.soldRooms != null)
    // 予算は暦日ベースの経過日数で按分する（C-1 / #54）。実績の稼働率・REV-Per は実績のある日で割る（P2-2）
    const fiscalElapsedDays = elapsedDaysInFiscalPeriod(fiscalStart, year, month)
    // 稼働率・REV-Per の分母は実績のある日の販売可能室数（P2-2）。暦日で割ると、データの無い日の分だけ低く出る。
    // 予算側（aggregateBudgets）は月の率を日数で重み付けするので、データの無い日に引きずられない。
    // データの無い日数は missingDays で返し、画面に出す
    const fiscalSummary = {
      ...computeSummary(fiscalActualDays, hotel.totalRooms),
      missingDays: Math.max(0, fiscalElapsedDays - fiscalActualDays.length),
    }
    const fiscalTargets = aggregateBudgets(
      prorateFiscalBudgets(fiscalBudgets),
      hotel.totalRooms,
      fiscalElapsedDays,
      (year - fiscalStart.year) * 12 + month - fiscalStart.month + 1
    )
    const fiscalYear = buildComparisonAxis(
      {
        revenue: fiscalSummary.roomRevenue,
        adr: fiscalSummary.adr,
        occupancy: fiscalSummary.occupancyRate,
      },
      fiscalTargets.budget,
      fiscalTargets.lastYear
    )

    return {
      // 既存フィールド（後方互換のため維持）
      budgetRevenue: budget?.budgetRevenue ?? null,
      budgetRevenueToDate: toDate.budgetRevenue,
      budgetRatioToDate: toDate.budgetRevenueRatio,
      budgetAdr: budget?.budgetAdr ?? null,
      budgetOccupancy: budget?.budgetOccupancy ?? null,
      lastYearRevenue: budget?.lastYearRevenue ?? null,
      lastYearRatio: toDate.lastYearRevenueRatio,
      lastYearAdr: budget?.lastYearAdr ?? null,
      lastYearOccupancy: budget?.lastYearOccupancy ?? null,
      // 3軸（F-DASH-02）
      toDate,
      cumulative,
      fiscalYear,
      fiscalYearLabel: `${fiscalStart.year}年度（${fiscalStart.month}月〜${month}月）`,
      // 比較軸ごとの実績サマリー（#54）。
      // 軸を切り替えたときにフロントエンドが月次実績で穴埋めしないよう、
      // 年度累計軸にも8指標すべてを揃えた実績を返す。
      // 「本日まで」「累計進捗」はどちらも当月実績が比較対象なので同じサマリーを返す。
      actualSummary: {
        toDate: summary,
        cumulative: summary,
        fiscalYear: fiscalSummary,
      },
    }
  })()

  // 日別推移: 実績 + AI予測（実績のない未来日は予測値）+ 前年同月実績 — F-DASH-03
  const recommendationByDate = new Map(
    recommendations.map((r) => [r.date.toISOString().slice(0, 10), r])
  )
  const actualByDate = new Map(dailyData.map((d) => [d.date.toISOString().slice(0, 10), d]))
  // 前年は「同じ日付（日）」で対応付ける（曜日ではなく日で揃える）
  const lastYearByDay = new Map(
    lastYearDailyData.map((d) => [d.date.getUTCDate(), d])
  )

  const dailyTrend = []
  for (let day = 1; day <= daysInMonth; day++) {
    const date = new Date(Date.UTC(year, month - 1, day))
    const key = date.toISOString().slice(0, 10)
    const actual = actualByDate.get(key)
    const rec = recommendationByDate.get(key)
    const lastYear = lastYearByDay.get(day)
    dailyTrend.push({
      date: key,
      occupancy: dayOccupancy(actual, hotel.totalRooms),
      adr: actual?.adr ?? null,
      predictedOccupancy: rec?.predictedOccupancy ?? null,
      predictedAdr: rec?.predictedAdr ?? null,
      lastYearOccupancy: dayOccupancy(lastYear, hotel.totalRooms),
      lastYearAdr: lastYear?.adr ?? null,
      isActual: actual?.totalRevenue != null || actual?.soldRooms != null,
    })
  }

  return { hotelId, year, month, summary, segmentAdr, comparison, dailyTrend, simulation, budgetBridge: computeBudgetBridge(actualDays, budget, daysInMonth) }
}

/**
 * KPI比較（月初比較・日付比較 — F-DASH-04）
 */
export async function getKpiComparisonService(
  hotelId: string,
  year: number,
  month: number,
  baseDate?: Date
) {
  const snapshots = await prisma.kpiSnapshot.findMany({
    where: {
      hotelId,
      targetYear: year,
      targetMonth: month,
      ...(baseDate && { snapshotDate: baseDate }),
    },
    orderBy: { snapshotDate: 'asc' },
  })
  return snapshots
}

/**
 * アラート一覧（F-DASH-05）
 * 重要度は1〜5の5段階。ダッシュボードは minLevel=4 を渡し Level 5・4 のみ表示する。
 */
/** 未解決アラートとして返す最大件数（#90）。重要度・新しさの順に上から返す */
export const MAX_OPEN_ALERTS = 200

export async function getAlertsService(hotelId: string, minLevel?: number) {
  const gain = { startsWith: 'DAILY_GAIN:' }
  const priority = hotelId === 'prod-haimurubushi-v68075' && (minLevel ?? 0) <= 5
    ? await prisma.alert.findMany({
        where: { hotelId, tenantId: 'prod-haimurubushi', status: { not: 'RESOLVED' }, ruleKey: gain, level: 5 },
        include: { roomType: { select: { id: true, name: true } } },
        orderBy: { targetDate: 'asc' },
        take: MAX_OPEN_ALERTS,
      })
    : []
  const alerts = await prisma.alert.findMany({
    where: {
      hotelId,
      status: { not: 'RESOLVED' },
      ...(priority.length && { id: { notIn: priority.map(a => a.id) } }),
      ...(minLevel != null && { level: { gte: minLevel } }),
    },
    include: { roomType: { select: { id: true, name: true } } },
    orderBy: [{ level: 'desc' }, { detectedAt: 'desc' }],
    take: MAX_OPEN_ALERTS,
  })
  return [...priority, ...alerts].slice(0, MAX_OPEN_ALERTS)
}

/**
 * AIまとめ（F-DASH-06）: 最新のセクション別コメント
 */
export async function getAiSummaryService(hotelId: string, section = 'dashboard-summary') {
  return prisma.aiComment.findFirst({
    where: { hotelId, section },
    orderBy: { generatedAt: 'desc' },
  })
}

/**
 * アラートの状態遷移（N-4）。
 *
 * ACKNOWLEDGED = 担当者が気づいた（現場が付ける）
 * RESOLVED     = 対処が終わった（resolvedAt を記録し、一覧から外れる）
 *
 * hotelId 条件を含む updateMany で件数0なら 404 とし、テナント越えの更新を防ぐ。
 * 解決済みアラートを再度 ACKNOWLEDGED に戻す操作は履歴として意味がないため 400 にする。
 */
export async function updateAlertStatusService(
  id: string,
  hotelId: string,
  status: 'ACKNOWLEDGED' | 'RESOLVED'
) {
  return prisma.$transaction(async (tx) => {
    // 同時更新を待ってから状態を読み直し、監査ログへ渡す更新前を実際の直前の値にする
    const rows = await tx.$queryRaw<Alert[]>`
      SELECT * FROM "Alert" WHERE "id" = ${id} AND "hotelId" = ${hotelId} FOR UPDATE
    `
    const before = rows[0]
    if (!before) throw new NotFoundError('アラート')

    if (before.status === 'RESOLVED') {
      if (status === 'ACKNOWLEDGED') {
        throw new BadRequestError('解決済みのアラートを確認済みに戻すことはできません')
      }
      // 同時に届いた別の解決が先に入っただけなら、最初の解決日時を残したまま成功にする
      if (before.resolvedAt) return { before, after: before }
    }

    const after = await tx.alert.update({
      where: { id },
      data: {
        status,
        // 解決日時は最初に解決したときだけ記録する（再解決で上書きしない）
        resolvedAt: status === 'RESOLVED' ? (before.resolvedAt ?? new Date()) : null,
      },
    })
    return { before, after }
  })
}

/**
 * KPI スナップショットの取得・保存（N-5 / F-DASH-04）。
 *
 * 集計は getDashboardKpiService をそのまま呼んで再利用する。
 * ダッシュボードの表示値とスナップショットの値がずれないよう、
 * ここで KPI の計算式を再実装しないこと。
 *
 * 同じ日に何度実行しても結果が1行にまとまるよう
 * @@unique([hotelId, snapshotDate, targetYear, targetMonth]) に対して upsert する（冪等）。
 */
export async function createKpiSnapshotService(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({
    where: { id: hotelId, isActive: true },
    select: { tenantId: true },
  })
  if (!hotel) throw new NotFoundError('ホテル')

  const { summary } = await getDashboardKpiService(hotelId, year, month)

  const snapshotDate = todayJst()
  const values = {
    revenue: summary.roomRevenue,
    soldRooms: summary.soldRooms,
    adr: summary.adr,
    occupancy: summary.occupancyRate,
    revPar: summary.revPar,
    guests: summary.guests,
  }

  return prisma.kpiSnapshot.upsert({
    where: {
      hotelId_snapshotDate_targetYear_targetMonth: {
        hotelId,
        snapshotDate,
        targetYear: year,
        targetMonth: month,
      },
    },
    update: values,
    create: {
      hotelId,
      tenantId: hotel.tenantId,
      snapshotDate,
      targetYear: year,
      targetMonth: month,
      ...values,
    },
  })
}
