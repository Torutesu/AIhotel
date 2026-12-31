import { config } from '../lib/config.js'
import { fileURLToPath } from 'url'
import ExcelJS from 'exceljs'
import { KPI_EMPTY, formatRatePercent, kpiRatio, roundRate, roundYen } from '@hotel-revenue-system/shared/pricing'
import { computeBudgetBridge } from './dashboardService.js'
import PDFDocument from 'pdfkit'
import { prisma } from '../lib/prisma.js'
import { storage } from '../lib/storage.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import { APP_NAME, APP_NAME_EN } from '../lib/brand.js'
import { DEFAULT_WEEKEND_DAYS, monthRange, todayJst } from '../lib/date.js'
import { dayOccupancy, loadSellableRooms } from './capacity.js'
import { logger } from '../utils/logger.js'

// 月次レポート生成（F-REP-01: Excel / F-REP-02: PDF）。
// DailyData / MonthlyBudget / MonthlyLandingSimulation を集計し、
// KPIサマリー + 日別明細のレポートを生成して storage 経由で保存する。

const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土']

// pdfkit のデフォルトフォントは日本語グリフを内蔵していないため（豆腐化する）、
// Noto Sans JP（OFLライセンス）を埋め込む。dist ビルド後も同じ相対位置に
// assets/ が来るよう import.meta.url から解決する（rootDir=src, outDir=dist で
// ディレクトリ構造が一致するため dev/prod どちらでも backend/assets を指す）
const FONT_PATH = fileURLToPath(new URL('../../assets/fonts/NotoSansJP-Regular.ttf', import.meta.url))

function toDateKey(d: Date): string {
  return d.toISOString().slice(0, 10)
}

interface DailyReportRow {
  date: string
  dayOfWeek: string
  isWeekend: boolean
  isHoliday: boolean
  occupancy: number | null
  adr: number | null
  revPar: number | null
  totalRevenue: number | null
  soldRooms: number | null
  guests: number | null
}

interface MonthlyReportData {
  hotelId: string
  hotelName: string
  year: number
  month: number
  totalRooms: number
  /** 販売室数の分かる日の販売可能室数の合計（稼働率の分母） */
  roomNights: number
  budgetBridge: ReturnType<typeof computeBudgetBridge>
  /** 室料の分かる日の販売室数（ADR の分母。期間合計用の内部情報） */
  revenueSoldRooms: number
  /** 販売室数の分かる行の室料（ADR の分子。室数の分からない室料は入れない。期間合計用の内部情報） */
  revenueForAdr: number
  /** 室料の分かる日の販売可能室数の合計（RevPAR の分母。期間合計用の内部情報） */
  revenueRoomNights: number
  summary: {
    /** 室料の分かる日が無ければ null（0円と見せない） */
    roomRevenue: number | null
    soldRooms: number | null
    /** 分母が 0 なら null（表示ルール A-10） */
    adr: number | null
    occupancyRate: number | null
    revPar: number | null
    guests: number | null
    daysWithActuals: number
    budgetRevenue: number | null
    budgetRatio: number | null
    lastYearRevenue: number | null
    lastYearRatio: number | null
  }
  dailyRows: DailyReportRow[]
}

/**
 * 月次レポートの元データを集計する（Excel/PDF共通）
 */
