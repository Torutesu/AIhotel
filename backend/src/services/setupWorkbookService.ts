import { requireUnusedKeys } from './salesChannelService.js'
import ExcelJS from 'exceljs'
import type { HotelType, Prisma, RevenueBasis } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { BadRequestError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import { MAX_COMPETITORS } from './settingsService.js'
import { MAX_PRICE_RANKS } from '@hotel-revenue-system/shared/validation'
import { getStrategyService, type StrategyUpdate } from './pricingService.js'
import { lockPricingStrategyConfig } from './pricingStrategyLock.js'
import { hasValidMunicipalityCheckDigit, updateStrategySchema } from '../lib/validators.js'
import { inflateRawSync } from 'node:zlib'
import { Open } from 'unzipper'

// 初期設定の一括投入（#13）。1ホテル分の設定を1つの Excel ファイル（ヒアリングシート）でやり取りする。
//
// - テンプレートは現在の設定を埋めた状態で出力する（新規ホテルなら空のまま）。埋め直して取り込めば差分だけが変わる
// - 取り込みは全シートを検証してから1トランザクションで書く。1か所でも不正なら何も書き込まない（#82 と同じ方針）
// - 行を削除しても既存の設定は消さない（誤って行を消したときに設定が失われないため）。消すときは設定タブで行う

const SHEETS = {
  guide: '説明',
  basic: '基本情報',
  roomTypes: '部屋タイプ',
  priceRanks: '料金ランク',
  competitors: '競合',
  budgets: '予算',
  salesChannels: '販売チャネル',
  strategy: '価格戦略',
} as const

/** 売上の定義（P1-2、A-02）。シートでは日本語で選ぶ */
const REVENUE_BASIS_BY_LABEL: Record<string, RevenueBasis> = {
  '純部屋代（税抜き）': 'ROOM_NET',
  '部屋代（税込み）': 'ROOM_GROSS',
  '食事込み（税抜き）': 'ROOM_MEAL_NET',
  '食事込み（税込み）': 'ROOM_MEAL_GROSS',
}
const LABEL_BY_REVENUE_BASIS = Object.fromEntries(Object.entries(REVENUE_BASIS_BY_LABEL).map(([k, v]) => [v, k])) as Record<
  RevenueBasis,
  string
>
const YES_NO: Record<string, boolean> = { する: true, しない: false }

/** 初期設定シートは小さいはずなので、展開後は 5MB まで。圧縮後の上限だけでは zip bomb を止められない */
const MAX_SETUP_XLSX_UNCOMPRESSED_BYTES = 5 * 1024 * 1024
const MAX_SETUP_XLSX_ENTRIES = 512

const invalidWorkbookError = () => new BadRequestError('Excel ファイル（.xlsx）として読み込めませんでした')
const workbookTooLargeError = () => new BadRequestError('Excel ファイルの展開後のサイズが大きすぎます（5MBまで）')

function zipFileData(zip: Buffer, file: { offsetToLocalFileHeader: number; compressedSize: number }): Buffer {
  const offset = file.offsetToLocalFileHeader
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + 30 > zip.length || zip.readUInt32LE(offset) !== 0x04034b50) {
    throw invalidWorkbookError()
  }
  const nameLength = zip.readUInt16LE(offset + 26)
  const extraLength = zip.readUInt16LE(offset + 28)
  const start = offset + 30 + nameLength + extraLength
  const end = start + file.compressedSize
  if (!Number.isSafeInteger(file.compressedSize) || file.compressedSize < 0 || end > zip.length) throw invalidWorkbookError()
  return zip.subarray(start, end)
}

async function assertSetupWorkbookZipWithinLimits(zip: Buffer): Promise<void> {
  let directory: Awaited<ReturnType<typeof Open.buffer>>
  try {
    directory = await Open.buffer(zip)
  } catch {
    throw invalidWorkbookError()
  }
  // フォルダ扱いの項目も検査する（名前の読み方の違いで、検査をすり抜けた中身を ExcelJS に読ませない）
  const files = directory.files
  if (files.length > MAX_SETUP_XLSX_ENTRIES) throw workbookTooLargeError()

  let total = 0
  for (const file of files) {
    const remaining = MAX_SETUP_XLSX_UNCOMPRESSED_BYTES - total
    if (file.uncompressedSize > remaining) throw workbookTooLargeError()
    let content: Buffer
    if (file.compressionMethod === 0) {
      content = zipFileData(zip, file)
    } else if (file.compressionMethod === 8) {
      try {
        content = inflateRawSync(zipFileData(zip, file), { maxOutputLength: Math.max(remaining, 1) })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw workbookTooLargeError()
        throw invalidWorkbookError()
      }
    } else {
      throw invalidWorkbookError()
    }
    total += content.length
    if (total > MAX_SETUP_XLSX_UNCOMPRESSED_BYTES) throw workbookTooLargeError()
    // ExcelJS は名前付き範囲を1セルずつ展開する。数KBのファイルでも全シートの範囲を書けばメモリを使い切り、
    // プロセスごと落ちる（try/catch では止められない）。当社のシートは名前付き範囲を使わないので、読む前に断る
    if (/<(?:[\w.-]+:)?definedName[\s/>]/.test(content.toString('utf8'))) {
      throw new BadRequestError('名前付き範囲のある Excel ファイルは取り込めません。シートを出力し直して、値だけを入力してください')
    }
  }
}

/** 価格戦略のシートの項目（項目, 値 の縦持ち）。空欄の項目は変えない（下限・上限・1回に動かせるランク数は「なし」で制限なし） */
const STRATEGY_ROWS = [
  '稼働率重視（%）',
  'ADR重視（%）',
  '競合追従度（%）',
  '競合と比べる人数',
  '競合との価格差（%）',
  '推奨ランクの下限',
  '推奨ランクの上限',
  '1回に動かせるランク数',
  '据え置くランク差',
  '日のタイプで重みを寄せる',
  '価格弾力性',
] as const

const HOTEL_TYPE_BY_LABEL: Record<string, HotelType> = {
  総合型ホテル: 'FULL_SERVICE',
  宿泊特化: 'LIMITED_SERVICE',
  リゾートホテル: 'RESORT',
  旅館: 'RYOKAN',
}
const LABEL_BY_HOTEL_TYPE = Object.fromEntries(Object.entries(HOTEL_TYPE_BY_LABEL).map(([k, v]) => [v, k])) as Record<
  HotelType,
  string
>

const OTA_COLUMNS = [
  ['rakuten', '楽天トラベル'],
  ['jalan', 'じゃらん'],
  ['ikkyu', '一休.com'],
  ['expedia', 'Expedia'],
  ['agoda', 'Agoda'],
  ['booking', 'Booking.com'],
  ['tripcom', 'Trip.com'],
  ['official', '公式サイト'],
  ['jtb', 'JTB'],
] as const

const BASIC_ROWS = [
  'ホテル名',
  '総客室数',
  'ホテルタイプ',
  '都道府県コード',
  '市区町村コード',
  '観光エリア',
  // D-13: 立ち上げで決める値もシートで入れられるようにした
  '開業日',
  '販売開始（何日前）',
  '週末（曜日）',
  '気象庁の予報区コード',
  // はいむるぶし導入計画 P1-2・P1-8・P1-12: 施設ごとに決める定義
  '年度の起算月',
  '売上の定義',
  'COMPを販売に数える',
] as const

const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'] as const

