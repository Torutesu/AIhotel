import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import type { ImportCompetitorPricesInput } from '../lib/validators.js'
import { IMPORT_TX_TIMEOUT_MS, loadImportHotel, rejectRows, RowErrors, toDate } from './imports/importKit.js'
import { lockCompetitorRatesForHotel, planRepresentatives, rebuildRepresentatives } from './competitorRates/representative.js'
import { raisePriceMoveAlerts } from './competitorRates/monitoring.js'

// 競合価格の取り込み（#9）。CSV の手動取り込みの入口。自前の取得（jobs/competitor-prices.ts）と同じく、
// 1行を取得元ごとの観測値（CompetitorRateObservation）として残し、競合×宿泊日の代表値（CompetitorPriceData）を
// 観測値から作り直す（services/competitorRates/representative.ts）。取得元ごとに別々に取り込んでもよい。
// 全行を検証してから1トランザクションで書く。1行でも不正なら何も書き込まない（#82 と同じ方針）。

type Row = ImportCompetitorPricesInput['rows'][number]

type ObservationKeyFields = {
  competitorId: string
  stayDate: Date
  source: string
  observedAt: Date
  price1P: number | null
  price2P: number | null
  price3P: number | null
  soldOut: boolean
}
type ObservationWrite = ObservationKeyFields & { tenantId: string }

const observationKey = (o: ObservationKeyFields) =>
  JSON.stringify([
    o.competitorId,
    o.stayDate.getTime(),
    o.source,
    o.observedAt.getTime(),
    o.price1P,
    o.price2P,
    o.price3P,
    o.soldOut,
  ])

/** 同じ内容の観測値が保存済みかを調べる。価格はキー比較で見るため、DB からは時点と取得元の組だけを取る */
async function findExistingObservationKeys(
  db: Pick<Prisma.TransactionClient, 'competitorRateObservation'>,
  tenantId: string,
  observations: ObservationWrite[]
): Promise<Set<string>> {
  const existing = await db.competitorRateObservation.findMany({
    where: {
      tenantId,
      competitorId: { in: [...new Set(observations.map((o) => o.competitorId))] },
      stayDate: { in: observations.map((o) => o.stayDate) },
      source: { in: [...new Set(observations.map((o) => o.source))] },
      observedAt: { in: observations.map((o) => o.observedAt) },
    },
    select: {
      competitorId: true,
      stayDate: true,
      source: true,
      price1P: true,
      price2P: true,
      price3P: true,
      soldOut: true,
      observedAt: true,
    },
  })
  return new Set(existing.map((o) => observationKey(o)))
}

// 手元の時計が少し進んでいても弾かない幅。これを超えた未来の取得日時は、古い価格を新しい観測に見せかけられるため受け付けない
const OBSERVED_AT_FUTURE_TOLERANCE_MS = 5 * 60_000

/** 行の検証（純関数）。field は "rows.<index>.<項目>" */
export function findCompetitorPriceRowErrors(
  rows: Row[],
  competitorIdByName: Map<string, string>,
  now: Date = new Date(),
  duplicateCompetitorNames: ReadonlySet<string> = new Set()
): Array<{ field: string; message: string }> {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    if (duplicateCompetitorNames.has(row.competitorName)) {
      errors.add(index, 'competitorName', `競合ホテル「${row.competitorName}」が同じ名前で複数登録されています。設定タブで名前を変えてください`)
    } else if (!competitorIdByName.has(row.competitorName)) {
      errors.add(index, 'competitorName', `競合ホテル「${row.competitorName}」が登録されていません（設定タブの競合ホテル名と一致させてください）`)
    }
    const hasPrice = row.price1P != null || row.price2P != null || row.price3P != null
    if (row.soldOut && hasPrice) {
      errors.add(index, 'soldOut', '満室の行には料金を入れないでください')
    }
    if (!row.soldOut && !hasPrice) {
      errors.add(index, 'price1P', '料金（1〜3名のいずれか）か満室のどちらかが必要です')
    }
    if (row.observedAt && new Date(row.observedAt).getTime() > now.getTime() + OBSERVED_AT_FUTURE_TOLERANCE_MS) {
      errors.add(index, 'observedAt', '取得日時が未来になっています。取得したPCの時計を確認してください')
    }
    errors.duplicate(index, 'date', `${row.competitorName}|${row.date}|${row.source ?? 'manual'}`, '同じ競合・日付・取得元の行')
  })
  return errors.list
}