export async function buildMonthlyReportData(hotelId: string, year: number, month: number): Promise<MonthlyReportData> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const { start, end, daysInMonth } = monthRange(year, month)
  const weekendDays = Array.isArray(hotel.weekendDays)
    ? (hotel.weekendDays as number[])
    : [...DEFAULT_WEEKEND_DAYS]

  const [dailyData, budget] = await Promise.all([
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: start, lt: end } },
      orderBy: { date: 'asc' },
    }),
    prisma.monthlyBudget.findUnique({
      where: { hotelId_year_month: { hotelId, year, month } },
    }),
  ])

  // 販売可能室数（故障・休館を除く — P1-3）
  const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - 86_400_000))
  const byDate = new Map(dailyData.map((d) => [toDateKey(d.date), d]))

  const dailyRows: DailyReportRow[] = []
  for (let day = 1; day <= daysInMonth; day++) {
    const date = new Date(Date.UTC(year, month - 1, day))
    const key = toDateKey(date)
    const row = byDate.get(key)
    const dow = date.getUTCDay()
    dailyRows.push({
      date: key,
      dayOfWeek: WEEKDAY_LABELS[dow],
      isWeekend: weekendDays.includes(dow),
      isHoliday: row?.isHoliday ?? false,
      occupancy: dayOccupancy(row, sellableOf(date)),
      // ADR・RevPAR は整数（表示ルール A-01〜A-10）
      adr: roundYen(row?.adr ?? null),
      revPar: roundYen(row?.revPar ?? null),
      totalRevenue: row?.totalRevenue ?? null,
      soldRooms: row?.soldRooms ?? null,
      guests: row?.guests ?? null,
    })
  }

  // 室料が未取り込みの日も販売室数・稼働率には入れる。ADR・RevPAR は室料の分かる日だけで出す
  const revenueDays = dailyData.filter((d) => d.totalRevenue != null)
  const roomDays = dailyData.filter((d) => d.soldRooms != null)
  const totalRevenue = revenueDays.reduce((sum, d) => sum + (d.totalRevenue ?? 0), 0)
  const revenueSoldRooms = revenueDays.reduce((sum, d) => sum + (d.soldRooms ?? 0), 0)
  // 室数の分からない日の室料をADRの分子に入れると、分母の室数なしに売上だけが膨らんで単価が高く出る
  const revenueForAdr = revenueDays.filter((d) => (d.soldRooms ?? 0) > 0).reduce((sum, d) => sum + (d.totalRevenue ?? 0), 0)
  const soldRooms = roomDays.reduce((sum, d) => sum + (d.soldRooms ?? 0), 0)
  const guests = dailyData.reduce((sum, d) => sum + (d.guests ?? 0), 0)
  // 分母は実績のある日の販売可能室数
  const roomNights = roomDays.reduce((sum, d) => sum + sellableOf(d.date), 0)
  const revenueRoomNights = revenueDays.reduce((sum, d) => sum + sellableOf(d.date), 0)
  const actualDays = dailyData.filter((d) => d.soldRooms != null || d.totalRevenue != null || d.guests != null)

  return {
    hotelId,
    hotelName: hotel.name,
    year,
    month,
    totalRooms: hotel.totalRooms,
    roomNights,
    budgetBridge: computeBudgetBridge(actualDays, budget, daysInMonth),
    revenueSoldRooms,
    revenueForAdr,
    revenueRoomNights,
    summary: {
      roomRevenue: revenueDays.length ? Math.round(totalRevenue) : null,
      soldRooms: roomDays.length ? soldRooms : null,
      adr: roundYen(kpiRatio(revenueForAdr, revenueSoldRooms)),
      occupancyRate: roundRate(kpiRatio(soldRooms, roomNights)),
      revPar: roundYen(kpiRatio(totalRevenue, revenueRoomNights)),
      guests: dailyData.some((d) => d.guests != null) ? guests : null,
      daysWithActuals: actualDays.length,
      budgetRevenue: budget?.budgetRevenue ?? null,
      budgetRatio:
        revenueDays.length && budget?.budgetRevenue && budget.budgetRevenue > 0
          ? Math.round((totalRevenue / budget.budgetRevenue) * 1000) / 1000
          : null,
      lastYearRevenue: budget?.lastYearRevenue ?? null,
      lastYearRatio:
        revenueDays.length && budget?.lastYearRevenue && budget.lastYearRevenue > 0
          ? Math.round((totalRevenue / budget.lastYearRevenue) * 1000) / 1000
          : null,
    },
    dailyRows,
  }
}

// 稼働率・予算比などは小数第1位の %（表示ルール A-01〜A-10 — shared/pricing/kpi.ts）
const formatPercent = (value: number | null): string => formatRatePercent(value)

/**
 * Excel（.xlsx）レポート生成（F-REP-01）
 * シート構成: KPIサマリー + 日別明細表
 */