/** "金,土" / "金・土" / "金土" → [5, 6]。読めない文字があれば null */
export function parseWeekdays(text: string): number[] | null {
  // 「金曜日」の「曜日」を先に外す（「日」は日曜なので文字ごとには消さない）
  const chars = text.replace(/曜日?/g, '').replace(/[\s,、・/]/g, '').split('')
  if (chars.length === 0) return null
  const days = chars.map((c) => WEEKDAY_LABELS.indexOf(c as (typeof WEEKDAY_LABELS)[number]))
  if (days.some((d) => d < 0) || new Set(days).size !== days.length) return null
  return days.sort((a, b) => a - b)
}

// ======================================
// テンプレートの出力
// ======================================

export async function buildSetupWorkbookService(hotelId: string): Promise<{ buffer: Buffer; hotelName: string }> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const now = new Date()
  const [roomTypes, priceRanks, competitors, budgets, salesChannels, strategy] = await Promise.all([
    prisma.roomType.findMany({ where: { hotelId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] }),
    prisma.priceRank.findMany({ where: { hotelId, isActive: true }, orderBy: { rank: 'asc' } }),
    prisma.competitor.findMany({ where: { hotelId, isActive: true }, orderBy: { name: 'asc' } }),
    prisma.monthlyBudget.findMany({
      where: { hotelId, year: { gte: now.getUTCFullYear() } },
      orderBy: [{ year: 'asc' }, { month: 'asc' }],
    }),
    prisma.salesChannel.findMany({ where: { hotelId }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] }),
    getStrategyService(hotelId),
  ])

  const wb = new ExcelJS.Workbook()
  const guide = wb.addWorksheet(SHEETS.guide)
  guide.getColumn(1).width = 100
  ;[
    `${hotel.name} の初期設定シート`,
    '',
    '・各シートの2行目以降に入力してください。1行目（見出し）は変更しないでください',
    '・入力済みの行は現在の設定です。書き換えて取り込むと、その内容に更新されます',
    '・行を削除しても設定は消えません。削除は設定タブから行ってください',
    `・ホテルタイプは「${Object.keys(HOTEL_TYPE_BY_LABEL).join('」「')}」のいずれか`,
    '・都道府県コードは01〜47（例: 東京都=13）、市区町村コードは全国地方公共団体コードの6桁（任意）',
    '・部屋タイプの室数の合計は総客室数と一致させてください',
    `・料金ランクは1〜${MAX_PRICE_RANKS}、競合は最大${MAX_COMPETITORS}社`,
    '・予算の稼働率は % で入力してください（例: 85.5）',
    `・売上の定義は「${Object.keys(REVENUE_BASIS_BY_LABEL).join('」「')}」のいずれか。COMPを販売に数えるは「する」「しない」`,
    '・販売チャネルのコードは予約明細のチャネルの値（例: 楽天トラベル）。手数料率は % で入力してください（例: 10）',
    '・価格戦略の重み（稼働率・ADR・競合）は3つとも入れて合計100%に。空欄の項目は今の値のまま。推奨ランクの下限・上限・1回に動かせるランク数は「なし」で制限なし',
  ].forEach((text) => guide.addRow([text]))

  // This identifies the original export, not the user's authorization.
  guide.addRow(['・確定分のみで取り込む場合、空欄は変更せず、料金ランクと価格戦略は保留します。'])
  guide.getColumn(2).hidden = true
  guide.getCell('B1').value = JSON.stringify([hotel.tenantId, hotel.id])

  const basic = wb.addWorksheet(SHEETS.basic)
  basic.columns = [
    { header: '項目', width: 20 },
    { header: '値', width: 40 },
  ]
  const basicValues: Record<(typeof BASIC_ROWS)[number], string | number> = {
    ホテル名: hotel.name,
    総客室数: hotel.totalRooms,
    ホテルタイプ: hotel.hotelType ? LABEL_BY_HOTEL_TYPE[hotel.hotelType] : '',
    都道府県コード: hotel.prefectureCode ?? '',
    市区町村コード: hotel.municipalityCode ?? '',
    観光エリア: hotel.marketArea ?? '',
    開業日: hotel.openedOn ? hotel.openedOn.toISOString().slice(0, 10) : '',
    '販売開始（何日前）': hotel.saleOpenDaysBefore ?? '',
    '週末（曜日）': (Array.isArray(hotel.weekendDays) ? (hotel.weekendDays as number[]) : []).map((d) => WEEKDAY_LABELS[d]).join('・'),
    気象庁の予報区コード: hotel.weatherAreaCode ?? '',
    年度の起算月: hotel.fiscalYearStartMonth,
    売上の定義: LABEL_BY_REVENUE_BASIS[hotel.revenueBasis],
    COMPを販売に数える: hotel.compCountsAsSold ? 'する' : 'しない',
  }
  BASIC_ROWS.forEach((key) => basic.addRow([key, basicValues[key]]))

  const rt = wb.addWorksheet(SHEETS.roomTypes)
  rt.columns = ['コード', '名称', '定員', '室数'].map((header) => ({ header, width: 16 }))
  roomTypes.forEach((r) => rt.addRow([r.code, r.name, r.capacity, r.count]))

  const pr = wb.addWorksheet(SHEETS.priceRanks)
  pr.columns = ['ランク', 'ラベル', '1名料金', '2名料金', '3名料金', '4名料金'].map((header) => ({ header, width: 12 }))
  priceRanks.forEach((r) => pr.addRow([r.rank, r.label, r.price1P, r.price2P, r.price3P, r.price4P]))

  const cp = wb.addWorksheet(SHEETS.competitors)
  cp.columns = [
    { header: '競合ホテル名', width: 24 },
    { header: 'カテゴリ', width: 12 },
    { header: '住所', width: 30 },
    ...OTA_COLUMNS.map(([, label]) => ({ header: `${label} URL`, width: 30 })),
  ]
  competitors.forEach((c) => {
    const urls = (c.otaUrls ?? {}) as Record<string, string | null>
    cp.addRow([c.name, c.category, c.address, ...OTA_COLUMNS.map(([key]) => urls[key] ?? null)])
  })

  const bg = wb.addWorksheet(SHEETS.budgets)
  bg.columns = ['年', '月', '売上予算', '販売室数予算', 'ADR予算', '稼働率予算(%)'].map((header) => ({ header, width: 14 }))
  budgets.forEach((b) =>
    bg.addRow([
      b.year,
      b.month,
      b.budgetRevenue,
      b.budgetRooms,
      b.budgetAdr,
      b.budgetOccupancy == null ? null : Math.round(b.budgetOccupancy * 1000) / 10,
    ])
  )

  const sc = wb.addWorksheet(SHEETS.salesChannels)
  sc.columns = [
    { header: 'コード', width: 20 },
    { header: '表示名', width: 20 },
    { header: '区分', width: 14 },
    { header: '手数料率(%)', width: 12 },
  ]
  salesChannels.forEach((c) =>
    sc.addRow([c.code, c.name, c.category, c.commissionRate == null ? null : Math.round(c.commissionRate * 10000) / 100])
  )

  const st = wb.addWorksheet(SHEETS.strategy)
  st.columns = [
    { header: '項目', width: 24 },
    { header: '値', width: 16 },
    // 書き出したときの値（隠し列）。取り込みでは「値」をこれから変えた項目だけを反映し、
    // 書き出した後に画面で変えた項目を、古いシートの値で戻さない
    { header: '書き出したときの値', width: 16, hidden: true },
  ]
  const none = (v: number | null) => (v == null ? 'なし' : v)
  const strategyValues: Record<(typeof STRATEGY_ROWS)[number], string | number> = {
    '稼働率重視（%）': strategy.weightOccupancy,
    'ADR重視（%）': strategy.weightAdr,
    '競合追従度（%）': strategy.weightCompetitor,
    競合と比べる人数: strategy.competitorOccupancy ?? '',
    '競合との価格差（%）': strategy.competitorOffsetPct,
    推奨ランクの下限: none(strategy.minRank),
    推奨ランクの上限: none(strategy.maxRank),
    '1回に動かせるランク数': none(strategy.maxDailyRankChange),
    据え置くランク差: strategy.hysteresisRanks,
    日のタイプで重みを寄せる: strategy.dayModelAdjust ? 'する' : 'しない',
    価格弾力性: strategy.priceElasticity,
  }
  STRATEGY_ROWS.forEach((key) => st.addRow([key, strategyValues[key], strategyValues[key]]))

  for (const sheet of [basic, rt, pr, cp, bg, sc, st]) sheet.getRow(1).font = { bold: true }

  const buffer = Buffer.from(await wb.xlsx.writeBuffer())
  return { buffer, hotelName: hotel.name }
}

