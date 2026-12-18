import type { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { BadRequestError, NotFoundError } from '../../middlewares/errorHandler.js'

// 取り込みの共通部品（D-13）。CSV・シートの取り込み（日次実績・OTB・過去の予約積上・競合価格など）は
// どれも同じ流れなので、その流れをここにまとめる:
//   1. 有効なホテルを読む（無ければ 404）
//   2. 行・セルを検証する。rows 形式のエラーの field は validate() と同じ "rows.<行の添字>.<項目>"。重複は「n 行目と重複」
//   3. エラーが1件でもあれば何も書かずに 400（一部だけ取り込まれた状態を作らない）
//   4. 既存の件数から作成・上書きの件数と期間をまとめる。dryRun ならここで返す
//   5. 1トランザクションで書く（数千行の upsert は既定の5秒を超えるので IMPORT_TX_TIMEOUT_MS）
// 新しい取り込みを足すときはこの部品で書く（取り込み経路ごとに少しずつ違う実装を増やさない）。
// 日付の行を取り込むものは commitImport まで使う。シートごとの件数を返すものは、
// ホテル確認・全件失敗・トランザクション上限だけを共用する

export const IMPORT_TX_TIMEOUT_MS = 60_000
export const NOTHING_IMPORTED = '取り込めない行があります。1行も取り込んでいません'

export interface ImportHotel {
  id: string
  tenantId: string
  totalRooms: number
  /** COMP を販売室数に含めるか（A-01） */
  compCountsAsSold: boolean
}

export async function loadImportHotel(hotelId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<ImportHotel> {
  const hotel = await db.hotel.findFirst({
    where: { id: hotelId, isActive: true },
    select: { id: true, tenantId: true, totalRooms: true, compCountsAsSold: true },
  })
  if (!hotel) throw new NotFoundError('ホテル')
  return hotel
}

export interface RowError {
  field: string
  message: string
}

/** 行のエラーを集める。重複の検出も持つ */
export class RowErrors {
  readonly list: RowError[] = []
  private readonly seen = new Map<string, Map<string, number>>()

  add(index: number, field: string, message: string): void {
    this.list.push({ field: `rows.${index}.${field}`, message })
  }

  /** 同じキー（group ごと）が前の行にあればエラーにする。label は「日付 2026-12-01」のような表示 */
  duplicate(index: number, field: string, key: string, label: string, group = field): void {
    const map = this.seen.get(group) ?? new Map<string, number>()
    this.seen.set(group, map)
    const first = map.get(key)
    // API の行番号は入力配列の1始まりの行番号。CSV のように見出しがある入力では、クライアントがファイル上の行番号へ直す
    if (first !== undefined) this.add(index, field, `${label} が ${first + 1} 行目と重複しています`)
    else map.set(key, index)
  }

  /** エラーがあれば何も書かずに 400 */
  throwIfAny(): void {
    rejectRows(this.list)
  }
}

/** 純関数の検証が返したエラーがあれば、何も書かずに 400 */
export function rejectRows(errors: RowError[], message = NOTHING_IMPORTED): void {
  if (errors.length > 0) throw new BadRequestError(message, errors)
}

export interface ImportSummary {
  dryRun: boolean
  total: number
  created: number
  updated: number
  startDate: string
  endDate: string
  tenantId: string
}

/** 件数と期間をまとめ、dryRun でなければ1トランザクションで書く */
export async function commitImport<E extends object>(params: {
  hotel: ImportHotel
  dryRun?: boolean
  /** 期間に使う開始日（YYYY-MM-DD） */
  dates: string[]
  /** 期間に使う終了日（YYYY-MM-DD。省くと dates と同じ。イベントのように行が期間を持つ取り込みで使う） */
  endDates?: string[]
  existing: number
  extra?: E
  write: (tx: Prisma.TransactionClient) => Promise<void | { existing: number }>
  /** 呼び出し側の transaction に乗せるとき。無ければ取り込みだけの transaction を開く */
  tx?: Prisma.TransactionClient
  transaction?: Prisma.TransactionClient
}): Promise<ImportSummary & E> {
  const sorted = [...params.dates].sort()
  const sortedEnds = [...(params.endDates ?? params.dates)].sort()
  const buildSummary = (existing: number) => ({
    dryRun: Boolean(params.dryRun),
    ...(params.extra ?? ({} as E)),
    total: params.dates.length,
    created: params.dates.length - existing,
    updated: existing,
    startDate: sorted[0],
    endDate: sortedEnds[sortedEnds.length - 1],
    tenantId: params.hotel.tenantId,
  })
  if (params.dryRun) return buildSummary(params.existing)
  // ロック待ちの間に同じ行が作られる取り込みでは、write がロックの内側で数え直した件数を返す
  const tx = params.tx ?? params.transaction
  const writeResult = tx
    ? await params.write(tx)
    : await prisma.$transaction(params.write, { timeout: IMPORT_TX_TIMEOUT_MS })
  return buildSummary(writeResult && typeof writeResult.existing === 'number' ? writeResult.existing : params.existing)
}

/** "YYYY-MM-DD" を UTC 0時の Date に */
export const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`)