async function generateExcelReport(data: MonthlyReportData): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = `${APP_NAME} (${APP_NAME_EN})`
  workbook.created = new Date()

  const summarySheet = workbook.addWorksheet('KPIサマリー')
  summarySheet.columns = [
    { header: '項目', key: 'label', width: 24 },
    { header: '値', key: 'value', width: 20 },
  ]
  summarySheet.getRow(1).font = { bold: true }
  summarySheet.addRows([
    { label: 'ホテル', value: data.hotelName },
    { label: '対象年月', value: `${data.year}年${data.month}月` },
    { label: '実績の登録状況', value: data.summary.daysWithActuals ? data.summary.daysWithActuals + '日分' : '未登録' },
    { label: '売上（室料）', value: data.summary.roomRevenue ?? KPI_EMPTY },
    { label: '販売室数', value: data.summary.soldRooms ?? KPI_EMPTY },
    { label: 'ADR', value: data.summary.adr ?? KPI_EMPTY },
    { label: '稼働率', value: data.summary.occupancyRate ?? KPI_EMPTY },
    { label: 'RevPAR', value: data.summary.revPar ?? KPI_EMPTY },
    { label: '宿泊人数', value: data.summary.guests ?? KPI_EMPTY },
    { label: '予算売上', value: data.summary.budgetRevenue ?? KPI_EMPTY },
    { label: '予算比', value: data.summary.budgetRatio ?? KPI_EMPTY },
    { label: '前年売上', value: data.summary.lastYearRevenue ?? KPI_EMPTY },
    { label: '前年比', value: data.summary.lastYearRatio ?? KPI_EMPTY },
    { label: '実績日数', value: data.summary.daysWithActuals },
  ])

  if (data.budgetBridge) {
    const b = data.budgetBridge
    summarySheet.addRows([
      { label: '実績登録日の日割予算', value: b.targetRevenue },
      { label: '日割予算との差', value: b.gap },
      { label: 'うち販売室数要因', value: b.roomEffect },
      { label: 'うち単価要因', value: b.adrEffect },
    ])
  }
  summarySheet.eachRow(row => {
    if (['稼働率', '予算比', '前年比'].includes(row.getCell(1).text)) row.getCell(2).numFmt = '0.0%'
  })
  const dailySheet = workbook.addWorksheet('日別明細')
  dailySheet.columns = [
    { header: '日付', key: 'date', width: 12 },
    { header: '曜日', key: 'dayOfWeek', width: 6 },
    { header: '週末', key: 'isWeekend', width: 6 },
    { header: '祝日', key: 'isHoliday', width: 6 },
    { header: '稼働率', key: 'occupancy', width: 10 },
    { header: 'ADR', key: 'adr', width: 10 },
    { header: 'RevPAR', key: 'revPar', width: 10 },
    { header: '売上', key: 'totalRevenue', width: 12 },
    { header: '販売室数', key: 'soldRooms', width: 10 },
    { header: '宿泊人数', key: 'guests', width: 10 },
  ]
  dailySheet.getColumn(5).numFmt = '0.0%'
  dailySheet.getRow(1).font = { bold: true }
  for (const row of data.dailyRows) {
    dailySheet.addRow({
      date: row.date,
      dayOfWeek: row.dayOfWeek,
      isWeekend: row.isWeekend ? '○' : '',
      isHoliday: row.isHoliday ? '○' : '',
      occupancy: row.occupancy ?? KPI_EMPTY,
      adr: row.adr ?? KPI_EMPTY,
      revPar: row.revPar ?? KPI_EMPTY,
      totalRevenue: row.totalRevenue ?? KPI_EMPTY,
      soldRooms: row.soldRooms ?? KPI_EMPTY,
      guests: row.guests ?? KPI_EMPTY,
    })
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(arrayBuffer)
}

/**
 * PDF レポート生成（F-REP-02）。日本語表示のため Noto Sans JP を埋め込む。
 */
async function generatePdfReport(data: MonthlyReportData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 })
    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    doc.registerFont('NotoSansJP', FONT_PATH)
    doc.font('NotoSansJP')

    doc.fontSize(18).text(`月次レポート ${data.year}年${data.month}月`, { align: 'left' })
    doc.fontSize(12).text(data.hotelName)
    doc.moveDown()

    doc.fontSize(14).text('KPIサマリー')
    doc.moveDown(0.5)
    doc.fontSize(10)
    const summaryLines: Array<[string, string]> = [
      ['実績の登録状況', data.summary.daysWithActuals ? data.summary.daysWithActuals + '日分' : '未登録'],
      ['売上（室料）', data.summary.roomRevenue == null ? KPI_EMPTY : `${data.summary.roomRevenue.toLocaleString()} 円`],
      ['販売室数', data.summary.soldRooms == null ? KPI_EMPTY : `${data.summary.soldRooms.toLocaleString()} 室`],
      ['ADR', data.summary.adr != null ? `${data.summary.adr.toLocaleString()} 円` : KPI_EMPTY],
      ['稼働率', formatPercent(data.summary.occupancyRate)],
      ['RevPAR', data.summary.revPar != null ? `${data.summary.revPar.toLocaleString()} 円` : KPI_EMPTY],
      ['宿泊人数', data.summary.guests == null ? KPI_EMPTY : `${data.summary.guests.toLocaleString()} 人`],
      ['予算売上', data.summary.budgetRevenue != null ? `${Math.round(data.summary.budgetRevenue).toLocaleString()} 円` : KPI_EMPTY],
      ['予算比', formatPercent(data.summary.budgetRatio)],
      ['前年売上', data.summary.lastYearRevenue != null ? `${Math.round(data.summary.lastYearRevenue).toLocaleString()} 円` : KPI_EMPTY],
      ['前年比', formatPercent(data.summary.lastYearRatio)],
    ]
    for (const [label, value] of summaryLines) {
      doc.text(`${label}: ${value}`)
    }

    if (data.budgetBridge) {
      const b = data.budgetBridge
      doc.moveDown(0.5).fontSize(10)
      doc.text(`実績登録${b.days}日分の日割予算 ${b.targetRevenue.toLocaleString()} 円との差　${b.gap.toLocaleString()} 円`)
      doc.text(`内訳　販売室数 ${b.roomEffect.toLocaleString()} 円　単価 ${b.adrEffect.toLocaleString()} 円`)
    }
    doc.moveDown()
    doc.fontSize(14).text('日別明細')
    doc.moveDown(0.5)
    doc.fontSize(8)

    const columns = ['日付', '曜日', '週末', '祝日', '稼働率', 'ADR', 'RevPAR', '売上', '販売室数', '宿泊人数']
    const columnWidths = [55, 30, 30, 30, 45, 50, 50, 65, 50, 50]
    const startX = doc.page.margins.left
    const pageBottom = doc.page.height - doc.page.margins.bottom

    function drawHeaderRow(y: number): number {
      let x = startX
      doc.font('NotoSansJP').fontSize(8)
      columns.forEach((col, i) => {
        doc.text(col, x, y, { width: columnWidths[i] })
        x += columnWidths[i]
      })
      return y + 14
    }

    let y = drawHeaderRow(doc.y)

    for (const row of data.dailyRows) {
      if (y > pageBottom - 14) {
        doc.addPage()
        y = drawHeaderRow(doc.page.margins.top)
      }
      const cells = [
        row.date,
        row.dayOfWeek,
        row.isWeekend ? '○' : '',
        row.isHoliday ? '○' : '',
        row.occupancy != null ? formatPercent(row.occupancy) : KPI_EMPTY,
        row.adr != null ? row.adr.toLocaleString() : KPI_EMPTY,
        row.revPar != null ? row.revPar.toLocaleString() : KPI_EMPTY,
        row.totalRevenue != null ? row.totalRevenue.toLocaleString() : KPI_EMPTY,
        row.soldRooms != null ? row.soldRooms.toLocaleString() : KPI_EMPTY,
        row.guests != null ? row.guests.toLocaleString() : KPI_EMPTY,
      ]
      let x = startX
      cells.forEach((cell, i) => {
        doc.text(cell, x, y, { width: columnWidths[i] })
        x += columnWidths[i]
      })
      y += 13
    }

    doc.end()
  })
}