// ======================================
// 取り込み
// ======================================

type FieldError = { field: string; message: string }

/** セルの値を文字列に（数式は計算結果、リッチテキストは連結、ハイパーリンクは表示文字列） */
export function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return ''
  if (typeof value === 'object') {
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue)
    if ('richText' in value) return value.richText.map((t) => t.text).join('')
    if ('text' in value) return String(value.text)
    if ('hyperlink' in value) return String(value.hyperlink)
    if (value instanceof Date) return value.toISOString().slice(0, 10)
  }
  return String(value).trim()
}

/** 数値に。空欄は null、数値でなければ NaN（桁区切りのカンマ・円記号は無視） */
export function cellNumber(value: ExcelJS.CellValue): number | null {
  const text = cellText(value).replace(/[,¥￥\s]/g, '')
  if (text === '') return null
  const n = Number(text)
  return Number.isFinite(n) ? n : NaN
}

function dataRows(sheet: ExcelJS.Worksheet | undefined): Array<{ rowNumber: number; cells: ExcelJS.CellValue[] }> {
  if (!sheet) return []
  const rows: Array<{ rowNumber: number; cells: ExcelJS.CellValue[] }> = []
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return
    // row.values は 1 始まり（[0] は常に空）
    const cells = (row.values as ExcelJS.CellValue[]).slice(1)
    if (cells.every((c) => cellText(c) === '')) return
    rows.push({ rowNumber, cells })
  })
  return rows
}

export interface SetupWorkbookContent {
  basic: {
    name?: string
    totalRooms?: number
    hotelType?: HotelType | null
    prefectureCode?: string | null
    municipalityCode?: string | null
    marketArea?: string | null
    openedOn?: Date | null
    saleOpenDaysBefore?: number | null
    weekendDays?: number[]
    weatherAreaCode?: string | null
    fiscalYearStartMonth?: number
    revenueBasis?: RevenueBasis
    compCountsAsSold?: boolean
  }
  roomTypes: Array<{ code: string; name: string; capacity: number; count: number }>
  priceRanks: Array<{ rank: number; label: string; price1P: number; price2P: number; price3P: number | null; price4P: number | null }>
  competitors: Array<{ name: string; category: string | null; address: string | null; otaUrls: Record<string, string | null> }>
  budgets: Array<{
    year: number
    month: number
    budgetRevenue: number | null
    budgetRooms: number | null
    budgetAdr: number | null
    budgetOccupancy: number | null
  }>
  salesChannels: Array<{ code: string; name: string; category: string | null; commissionRate: number | null }>
  /** 価格戦略。入っていた項目だけ（範囲の検証は取り込みで updateStrategySchema に通す） */
  strategy: Record<string, number | boolean | null>
}