export interface ImportCompetitorPricesResult {
  dryRun: boolean
  total: number
  /** 競合×宿泊日にまとめた後の件数 */
  aggregated: number
  breakfastReferenceRows: number
  created: number
  updated: number
  startDate: string
  endDate: string
  tenantId: string
  /** 価格の変動を知らせるアラートを作った件数（#9 段階C。dryRun では 0） */
  priceMoveAlerts: number
}

export async function importCompetitorPricesService(
  input: ImportCompetitorPricesInput,
  now: Date = new Date()
): Promise<ImportCompetitorPricesResult> {
  const hotel = await loadImportHotel(input.hotelId)

  const competitors = await prisma.competitor.findMany({
    where: { hotelId: hotel.id, isActive: true },
    select: { id: true, name: true },
  })
  const competitorIdByName = new Map(competitors.map((c) => [c.name, c.id]))
  const seenNames = new Set<string>()
  const duplicateCompetitorNames = new Set<string>()
  for (const competitor of competitors) {
    if (seenNames.has(competitor.name)) duplicateCompetitorNames.add(competitor.name)
    seenNames.add(competitor.name)
  }

  rejectRows(findCompetitorPriceRowErrors(input.rows, competitorIdByName, now, duplicateCompetitorNames))

  const keys = [...new Map(
    // 朝食付きは観測履歴にだけ保存する。既存の素泊まり料金も再集計しない。
    input.rows.filter(r => !r.source?.endsWith('-breakfast')).map((r) => {
      const competitorId = competitorIdByName.get(r.competitorName)!
      return [`${competitorId}|${r.date}`, { competitorId, stayDate: toDate(r.date) }] as const
    })
  ).values()]
  const dates = input.rows.map((r) => r.date).sort()

  const summary: Omit<ImportCompetitorPricesResult, 'priceMoveAlerts'> = {
    dryRun: Boolean(input.dryRun),
    total: input.rows.length,
    aggregated: keys.length,
    breakfastReferenceRows: input.rows.filter(r => r.source?.endsWith('-breakfast')).length,
    created: 0,
    updated: 0,
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    tenantId: hotel.tenantId,
  }
  const observations = input.rows.map((r) => ({
    tenantId: hotel.tenantId,
    competitorId: competitorIdByName.get(r.competitorName)!,
    stayDate: toDate(r.date),
    source: r.source ?? 'manual',
    price1P: r.price1P ?? null,
    price2P: r.price2P ?? null,
    price3P: r.price3P ?? null,
    soldOut: r.soldOut === true,
    observedAt: r.observedAt ? new Date(r.observedAt) : now,
  }))
  if (input.dryRun) {
    return prisma.$transaction(
      async (tx) => {
        const already = await findExistingObservationKeys(tx, hotel.tenantId, observations)
        const fresh = observations.filter((o) => !already.has(observationKey(o)))
        const plans = await planRepresentatives(tx, hotel.tenantId, keys, fresh)
        return {
          ...summary,
          created: plans.filter((p) => !p.existing).length,
          updated: plans.filter((p) => p.existing && !p.unchanged).length,
          priceMoveAlerts: 0,
        }
      },
      { timeout: IMPORT_TX_TIMEOUT_MS }
    )
  }

  const result = await prisma.$transaction(
    async (tx) => {
      // 再送・同時実行・定期取得で同じ観測を二重に入れたり古い代表値で上書きしたりしないよう、同じホテルの処理を直列にする
      await lockCompetitorRatesForHotel(tx, hotel.id)
      const already = await findExistingObservationKeys(tx, hotel.tenantId, observations)
      const fresh = observations.filter((o) => !already.has(observationKey(o)))
      if (fresh.length > 0) await tx.competitorRateObservation.createMany({ data: fresh })
      const { changes, created, updated } = await rebuildRepresentatives(tx, hotel.tenantId, keys)
      // 取り込みで代表値が大きく動いたら、取得ジョブと同じくアラートにする（#9 段階C）
      const priceMoveAlerts = await raisePriceMoveAlerts(tx, { hotelId: input.hotelId, tenantId: hotel.tenantId, changes, now })
      return { priceMoveAlerts, created, updated }
    },
    { timeout: IMPORT_TX_TIMEOUT_MS }
  )
  return { ...summary, created: result.created, updated: result.updated, priceMoveAlerts: result.priceMoveAlerts }
}