// レポートをキャッシュしてよい「古さ」の下限（C-2）。
// 当月と直近2か月（＝経過月数 0・1・2）はまだ日別データが動くのでキャッシュしない。
const REPORT_CACHE_MIN_AGE_MONTHS = 3

/**
 * 指定年月が「今」から何か月前かを返す（C-2）。当月は 0、前月は 1、未来月は負数。
 */
export function monthsElapsedSince(year: number, month: number, today: Date = todayJst()): number {
  return (today.getUTCFullYear() - year) * 12 + (today.getUTCMonth() + 1 - month)
}

/**
 * 月次レポートをキャッシュしてよいか（C-2）。
 *
 * 旧実装はファイルが存在すれば無条件に返していたため、日別データを修正しても
 * 古いレポートが永久に返り続けた。当月・直近2か月は実績の入力／修正が続くので
 * 毎回生成し、それより古い月だけキャッシュ対象にする（キーにデータの版も含める）。
 */
export function isReportCacheable(year: number, month: number, today: Date = todayJst()): boolean {
  return monthsElapsedSince(year, month, today) >= REPORT_CACHE_MIN_AGE_MONTHS
}

/**
 * キャッシュキーに含めるデータの版。対象月の DailyData の updatedAt 最大値を使う（C-2）。
 * 元データが1件でも更新されればキーが変わり、レポートが再生成される。
 */
export function dataVersionKey(...updatedAts: Array<Date | null | undefined>): string {
  // レポートが参照する全テーブルの updatedAt 最大値をキーにする。
  // DailyData だけを見ていると、予算やホテル設定を後から変更しても
  // 古いキャッシュを返し続けてしまう（R-4）
  const latest = updatedAts.reduce<number>(
    (max, d) => (d ? Math.max(max, d.getTime()) : max),
    0
  )
  return latest > 0 ? `v${latest}` : 'v0'
}

/**
 * レポートの計算・帳票の作り方を変えたときに繰り上げるキャッシュの生成版。
 * データの版だけでは、デプロイ前の計算で作られた PDF/Excel/CSV を返し続けてしまう
 */
const REPORT_CACHE_GENERATION = 'gen2'

/** キャッシュのデータ版に、レポートの計算・帳票の生成版を載せる */
export function reportCacheDataVersion(dataVersion: string): string {
  return `${REPORT_CACHE_GENERATION}-${dataVersion}`
}

export function reportStorageKey(
  hotelId: string,
  year: number,
  month: number,
  format: 'pdf' | 'excel' | 'csv',
  dataVersion: string
): string {
  const ext = format === 'excel' ? 'xlsx' : format === 'csv' ? 'csv' : 'pdf'
  return `${reportStoragePrefix(hotelId, year, month)}${dataVersion}.${ext}`
}