/** ワークブックを読み、形式を検証する（純関数に近い。DB は見ない）。field は「シート名!行番号」 */
export function parseSetupWorkbook(wb: ExcelJS.Workbook): { content: SetupWorkbookContent; errors: FieldError[] } {
  const errors: FieldError[] = []
  const err = (sheet: string, row: number, message: string) => errors.push({ field: `${sheet}!${row}`, message })
  const isInt = (n: number | null): n is number => n !== null && Number.isInteger(n)
  const content: SetupWorkbookContent = {
    basic: {},
    roomTypes: [],
    priceRanks: [],
    competitors: [],
    budgets: [],
    salesChannels: [],
    strategy: {},
  }

  // 基本情報（項目, 値 の縦持ち）
  for (const { rowNumber, cells } of dataRows(wb.getWorksheet(SHEETS.basic))) {
    const key = cellText(cells[0])
    const raw = cells[1]
    const text = cellText(raw)
    switch (key) {
      case 'ホテル名':
        if (text === '' || text.length > 200) err(SHEETS.basic, rowNumber, 'ホテル名は1〜200文字で入力してください')
        else content.basic.name = text
        break
      case '総客室数': {
        const n = cellNumber(raw)
        if (!isInt(n) || n < 1) err(SHEETS.basic, rowNumber, '総客室数は1以上の整数で入力してください')
        else content.basic.totalRooms = n
        break
      }
      case 'ホテルタイプ':
        if (text === '') content.basic.hotelType = null
        else if (!HOTEL_TYPE_BY_LABEL[text]) err(SHEETS.basic, rowNumber, `ホテルタイプは「${Object.keys(HOTEL_TYPE_BY_LABEL).join('」「')}」のいずれかです`)
        else content.basic.hotelType = HOTEL_TYPE_BY_LABEL[text]
        break
      case '都道府県コード': {
        const code = text === '' ? '' : text.padStart(2, '0')
        if (code !== '' && !/^(0[1-9]|[1-3][0-9]|4[0-7])$/.test(code)) err(SHEETS.basic, rowNumber, '都道府県コードは01〜47で入力してください')
        else content.basic.prefectureCode = code || null
        break
      }
      case '市区町村コード': {
        const code = text === '' ? '' : text.padStart(6, '0')
        if (code !== '' && !/^(0[1-9]|[1-3][0-9]|4[0-7])\d{4}$/.test(code)) err(SHEETS.basic, rowNumber, '市区町村コードは全国地方公共団体コードの6桁で入力してください')
        else if (code !== '' && !hasValidMunicipalityCheckDigit(code)) err(SHEETS.basic, rowNumber, '市区町村コードの検査数字が正しくありません')
        else content.basic.municipalityCode = code || null
        break
      }
      case '観光エリア':
        if (text.length > 100) err(SHEETS.basic, rowNumber, '観光エリアは100文字以内で入力してください')
        else content.basic.marketArea = text || null
        break
      case '開業日': {
        // Excel の日付のセルは Date で来る（UTC 0時）。文字なら YYYY-MM-DD
        const iso = raw instanceof Date ? raw.toISOString().slice(0, 10) : text.replace(/\//g, '-')
        const date = new Date(`${iso}T00:00:00Z`)
        if (iso === '') content.basic.openedOn = null
        else if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) err(SHEETS.basic, rowNumber, '開業日は YYYY-MM-DD で入力してください')
        else content.basic.openedOn = date
        break
      }
      case '販売開始（何日前）': {
        const n = cellNumber(raw)
        if (n === null) content.basic.saleOpenDaysBefore = null
        else if (!isInt(n) || n < 1 || n > 540) err(SHEETS.basic, rowNumber, '販売開始は1〜540（日前）の整数で入力してください')
        else content.basic.saleOpenDaysBefore = n
        break
      }
      case '週末（曜日）': {
        if (text === '') break // 空欄は変えない（週末が無い設定にはしない）
        const days = parseWeekdays(text)
        if (!days) err(SHEETS.basic, rowNumber, '週末は「金・土」のように曜日で入力してください（重複なし）')
        else content.basic.weekendDays = days
        break
      }
      case '気象庁の予報区コード':
        if (text !== '' && !/^\d{6}$/.test(text)) err(SHEETS.basic, rowNumber, '気象庁の予報区コードは6桁の数字で入力してください（空欄なら市区町村・都道府県から決めます。離島は市区町村で分けます）')
        else content.basic.weatherAreaCode = text || null
        break
      case '年度の起算月': {
        const n = cellNumber(raw)
        if (n === null) break // 空欄は変えない
        if (!isInt(n) || n < 1 || n > 12) err(SHEETS.basic, rowNumber, '年度の起算月は1〜12の整数で入力してください')
        else content.basic.fiscalYearStartMonth = n
        break
      }
      case '売上の定義':
        if (text === '') break
        if (!REVENUE_BASIS_BY_LABEL[text]) err(SHEETS.basic, rowNumber, `売上の定義は「${Object.keys(REVENUE_BASIS_BY_LABEL).join('」「')}」のいずれかです`)
        else content.basic.revenueBasis = REVENUE_BASIS_BY_LABEL[text]
        break
      case 'COMPを販売に数える':
        if (text === '') break
        if (!(text in YES_NO)) err(SHEETS.basic, rowNumber, 'COMPを販売に数えるは「する」か「しない」です')
        else content.basic.compCountsAsSold = YES_NO[text]
        break
      default:
        err(SHEETS.basic, rowNumber, `項目「${key}」は取り込めません（${BASIC_ROWS.join('・')}）`)
    }
  }
  const { prefectureCode, municipalityCode } = content.basic
  if (prefectureCode && municipalityCode && !municipalityCode.startsWith(prefectureCode)) {
    errors.push({ field: `${SHEETS.basic}!市区町村コード`, message: '市区町村コードの先頭2桁が都道府県コードと一致しません' })
  }

  // 部屋タイプ（コード, 名称, 定員, 室数）
  const seenCodes = new Map<string, number>()
  for (const { rowNumber, cells } of dataRows(wb.getWorksheet(SHEETS.roomTypes))) {
    const code = cellText(cells[0]).toUpperCase()
    const name = cellText(cells[1])
    const capacity = cellNumber(cells[2])
    const count = cellNumber(cells[3])
    const problems: string[] = []
    if (!/^[A-Z0-9_-]{1,30}$/.test(code)) problems.push('コードは英数字・ハイフン・アンダースコアの30文字以内')
    if (name === '' || name.length > 100) problems.push('名称は1〜100文字')
    if (!isInt(capacity) || capacity < 1 || capacity > 20) problems.push('定員は1〜20の整数')
    if (!isInt(count) || count < 1) problems.push('室数は1以上の整数')
    const first = seenCodes.get(code)
    if (first !== undefined) problems.push(`コード ${code} が ${first} 行目と重複しています`)
    else seenCodes.set(code, rowNumber)
    if (problems.length > 0) err(SHEETS.roomTypes, rowNumber, problems.join('／'))
    else content.roomTypes.push({ code, name, capacity: capacity!, count: count! })
  }

  // 料金ランク（ランク, ラベル, 1〜4名料金）
  const seenRanks = new Map<number, number>()
  for (const { rowNumber, cells } of dataRows(wb.getWorksheet(SHEETS.priceRanks))) {
    const rank = cellNumber(cells[0])
    const label = cellText(cells[1])
    const prices = [2, 3, 4, 5].map((i) => cellNumber(cells[i]))
    const problems: string[] = []
    if (!isInt(rank) || rank < 1 || rank > MAX_PRICE_RANKS) problems.push(`ランクは1〜${MAX_PRICE_RANKS}の整数`)
    if (label === '' || label.length > 10) problems.push('ラベルは1〜10文字')
    if (!isInt(prices[0]) || prices[0] < 0) problems.push('1名料金は0以上の整数（必須）')
    if (!isInt(prices[1]) || prices[1] < 0) problems.push('2名料金は0以上の整数（必須）')
    if (prices.slice(2).some((p) => p !== null && (!isInt(p) || p < 0))) problems.push('3名・4名料金は0以上の整数（空欄は未設定）')
    if (isInt(rank)) {
      const first = seenRanks.get(rank)
      if (first !== undefined) problems.push(`ランク ${rank} が ${first} 行目と重複しています`)
      else seenRanks.set(rank, rowNumber)
    }
    if (problems.length > 0) err(SHEETS.priceRanks, rowNumber, problems.join('／'))
    else content.priceRanks.push({ rank: rank!, label, price1P: prices[0]!, price2P: prices[1]!, price3P: prices[2], price4P: prices[3] })
  }

  // 競合（競合ホテル名, カテゴリ, 住所, 各 URL）
  const seenNames = new Map<string, number>()
  for (const { rowNumber, cells } of dataRows(wb.getWorksheet(SHEETS.competitors))) {
    const name = cellText(cells[0])
    const category = cellText(cells[1])
    const address = cellText(cells[2])
    const problems: string[] = []
    if (name === '' || name.length > 200) problems.push('競合ホテル名は1〜200文字')
    if (category.length > 50) problems.push('カテゴリは50文字以内')
    if (address.length > 500) problems.push('住所は500文字以内')
    const otaUrls: Record<string, string | null> = {}
    OTA_COLUMNS.forEach(([key, label], i) => {
      const url = cellText(cells[3 + i])
      if (url !== '' && (!/^https?:\/\/\S+$/.test(url) || url.length > 500)) problems.push(`${label} の URL が不正です`)
      otaUrls[key] = url || null
    })
    const first = seenNames.get(name)
    if (first !== undefined) problems.push(`「${name}」が ${first} 行目と重複しています`)
    else seenNames.set(name, rowNumber)
    if (problems.length > 0) err(SHEETS.competitors, rowNumber, problems.join('／'))
    else content.competitors.push({ name, category: category || null, address: address || null, otaUrls })
  }

  // 予算（年, 月, 売上, 室数, ADR, 稼働率%）
  const seenMonths = new Map<string, number>()
  for (const { rowNumber, cells } of dataRows(wb.getWorksheet(SHEETS.budgets))) {
    const [year, month, revenue, rooms, adr, occupancyPct] = [0, 1, 2, 3, 4, 5].map((i) => cellNumber(cells[i]))
    const problems: string[] = []
    if (!isInt(year) || year < 2020 || year > 2100) problems.push('年は2020〜2100')
    if (!isInt(month) || month < 1 || month > 12) problems.push('月は1〜12')
    if ([revenue, adr].some((v) => v !== null && (Number.isNaN(v) || v < 0))) problems.push('売上・ADRは0以上の数値')
    if (rooms !== null && (!isInt(rooms) || rooms < 0)) problems.push('販売室数は0以上の整数')
    if (occupancyPct !== null && (Number.isNaN(occupancyPct) || occupancyPct < 0 || occupancyPct > 100)) problems.push('稼働率は0〜100（%）')
    const key = `${year}-${month}`
    const first = seenMonths.get(key)
    if (first !== undefined) problems.push(`${year}年${month}月が ${first} 行目と重複しています`)
    else seenMonths.set(key, rowNumber)
    if (problems.length > 0) err(SHEETS.budgets, rowNumber, problems.join('／'))
    else
      content.budgets.push({
        year: year!,
        month: month!,
        budgetRevenue: revenue,
        budgetRooms: rooms,
        budgetAdr: adr,
        budgetOccupancy: occupancyPct === null ? null : Math.round(occupancyPct * 10) / 1000,
      })
  }

  // 販売チャネル（コード, 表示名, 区分, 手数料率%）
  const seenChannels = new Map<string, number>()
  for (const { rowNumber, cells } of dataRows(wb.getWorksheet(SHEETS.salesChannels))) {
    const code = cellText(cells[0])
    const name = cellText(cells[1])
    const category = cellText(cells[2])
    const ratePct = cellNumber(cells[3])
    const problems: string[] = []
    if (code === '' || code.length > 100) problems.push('コード（予約明細のチャネルの値）は1〜100文字')
    if (name === '' || name.length > 100) problems.push('表示名は1〜100文字')
    if (category.length > 50) problems.push('区分は50文字以内')
    if (ratePct !== null && (Number.isNaN(ratePct) || ratePct < 0 || ratePct > 100)) problems.push('手数料率は0〜100（%）')
    // 予約明細のチャネルは大文字・小文字を区別せずに引く（channelLookup）ので、重複も同じく見る
    const first = seenChannels.get(code.toLowerCase())
    if (first !== undefined) problems.push(`コード「${code}」が ${first} 行目と重複しています`)
    else seenChannels.set(code.toLowerCase(), rowNumber)
    if (problems.length > 0) err(SHEETS.salesChannels, rowNumber, problems.join('／'))
    else
      content.salesChannels.push({
        code,
        name,
        category: category || null,
        commissionRate: ratePct === null ? null : Math.round(ratePct * 100) / 10000,
      })
  }

  // 価格戦略（項目, 値 の縦持ち）
  const strategyKeys: Record<(typeof STRATEGY_ROWS)[number], string> = {
    '稼働率重視（%）': 'weightOccupancy',
    'ADR重視（%）': 'weightAdr',
    '競合追従度（%）': 'weightCompetitor',
    競合と比べる人数: 'competitorOccupancy',
    '競合との価格差（%）': 'competitorOffsetPct',
    推奨ランクの下限: 'minRank',
    推奨ランクの上限: 'maxRank',
    '1回に動かせるランク数': 'maxDailyRankChange',
    据え置くランク差: 'hysteresisRanks',
    日のタイプで重みを寄せる: 'dayModelAdjust',
    価格弾力性: 'priceElasticity',
  }
  const nullable = new Set(['competitorOccupancy', 'minRank', 'maxRank', 'maxDailyRankChange'])
  /** 当社が書き出したシートで、書き出したときから値を変えていない項目 */
  const unchangedSinceExport = new Set<string>()
  for (const { rowNumber, cells } of dataRows(wb.getWorksheet(SHEETS.strategy))) {
    const label = cellText(cells[0])
    const raw = cells[1]
    const text = cellText(raw)
    const key = strategyKeys[label as (typeof STRATEGY_ROWS)[number]]
    if (!key) {
      err(SHEETS.strategy, rowNumber, `項目「${label}」は取り込めません（${STRATEGY_ROWS.join('・')}）`)
      continue
    }
    const exported = cells[2]
    if (exported != null && cellText(exported) === text) unchangedSinceExport.add(key)
    if (key === 'dayModelAdjust') {
      if (text === '') continue
      if (!(text in YES_NO)) err(SHEETS.strategy, rowNumber, `${label}は「する」か「しない」です`)
      else content.strategy[key] = YES_NO[text]
      continue
    }
    if (text === '') {
      // 競合と比べる人数の空欄は「ホテルタイプから決める」。ほかの空欄は変えない
      if (key === 'competitorOccupancy') content.strategy[key] = null
      continue
    }
    if (text === 'なし' && nullable.has(key)) {
      content.strategy[key] = null
      continue
    }
    const n = cellNumber(raw)
    if (n === null || Number.isNaN(n)) err(SHEETS.strategy, rowNumber, `${label}は数値で入力してください`)
    else content.strategy[key] = n
  }
  // 書き出したときから変えていない項目は取り込まない（書き出した後に画面で変えた値を、古いシートの値で戻さない）。
  // ただし重みは3つ揃えて合計100%で検証するので、1つでも変えていれば3つとも取り込む
  const weightKeys = ['weightOccupancy', 'weightAdr', 'weightCompetitor']
  const weightsEdited = weightKeys.some((k) => k in content.strategy && !unchangedSinceExport.has(k))
  for (const key of unchangedSinceExport) {
    if (weightsEdited && weightKeys.includes(key)) continue
    delete content.strategy[key]
  }

  return { content, errors }
}