function reportStoragePrefix(hotelId: string, year: number, month: number): string {
  return `reports/v2/${hotelId}/${year}-${month}-`
}

/** テナント・ホテルを消すときに、そのホテルの生成済みレポートのキャッシュをすべて消す */
export async function deleteHotelReportCache(hotelId: string): Promise<number> {
  const keys = await storage.list(`reports/v2/${hotelId}/`)
  for (const key of keys) await storage.delete(key)
  return keys.length
}

async function pruneOldReportCache(
  hotelId: string,
  year: number,
  month: number,
  format: 'pdf' | 'excel' | 'csv',
  currentKey: string
): Promise<void> {
  const ext = format === 'excel' ? 'xlsx' : format === 'csv' ? 'csv' : 'pdf'
  if (config.isProduction && config.ENABLE_ADDITIONAL_RETENTION !== 'true') return
  const keys = await storage.list(reportStoragePrefix(hotelId, year, month))
  for (const key of keys.filter((key) => key !== currentKey && key.endsWith(`.${ext}`))) {
    await storage.delete(key)
  }
}

/**
 * 月次レポートを取得する。
 *
 * 当月・直近2か月は毎回生成する。それより古い月は元データ（DailyData・
 * MonthlyBudget・Hotel）の updatedAt 最大値をキーに含めたキャッシュを参照し、
 * 無ければ生成して保存する（C-2, R-4）。
 */
export async function getMonthlyReportService(
  hotelId: string,
  year: number,
  month: number,
  format: 'pdf' | 'excel' | 'csv'
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const contentType =
    format === 'excel'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf'
  const filename = `monthly-report-${hotelId}-${year}-${String(month).padStart(2, '0')}.${format === 'excel' ? 'xlsx' : format === 'csv' ? 'csv' : 'pdf'}`

  let key: string | null = null
  if (isReportCacheable(year, month)) {
    const { start, end } = monthRange(year, month)
    const latest = await prisma.dailyData.aggregate({
      where: { hotelId, date: { gte: start, lt: end } },
      _max: { updatedAt: true },
    })
    // レポートは DailyData に加えて MonthlyBudget（予算比）・Hotel（施設名・総客室数・週末定義）・
    // RoomClosure（販売可能室数の分母 — P1-3）を参照するため、すべて版に含める。
    // 販売停止は削除すると updatedAt の最大値が変わらないことがあるので、件数も版に入れる
    const [budget, hotelRow, closures] = await Promise.all([
      prisma.monthlyBudget.findUnique({
        where: { hotelId_year_month: { hotelId, year, month } },
        select: { updatedAt: true },
      }),
      prisma.hotel.findUnique({ where: { id: hotelId }, select: { updatedAt: true } }),
      prisma.roomClosure.aggregate({
        where: { hotelId, startDate: { lt: end }, endDate: { gte: start } },
        _max: { updatedAt: true },
        _count: { _all: true },
      }),
    ])
    key = reportStorageKey(
      hotelId,
      year,
      month,
      format,
      reportCacheDataVersion(`${dataVersionKey(latest._max.updatedAt, budget?.updatedAt, hotelRow?.updatedAt, closures._max.updatedAt)}-c${closures._count._all}`)
    )

    try {
      if (await storage.exists(key)) {
        const buffer = await storage.get(key)
        try {
          await pruneOldReportCache(hotelId, year, month, format, key)
        } catch (error) {
          logger.warn({ err: error, hotelId, key }, '古いレポートのキャッシュを消せませんでした（本文は返します）')
        }
        return { buffer, contentType, filename }
      }
    } catch (error) {
      // キャッシュは速さだけのため。保存先の障害で、今作れるレポートまで落とさない
      logger.warn({ err: error, hotelId, key }, 'レポートのキャッシュを読めませんでした（作り直して返します）')
    }
  }

  const data = await buildMonthlyReportData(hotelId, year, month)
  const buffer = format === 'csv' ? generateReportCsv(data.hotelName, [{ year, month, ...data.summary }], data.dailyRows) : format === 'excel' ? await generateExcelReport(data) : await generatePdfReport(data)
  if (key) {
    try {
      await storage.put(key, buffer, contentType)
      try {
        // 版つきのキーは元データが変わるたびに増える。新しい版を保存できたら、
        // 同じ月・同じ形式の古い版は消して保存量が増え続けないようにする
        await pruneOldReportCache(hotelId, year, month, format, key)
      } catch (error) {
        logger.warn({ err: error, hotelId, key }, '古いレポートのキャッシュを消せませんでした（本文は返します）')
      }
    } catch (error) {
      logger.warn({ err: error, hotelId, key }, 'レポートのキャッシュを保存できませんでした（本文は返します）')
    }
  }

  return { buffer, contentType, filename }
}

// ======================================
// 期間レポート（四半期・年次・カスタム — F-REP-01/02 の拡張）
// ======================================

export interface PeriodSummaryRow {
  year: number
  month: number
  /** 室料の分かる日が無ければ null（0円と見せない） */
  roomRevenue: number | null
  soldRooms: number | null
  /** 分母が 0 なら null（表示ルール A-10） */
  adr: number | null
  occupancyRate: number | null
  revPar: number | null
  guests: number | null
  daysWithActuals: number
  budgetRevenue: number | null
  budgetRatio: number | null
  lastYearRevenue: number | null
  lastYearRatio: number | null
}

/** 月ごとの数字を期間の合計にする（純関数）。ADR・稼働率・RevPAR は合計から出し直す（月の値の平均にしない） */
export function totalPeriod(
  rows: Array<PeriodSummaryRow & { roomNights: number; revenueSoldRooms: number; revenueForAdr: number; revenueRoomNights: number }>
): Omit<PeriodSummaryRow, 'year' | 'month'> {
  type TotalInput = PeriodSummaryRow & { roomNights: number; revenueSoldRooms: number; revenueForAdr: number; revenueRoomNights: number }
  const sum = (pick: (r: TotalInput) => number | null) => rows.reduce((acc, r) => acc + (pick(r) ?? 0), 0)
  const known = (pick: (r: TotalInput) => number | null) => rows.some((r) => pick(r) != null)
  const revenue = sum((r) => r.roomRevenue)
  const sold = sum((r) => r.soldRooms)
  const nights = sum((r) => r.roomNights)
  const revenueSold = sum((r) => r.revenueSoldRooms)
  const revenueForAdr = sum((r) => r.revenueForAdr)
  const revenueNights = sum((r) => r.revenueRoomNights)
  // 予算・前年は全部の月にあるときだけ比べる（欠けた月があると比が大きく出る）
  const budgets = rows.map((r) => r.budgetRevenue)
  const lastYears = rows.map((r) => r.lastYearRevenue)
  const budgetRevenue = budgets.every((b) => b != null) && rows.length > 0 ? budgets.reduce<number>((a, b) => a + (b as number), 0) : null
  const lastYearRevenue = lastYears.every((b) => b != null) && rows.length > 0 ? lastYears.reduce<number>((a, b) => a + (b as number), 0) : null
  const ratio = (base: number | null) => (rows.every(r => r.roomRevenue != null) && base != null && base > 0 ? Math.round((revenue / base) * 1000) / 1000 : null)
  return {
    roomRevenue: known((r) => r.roomRevenue) ? revenue : null,
    soldRooms: known((r) => r.soldRooms) ? sold : null,
    adr: roundYen(kpiRatio(revenueForAdr, revenueSold)),
    occupancyRate: roundRate(kpiRatio(sold, nights)),
    revPar: roundYen(kpiRatio(revenue, revenueNights)),
    guests: known((r) => r.guests) ? sum((r) => r.guests) : null,
    daysWithActuals: sum((r) => r.daysWithActuals),
    budgetRevenue,
    budgetRatio: ratio(budgetRevenue),
    lastYearRevenue,
    lastYearRatio: ratio(lastYearRevenue),
  }
}

/** 開始の年月から months か月の年月（純関数） */
export function periodMonths(fromYear: number, fromMonth: number, months: number): Array<{ year: number; month: number }> {
  return Array.from({ length: months }, (_, i) => {
    const index = fromMonth - 1 + i
    return { year: fromYear + Math.floor(index / 12), month: (index % 12) + 1 }
  })
}

interface PeriodReportData {
  hotelName: string
  label: string
  rows: PeriodSummaryRow[]
  total: Omit<PeriodSummaryRow, 'year' | 'month'>
  dailyRows: DailyReportRow[]
}

async function buildPeriodReportData(hotelId: string, fromYear: number, fromMonth: number, months: number): Promise<PeriodReportData> {
  const list = periodMonths(fromYear, fromMonth, months)
  const monthly: MonthlyReportData[] = []
  // 月ごとに順に集める（並べると接続を食い尽くす）
  for (const { year, month } of list) monthly.push(await buildMonthlyReportData(hotelId, year, month))
  const rows = monthly.map((m) => ({
    year: m.year,
    month: m.month,
    roomNights: m.roomNights,
    revenueSoldRooms: m.revenueSoldRooms,
    revenueForAdr: m.revenueForAdr,
    revenueRoomNights: m.revenueRoomNights,
    ...m.summary,
  }))
  const last = list[list.length - 1]
  return {
    hotelName: monthly[0].hotelName,
    label: `${fromYear}年${fromMonth}月〜${last.year}年${last.month}月`,
    rows: rows.map(({ roomNights: _roomNights, revenueSoldRooms: _revenueSoldRooms, revenueForAdr: _revenueForAdr, revenueRoomNights: _revenueRoomNights, ...r }) => r),
    total: totalPeriod(rows),
    dailyRows: monthly.flatMap((m) => m.dailyRows),
  }
}