type Counts = { created: number; updated: number }

// In staged onboarding, a missing required cell defers that row. Invalid values
// in included rows still stop the entire transaction. Never publish a partial ladder.
function preparePartial(wb: ExcelJS.Workbook) {
  const deferred: string[] = []
  const required: Array<[string, number]> = [
    [SHEETS.basic, 2], [SHEETS.roomTypes, 4], [SHEETS.competitors, 1],
    [SHEETS.salesChannels, 2], [SHEETS.budgets, 2],
  ]
  for (const name of [SHEETS.priceRanks, SHEETS.strategy]) {
    const sheet = wb.getWorksheet(name)
    if (sheet) wb.removeWorksheet(sheet.id)
    deferred.push(name + '（全体）')
  }
  for (const [name, count] of required) {
    const sheet = wb.getWorksheet(name)
    if (!sheet) continue
    for (const { rowNumber, cells } of dataRows(sheet)) {
      const missing = Array.from({length: count}, (_, i) => i).some(i => !cellText(cells[i]))
      const emptyBudget = name === SHEETS.budgets && ![2,3,4,5].some(i => cellText(cells[i]))
      if (missing || emptyBudget) {
        if (name !== SHEETS.basic || !cellText(cells[0])) deferred.push(name + ' ' + rowNumber + '行目')
        sheet.getRow(rowNumber).values = []
      }
    }
  }
  return deferred
}

function duplicateActiveCompetitorNames(competitors: Array<{ name: string; isActive: boolean }>): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const competitor of competitors) {
    if (!competitor.isActive) continue
    if (seen.has(competitor.name)) duplicates.add(competitor.name)
    seen.add(competitor.name)
  }
  return [...duplicates]
}

function duplicateCompetitorNamesError(names: string[]): FieldError {
  return {
    field: `${SHEETS.competitors}!全体`,
    message: `競合ホテル「${names.join('・')}」が同じ名前で複数登録されています。設定タブで名前を変えてください`,
  }
}

/** 同じ名前に有効・削除済みの両方があるときは、画面に見えている有効な行を更新する */
function competitorByNamePreferringActive<T extends { id: string; name: string; isActive: boolean }>(competitors: T[]): Map<string, T> {
  const byName = new Map<string, T>()
  for (const competitor of competitors) {
    const existing = byName.get(competitor.name)
    if (!existing || (competitor.isActive && !existing.isActive)) byName.set(competitor.name, competitor)
  }
  return byName
}