const SUMMARY_COLUMNS: Array<{ header: string; key: keyof PeriodSummaryRow | 'label'; width: number }> = [
  { header: '年月', key: 'label', width: 12 },
  { header: '売上（室料）', key: 'roomRevenue', width: 14 },
  { header: '販売室数', key: 'soldRooms', width: 10 },
  { header: 'ADR', key: 'adr', width: 10 },
  { header: '稼働率', key: 'occupancyRate', width: 10 },
  { header: 'RevPAR', key: 'revPar', width: 10 },
  { header: '宿泊人数', key: 'guests', width: 10 },
  { header: '予算売上', key: 'budgetRevenue', width: 14 },
  { header: '予算比', key: 'budgetRatio', width: 10 },
  { header: '前年売上', key: 'lastYearRevenue', width: 14 },
  { header: '前年比', key: 'lastYearRatio', width: 10 },
  { header: '実績日数', key: 'daysWithActuals', width: 10 },
]

function summaryCells(label: string, r: Omit<PeriodSummaryRow, 'year' | 'month'>): string[] {
  const yen = (v: number | null) => (v == null ? KPI_EMPTY : Math.round(v).toLocaleString())
  return [
    label,
    yen(r.roomRevenue),
    r.soldRooms?.toLocaleString() ?? KPI_EMPTY,
    yen(r.adr),
    formatPercent(r.occupancyRate),
    yen(r.revPar),
    r.guests?.toLocaleString() ?? KPI_EMPTY,
    yen(r.budgetRevenue),
    formatPercent(r.budgetRatio),
    yen(r.lastYearRevenue),
    formatPercent(r.lastYearRatio),
    String(r.daysWithActuals),
  ]
}

async function generatePeriodExcel(data: PeriodReportData, title: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = `${APP_NAME} (${APP_NAME_EN})`
  workbook.created = new Date()

  const summary = workbook.addWorksheet('月別サマリー')
  summary.addRow([`${title} ${data.label}`])
  summary.addRow([data.hotelName])
  summary.addRow([])
  summary.addRow(SUMMARY_COLUMNS.map((c) => c.header)).font = { bold: true }
  SUMMARY_COLUMNS.forEach((c, i) => (summary.getColumn(i + 1).width = c.width))
  const numeric = (r: Omit<PeriodSummaryRow, 'year' | 'month'>, label: string) => [
    label,
    r.roomRevenue ?? KPI_EMPTY,
    r.soldRooms ?? KPI_EMPTY,
    r.adr ?? KPI_EMPTY,
    r.occupancyRate ?? KPI_EMPTY,
    r.revPar ?? KPI_EMPTY,
    r.guests ?? KPI_EMPTY,
    r.budgetRevenue ?? KPI_EMPTY,
    r.budgetRatio ?? KPI_EMPTY,
    r.lastYearRevenue ?? KPI_EMPTY,
    r.lastYearRatio ?? KPI_EMPTY,
    r.daysWithActuals,
  ]
  for (const r of data.rows) summary.addRow(numeric(r, `${r.year}年${r.month}月`))
  summary.addRow(numeric(data.total, '合計')).font = { bold: true }

  for (const column of [5, 9, 11]) summary.getColumn(column).numFmt = '0.0%'
  const daily = workbook.addWorksheet('日別明細')
  daily.columns = [
    { header: '日付', key: 'date', width: 12 },
    { header: '曜日', key: 'dayOfWeek', width: 6 },
    { header: '週末', key: 'isWeekend', width: 6 },
    { header: '祝日', key: 'isHoliday', width: 6 },
    { header: '稼働率', key: 'occupancy', width: 10 },
    { header: 'ADR', key: 'adr', width: 10 },
    { header: 'RevPAR', key: 'revPar', width: 10 },
    { header: '売上', key: 'totalRevenue', width: 12 },
    { header: '販売室数', key: 'soldRooms', width: 10 },
    { header: '宿泊人数', key: 'guests', width: 10 },
  ]
  daily.getColumn(5).numFmt = '0.0%'
  daily.getRow(1).font = { bold: true }
  for (const row of data.dailyRows) {
    daily.addRow({
      date: row.date,
      dayOfWeek: row.dayOfWeek,
      isWeekend: row.isWeekend ? '○' : '',
      isHoliday: row.isHoliday ? '○' : '',
      occupancy: row.occupancy ?? KPI_EMPTY,
      adr: row.adr ?? KPI_EMPTY,
      revPar: row.revPar ?? KPI_EMPTY,
      totalRevenue: row.totalRevenue ?? KPI_EMPTY,
      soldRooms: row.soldRooms ?? KPI_EMPTY,
      guests: row.guests ?? KPI_EMPTY,
    })
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

/** PDF は月別サマリーの表（日別明細は Excel で出す。年次で 365 行を PDF に並べても読めない） */
async function generatePeriodPdf(data: PeriodReportData, title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36 })
    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    doc.registerFont('NotoSansJP', FONT_PATH)
    doc.font('NotoSansJP')
    doc.fontSize(18).text(`${title} ${data.label}`)
    doc.fontSize(12).text(data.hotelName)
    doc.moveDown()

    const widths = [70, 80, 55, 55, 50, 55, 55, 80, 50, 80, 50, 50]
    const startX = doc.page.margins.left
    const pageBottom = doc.page.height - doc.page.margins.bottom
    const drawRow = (cells: string[], y: number) => {
      let x = startX
      cells.forEach((cell, i) => {
        doc.text(cell, x, y, { width: widths[i] - 4 })
        x += widths[i]
      })
      return y + 16
    }
    doc.fontSize(8)
    let y = drawRow(SUMMARY_COLUMNS.map((c) => c.header), doc.y)
    for (const r of data.rows) {
      if (y > pageBottom - 16) {
        doc.addPage()
        y = drawRow(SUMMARY_COLUMNS.map((c) => c.header), doc.page.margins.top)
      }
      y = drawRow(summaryCells(`${r.year}年${r.month}月`, r), y)
    }
    drawRow(summaryCells('合計', data.total), y + 4)
    doc.moveDown(2)
    doc.text('稼働率・RevPAR は実績のある日の販売可能室数（故障・休館を除く）で割っています。日別明細は Excel 版にあります。', startX)
    doc.end()
  })
}