export interface SetupImportResult {
  deferred?: string[]
  dryRun: boolean
  tenantId: string
  basicUpdated: boolean
  roomTypes: Counts
  priceRanks: Counts
  competitors: Counts
  budgets: Counts
  salesChannels: Counts
  /** 価格戦略のシートに今と違う値があり、更新するか */
  strategyUpdated: boolean
  /** 価格戦略の変えた項目の前後（監査ログ用。API の応答には出さない） */
  strategyChange?: { before: Record<string, unknown>; after: StrategyUpdate } | null
}

export async function importSetupWorkbookService(input: {
  hotelId: string
  fileBase64: string
  partial?: boolean
  dryRun?: boolean
  /** 価格戦略の更新者（監査・画面の「最終更新」） */
  userId?: string
}): Promise<SetupImportResult> {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const wb = new ExcelJS.Workbook()
  const file = Buffer.from(input.fileBase64, 'base64')
  await assertSetupWorkbookZipWithinLimits(file)
  try {
    // 結合セル・入力規則・列幅も、範囲を1つずつ展開するので読み飛ばす（取り込みでは使わない）
    await wb.xlsx.load(file as unknown as ArrayBuffer, { ignoreNodes: ['mergeCells', 'dataValidations', 'cols'] })
  } catch {
    throw invalidWorkbookError()
  }
  // 行番号は1から順に走査するので、Excel に無い行番号（最大 1,048,576 行）を書いたファイルは走査の前に断る
  if (wb.worksheets.some((sheet) => sheet.rowCount > 1_048_576)) throw invalidWorkbookError()
  const origin = wb.getWorksheet(SHEETS.guide)?.getCell('B1').value
  if (origin !== JSON.stringify([hotel.tenantId, hotel.id])) {
    throw new BadRequestError('出力元の施設が一致しないか、旧形式です。対象施設でシートを再出力してください')
  }
  if (!input.partial && wb.getWorksheet(SHEETS.guide)?.getCell('B2').value === 'partial-only') {
    throw new BadRequestError('このシートは「確定分のみ」で取り込んでください')
  }
  const deferred = input.partial ? preparePartial(wb) : undefined
  const { content, errors } = parseSetupWorkbook(wb)
  if (input.partial && content.basic.name && content.basic.name !== hotel.name) {
    throw new BadRequestError('確定分のみの取り込みでは施設名を変更できません')
  }
  if (input.partial && (content.basic.prefectureCode || content.basic.municipalityCode)) {
    const pref = content.basic.prefectureCode ?? hotel.prefectureCode
    const city = content.basic.municipalityCode ?? hotel.municipalityCode
    if (pref && city && !city.startsWith(pref)) throw new BadRequestError('登録済みの都道府県と市区町村が一致しません')
  }

  // 行を省いたシートでも、保存後の都道府県コードと市区町村コードが食い違わないように既存値とマージして確かめる。
  // 両方の行がある場合は parseSetupWorkbook が同じ組み合わせを検証済みなので、ここでは片方が無い場合だけ足す
  const touchesLocation = content.basic.prefectureCode !== undefined || content.basic.municipalityCode !== undefined
  const needsMergedLocationCheck = touchesLocation && (content.basic.prefectureCode === undefined || content.basic.municipalityCode === undefined)
  if (needsMergedLocationCheck) {
    const prefectureCode = content.basic.prefectureCode === undefined ? hotel.prefectureCode : content.basic.prefectureCode
    const municipalityCode = content.basic.municipalityCode === undefined ? hotel.municipalityCode : content.basic.municipalityCode
    if (prefectureCode && municipalityCode && !municipalityCode.startsWith(prefectureCode)) {
      errors.push({ field: `${SHEETS.basic}!市区町村コード`, message: '市区町村コードの先頭2桁が都道府県コードと一致しません' })
    }
  }

  const [roomTypes, priceRanks, competitors, budgets, salesChannels, currentStrategy] = await Promise.all([
    prisma.roomType.findMany({ where: { hotelId: hotel.id }, select: { code: true, isActive: true } }),
    prisma.priceRank.findMany({ where: { hotelId: hotel.id }, select: { rank: true, isActive: true } }),
    prisma.competitor.findMany({ where: { hotelId: hotel.id }, select: { id: true, name: true, isActive: true, otaUrls: true } }),
    prisma.monthlyBudget.findMany({ where: { hotelId: hotel.id }, select: { year: true, month: true } }),
    prisma.salesChannel.findMany({ where: { hotelId: hotel.id, tenantId: hotel.tenantId }, select: { id: true, code: true, name: true } }),
    getStrategyService(hotel.id),
  ])

  // 価格戦略は画面の保存と同じ検証（重みは3つ揃えて合計100%、範囲、下限 ≦ 上限）に通す
  const strategyLabel: Record<string, string> = {
    weightOccupancy: '稼働率重視（%）',
    weightAdr: 'ADR重視（%）',
    weightCompetitor: '競合追従度（%）',
    competitorOccupancy: '競合と比べる人数',
    competitorOffsetPct: '競合との価格差（%）',
    minRank: '推奨ランクの下限',
    maxRank: '推奨ランクの上限',
    maxDailyRankChange: '1回に動かせるランク数',
    hysteresisRanks: '据え置くランク差',
    dayModelAdjust: '日のタイプで重みを寄せる',
    priceElasticity: '価格弾力性',
  }
  let strategy: StrategyUpdate = {}
  if (Object.keys(content.strategy).length > 0) {
    const parsed = updateStrategySchema.safeParse({ hotelId: hotel.id, ...content.strategy })
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? '')
        errors.push({ field: `${SHEETS.strategy}!${strategyLabel[key] ?? '全体'}`, message: issue.message })
      }
    } else {
      const { hotelId: _hotelId, ...rest } = parsed.data
      // 今の値と違う項目だけを書く（同じ値を書いて「最終更新」を動かさない）
      const current = currentStrategy as unknown as Record<string, unknown>
      strategy = Object.fromEntries(
        Object.entries(rest).filter(([key, value]) => value !== undefined && current[key] !== value)
      ) as StrategyUpdate
      const minRank = strategy.minRank !== undefined ? strategy.minRank : currentStrategy.minRank
      const maxRank = strategy.maxRank !== undefined ? strategy.maxRank : currentStrategy.maxRank
      if (minRank != null && maxRank != null && minRank > maxRank) {
        errors.push({ field: `${SHEETS.strategy}!推奨ランクの下限`, message: '推奨ランクの下限は上限以下にしてください' })
      }
    }
  }

  if (input.partial) {
    const inactiveRooms = new Set(roomTypes.filter(r => !r.isActive).map(r => r.code))
    const inactiveNames = new Set(competitors.filter(c => !c.isActive && !competitors.some(active => active.isActive && active.name === c.name)).map(c => c.name))
    content.roomTypes = content.roomTypes.filter(r => {
      if (!inactiveRooms.has(r.code)) return true
      deferred?.push('停止中の部屋タイプ ' + r.code)
      return false
    })
    content.competitors = content.competitors.filter(c => {
      if (!inactiveNames.has(c.name)) return true
      deferred?.push('停止中の競合 ' + c.name)
      return false
    })
  }
  // 取込で停止・削除を解除しない。通常取込は該当行を明示して中止する。
  const inactiveRoomCodes = new Set(roomTypes.filter((r) => !r.isActive).map((r) => r.code))
  for (const r of content.roomTypes) {
    if (inactiveRoomCodes.has(r.code)) errors.push({ field: SHEETS.roomTypes, message: r.code + ' は停止中または削除済みです。部屋タイプ設定を確認してください' })
  }
  const inactiveRanks = new Set(priceRanks.filter((r) => !r.isActive).map((r) => r.rank))
  for (const r of content.priceRanks) {
    if (inactiveRanks.has(r.rank)) errors.push({ field: SHEETS.priceRanks, message: `ランク${r.rank} は停止中または削除済みです。料金ランク設定を確認してください` })
  }
  const inactiveNames = new Set(competitors.filter(c => !c.isActive && !competitors.some(active => active.isActive && active.name === c.name)).map(c => c.name))
  for (const c of content.competitors) {
    if (inactiveNames.has(c.name)) errors.push({ field: SHEETS.competitors, message: c.name + ' は収集停止中または削除済みです。競合設定を確認してください' })
  }
  // 競合は名前を取り込みのキーに使う。同じ名前が複数あると、どれを更新するか決められず、
  // 上限の件数も実際の行数より少なく見えてしまう
  const duplicateNames = content.competitors.length > 0 ? duplicateActiveCompetitorNames(competitors) : []
  if (duplicateNames.length > 0) errors.push(duplicateCompetitorNamesError(duplicateNames))

  // 競合の上限（F-SET-03）は、取り込み後に有効になる件数で判定する
  const activeNames = new Set(competitors.filter((c) => c.isActive).map((c) => c.name))
  const afterImport = new Set([...activeNames, ...content.competitors.map((c) => c.name)])
  if (afterImport.size > MAX_COMPETITORS) {
    errors.push({
      field: `${SHEETS.competitors}!全体`,
      message: `取り込むと競合が ${afterImport.size} 社になります（最大${MAX_COMPETITORS}社）。不要な競合を設定タブで削除してください`,
    })
  }
  if (errors.length > 0) {
    throw new BadRequestError('取り込めない箇所があります。何も取り込んでいません', errors)
  }

  const count = <T>(items: T[], exists: (item: T) => boolean): Counts => {
    const updated = items.filter(exists).length
    return { created: items.length - updated, updated }
  }
  const roomCodes = new Set(roomTypes.map((r) => r.code))
  const rankSet = new Set(priceRanks.map((r) => r.rank))
  const competitorByName = competitorByNamePreferringActive(competitors)
  const budgetKeys = new Set(budgets.map((b) => `${b.year}-${b.month}`))
  // 予約明細のチャネルは大文字・小文字を区別せずに引くので、既存の行も同じく突き合わせる
  const channelByCode = new Map(salesChannels.map((c) => [c.code.toLowerCase(), c]))

  const result: SetupImportResult = {
    ...(deferred ? { deferred } : {}),
    dryRun: Boolean(input.dryRun),
    tenantId: hotel.tenantId,
    basicUpdated: Object.keys(content.basic).length > 0,
    roomTypes: count(content.roomTypes, (r) => roomCodes.has(r.code)),
    priceRanks: count(content.priceRanks, (r) => rankSet.has(r.rank)),
    competitors: count(content.competitors, (c) => competitorByName.has(c.name)),
    budgets: count(content.budgets, (b) => budgetKeys.has(`${b.year}-${b.month}`)),
    salesChannels: count(content.salesChannels, (c) => channelByCode.has(c.code.toLowerCase())),
    strategyUpdated: Object.keys(strategy).length > 0,
  }
  // 監査ログに残す価格戦略の変更（画面の保存 PUT /pricing/strategy と同じく、変えた項目の前後の値）
  let strategyChange = result.strategyUpdated
    ? {
        before: Object.fromEntries(Object.keys(strategy).map((k) => [k, (currentStrategy as unknown as Record<string, unknown>)[k]])),
        after: strategy,
      }
    : null
  // 手動編集と同じく、実績の照合に使う旧表示名を一括取込で失わない。
  const checkAliases = (db: Prisma.TransactionClient | typeof prisma, channels: typeof channelByCode) => {
    const removed = content.salesChannels.flatMap(c => {
      const old = channels.get(c.code.toLowerCase())
      return old && old.name !== old.code && old.name !== c.name ? [old.name] : []
    })
    return requireUnusedKeys(db, { tenantId: hotel.tenantId, hotelId: hotel.id }, removed)
  }
  await checkAliases(prisma, channelByCode)
  if (input.dryRun) return { ...result, strategyChange }

  const keepBlanks = <T extends object>(values: T): Partial<T> =>
    input.partial ? Object.fromEntries(Object.entries(values).filter(([, value]) => value != null)) as Partial<T> : values
  const tenantId = hotel.tenantId
  const hotelId = hotel.id
  const committedCounts = await prisma.$transaction(
    async (tx) => {
      // 手動登録と同じ鍵で直列化し、取り込み前に確認した設定が書き込みまでに変わらないようにする
      if (content.roomTypes.length > 0) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${hotelId}))`
      }
      if (content.priceRanks.length > 0) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('price-rank-create'), hashtext(${hotelId}))`
      }
      if (content.competitors.length > 0) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('competitor-create'), hashtext(${hotelId}))`
      }
      if (content.salesChannels.length > 0) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sales-channel-write'), hashtext(${hotelId}))`
      }
      if (content.budgets.length > 0) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('budget-write'), hashtext(${hotelId}))`
      }

      // 基本情報を書くときは、関連設定の advisory lock を取ってから画面の更新と同じホテル行ロックを取る。
      // 逆順だと、行ロックを持ったまま advisory lock を待つ間に子テーブルへの手動登録が外部キー確認で止まりデッドロックになる
      if (result.basicUpdated) {
        const rows = await tx.$queryRaw<Array<{ prefectureCode: string | null; municipalityCode: string | null }>>`
          SELECT "prefectureCode", "municipalityCode" FROM "Hotel" WHERE "id" = ${hotelId} AND "isActive" = true FOR UPDATE
        `
        const lockedHotel = rows[0]
        if (!lockedHotel) throw new NotFoundError('ホテル')
        const prefectureCode = content.basic.prefectureCode === undefined ? lockedHotel.prefectureCode : content.basic.prefectureCode
        const municipalityCode = content.basic.municipalityCode === undefined ? lockedHotel.municipalityCode : content.basic.municipalityCode
        if (prefectureCode && municipalityCode && !municipalityCode.startsWith(prefectureCode)) {
          throw new ConflictError('他の操作で地域コードが更新されました。最新の内容を確認してからやり直してください')
        }
      }

      const [lockedRoomTypes, lockedPriceRanks, lockedCompetitors, lockedSalesChannels, lockedBudgets] = await Promise.all([
        content.roomTypes.length > 0 ? tx.roomType.findMany({ where: { hotelId }, select: { code: true, isActive: true } }) : [],
        content.priceRanks.length > 0 ? tx.priceRank.findMany({ where: { hotelId }, select: { rank: true, isActive: true } }) : [],
        content.competitors.length > 0
          ? tx.competitor.findMany({ where: { hotelId }, select: { id: true, name: true, isActive: true, otaUrls: true } })
          : [],
        content.salesChannels.length > 0 ? tx.salesChannel.findMany({ where: { hotelId, tenantId }, select: { id: true, code: true, name: true } }) : [],
        content.budgets.length > 0 ? tx.monthlyBudget.findMany({ where: { hotelId }, select: { year: true, month: true } }) : [],
      ])
      if (content.competitors.length > 0) {
        const lockedDuplicateNames = duplicateActiveCompetitorNames(lockedCompetitors)
        if (lockedDuplicateNames.length > 0) {
          throw new BadRequestError('取り込めない箇所があります。何も取り込んでいません', [duplicateCompetitorNamesError(lockedDuplicateNames)])
        }
        const lockedActiveNames = new Set(lockedCompetitors.filter((c) => c.isActive).map((c) => c.name))
        const lockedAfterImport = new Set([...lockedActiveNames, ...content.competitors.map((c) => c.name)])
        if (lockedAfterImport.size > MAX_COMPETITORS) {
          throw new BadRequestError('取り込めない箇所があります。何も取り込んでいません', [
            {
              field: `${SHEETS.competitors}!全体`,
              message: `取り込むと競合が ${lockedAfterImport.size} 社になります（最大${MAX_COMPETITORS}社）。不要な競合を設定タブで削除してください`,
            },
          ])
        }
      }
      const lockedRoomCodes = new Set(lockedRoomTypes.map((r) => r.code))
      const lockedRankSet = new Set(lockedPriceRanks.map((r) => r.rank))
      const lockedCompetitorByName = competitorByNamePreferringActive(lockedCompetitors)
      const lockedChannelByCode = new Map(lockedSalesChannels.map((c) => [c.code.toLowerCase(), c]))
      const lockedBudgetKeys = new Set(lockedBudgets.map((b) => `${b.year}-${b.month}`))
      if (content.roomTypes.some((r) => lockedRoomTypes.some((locked) => locked.code === r.code && !locked.isActive))) {
        throw new ConflictError('部屋タイプの停止状態が変わりました。設定を再確認してください')
      }
      if (content.priceRanks.some((r) => lockedPriceRanks.some((locked) => locked.rank === r.rank && !locked.isActive))) {
        throw new ConflictError('料金ランクの停止状態が変わりました。設定を再確認してください')
      }
      // 取り込み前には無かった行が直列化後に現れたときは、手動登録をシートの値で上書きせず競合として止める
      if (content.roomTypes.some((r) => !roomCodes.has(r.code) && lockedRoomCodes.has(r.code))) {
        throw new ConflictError('ほかの操作で同じ部屋タイプが登録されました。画面を読み込み直してからやり直してください')
      }
      if (content.priceRanks.some((r) => !rankSet.has(r.rank) && lockedRankSet.has(r.rank))) {
        throw new ConflictError('ほかの操作で同じ料金ランクが登録されました。画面を読み込み直してからやり直してください')
      }
      if (content.competitors.some((c) => !competitorByName.has(c.name) && lockedCompetitorByName.has(c.name))) {
        throw new ConflictError('ほかの操作で同じ競合ホテルが登録されました。画面を読み込み直してからやり直してください')
      }
      if (content.salesChannels.some((c) => !channelByCode.has(c.code.toLowerCase()) && lockedChannelByCode.has(c.code.toLowerCase()))) {
        throw new ConflictError('ほかの操作で同じ販売チャネルが登録されました。画面を読み込み直してからやり直してください')
      }

      if (result.basicUpdated) await tx.hotel.update({ where: { id: hotelId }, data: content.basic })
      for (const r of content.roomTypes) {
        await tx.roomType.upsert({
          where: { hotelId_code: { hotelId, code: r.code } },
          update: { name: r.name, capacity: r.capacity, count: r.count, isActive: true },
          create: { tenantId, hotelId, ...r },
        })
      }
      for (const r of content.priceRanks) {
        await tx.priceRank.upsert({
          where: { hotelId_rank: { hotelId, rank: r.rank } },
          update: { label: r.label, price1P: r.price1P, price2P: r.price2P, price3P: r.price3P, price4P: r.price4P, isActive: true },
          create: { tenantId, hotelId, ...r },
        })
      }
      for (const c of content.competitors) {
        const existing = lockedCompetitorByName.get(c.name)
        if (existing && !existing.isActive) throw new ConflictError('競合の収集状態が変わりました。設定を再確認してください')
        if (existing) {
          await tx.competitor.update({
            where: { id: existing.id, hotelId, isActive: true },
            data: {
              ...keepBlanks({ category: c.category, address: c.address }),
              otaUrls: input.partial ? { ...(existing.otaUrls as Record<string, string> | null),
                ...Object.fromEntries(Object.entries(c.otaUrls).filter(([, value]) => value != null)) } : c.otaUrls,
              isActive: true,
            },
          })
        } else {
          await tx.competitor.create({ data: { tenantId, hotelId, ...c } })
        }
      }
      for (const b of content.budgets) {
        const { year, month, ...values } = b
        await tx.monthlyBudget.upsert({
          where: { hotelId_year_month: { hotelId, year, month } },
          update: keepBlanks(values),
          create: { tenantId, hotelId, year, month, ...values },
        })
      }
      await checkAliases(tx, lockedChannelByCode)
      for (const c of content.salesChannels) {
        const existing = lockedChannelByCode.get(c.code.toLowerCase())
        if (existing) await tx.salesChannel.update({ where: { id: existing.id, tenantId, hotelId }, data: keepBlanks({ ...c, code: existing.code }) })
        else await tx.salesChannel.create({ data: { tenantId, hotelId, ...c } })
      }
      if (result.strategyUpdated) {
        const updatedByUserId = input.userId ?? null
        // 画面の保存と同じ鍵で直列化し、監査ログへ渡す更新前と下限・上限の判定をロック取得後の値にする
        const { current: lockedStrategy } = await lockPricingStrategyConfig(tx, hotelId, tenantId)
        strategyChange = {
          before: Object.fromEntries(Object.keys(strategy).map((k) => [k, (lockedStrategy as unknown as Record<string, unknown>)[k]])),
          after: strategy,
        }
        // 画面の保存と同じく、下限・上限の片方だけを書くときは書き込み時点のもう片方と逆転しないことを条件にする。
        // 2つのシート取り込み（または画面の保存）が同時でも、下限8と上限5のような組合せを残さない
        const minRank = strategy.minRank !== undefined ? strategy.minRank : lockedStrategy.minRank
        const maxRank = strategy.maxRank !== undefined ? strategy.maxRank : lockedStrategy.maxRank
        const invariantWheres: Prisma.PricingStrategyConfigWhereInput[] = []
        if (strategy.minRank !== undefined && strategy.maxRank === undefined && minRank != null) {
          invariantWheres.push({ OR: [{ maxRank: null }, { maxRank: { gte: minRank } }] })
        }
        if (strategy.maxRank !== undefined && strategy.minRank === undefined && maxRank != null) {
          invariantWheres.push({ OR: [{ minRank: null }, { minRank: { lte: maxRank } }] })
        }
        const updated = await tx.pricingStrategyConfig.updateMany({
          where: { hotelId, ...(invariantWheres.length > 0 ? { AND: invariantWheres } : {}) },
          data: { ...strategy, updatedByUserId },
        })
        if (updated.count !== 1) {
          throw new ConflictError('ほかの操作で推奨ランクの下限・上限が変わりました。画面を読み込み直してからやり直してください')
        }
      }
      return {
        roomTypes: count(content.roomTypes, (r) => lockedRoomCodes.has(r.code)),
        priceRanks: count(content.priceRanks, (r) => lockedRankSet.has(r.rank)),
        competitors: count(content.competitors, (c) => lockedCompetitorByName.has(c.name)),
        budgets: count(content.budgets, (b) => lockedBudgetKeys.has(`${b.year}-${b.month}`)),
        salesChannels: count(content.salesChannels, (c) => lockedChannelByCode.has(c.code.toLowerCase())),
      }
    },
    { timeout: 60_000 }
  )
  return { ...result, ...committedCounts, strategyChange }
}