/**
 * 期間レポート（四半期・年次・カスタム）。開始の年月から months か月の月別サマリーと合計、Excel は日別明細も。
 * 期間がまたぐ月の実績は直る可能性があるのでキャッシュしない（集計は月次と同じ）
 */
export async function getPeriodReportService(
  hotelId: string,
  fromYear: number,
  fromMonth: number,
  months: number,
  format: 'pdf' | 'excel' | 'csv',
  title = '期間レポート'
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const data = await buildPeriodReportData(hotelId, fromYear, fromMonth, months)
  const buffer = format === 'csv' ? generateReportCsv(data.hotelName, data.rows, data.dailyRows, data.total) : format === 'excel' ? await generatePeriodExcel(data, title) : await generatePeriodPdf(data, title)
  const contentType =
    format === 'excel' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf'
  const last = periodMonths(fromYear, fromMonth, months)[months - 1]
  const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`
  const filename = `period-report-${hotelId}-${ym(fromYear, fromMonth)}_${ym(last.year, last.month)}.${format === 'excel' ? 'xlsx' : format === 'csv' ? 'csv' : 'pdf'}`
  return { buffer, contentType, filename }
}

/** UTF-8 BOM / CRLF. CSV uses raw numeric values; percent columns are explicitly labelled. */
export function generateReportCsv(hotelName: string, summaries: PeriodSummaryRow[], dailyRows: DailyReportRow[], total?: Omit<PeriodSummaryRow, 'year' | 'month'>): Buffer {
  const summaryHeaders = ['年月', '室料売上', '販売室数', 'ADR', '稼働率(%)', 'RevPAR', '宿泊人数', '予算売上', '予算比(%)', '前年売上', '前年比(%)', '実績日数']
  const percent = (v: number | null) => v == null ? null : v * 100
  const rows: Array<Array<string | number | null>> = [
    ['施設', hotelName], summaryHeaders,
    ...summaries.map(r => [`${r.year}-${String(r.month).padStart(2, '0')}`, r.roomRevenue, r.soldRooms, r.adr, percent(r.occupancyRate), r.revPar, r.guests, r.budgetRevenue, percent(r.budgetRatio), r.lastYearRevenue, percent(r.lastYearRatio), r.daysWithActuals]),
    ...(total ? [['期間合計', total.roomRevenue, total.soldRooms, total.adr, percent(total.occupancyRate), total.revPar, total.guests, total.budgetRevenue, percent(total.budgetRatio), total.lastYearRevenue, percent(total.lastYearRatio), total.daysWithActuals]] : []),
    [], ['日付', '曜日', '稼働率(%)', 'ADR', 'RevPAR', '室料売上', '販売室数', '宿泊人数', '週末区分', '祝日'],
    ...dailyRows.map(r => [r.date, r.dayOfWeek, percent(r.occupancy), r.adr, r.revPar, r.totalRevenue, r.soldRooms, r.guests, r.isWeekend ? "週末" : "平日", r.isHoliday ? "祝日" : ""]),
  ]
  const cell = (value: string | number | null) => {
    if (value == null) return ''
    const raw = String(value)
    const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(raw) ? `'${raw}` : raw
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  return Buffer.from('\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n', 'utf8')
}
