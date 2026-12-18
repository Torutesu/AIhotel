import type { Prisma } from '@prisma/client'

// 競合×宿泊日の代表値（CompetitorPriceData）を観測値（CompetitorRateObservation）から作る（#9 段階B）。
//
// 1. 取得元ごとに最新の観測値だけを使う
// 2. 最も新しい観測から REPRESENTATIVE_WINDOW_HOURS より古い取得元は外す（ある取得元の取得が止まったとき、
//    古い値が最安値として残り続けないようにする）
// 3. 人数ごとの最安値。全取得元が満室なら満室
// 推奨に使うかどうか（取得から48時間以内か）は、推奨の計算側（strategyWeighting）が observedAt で判定する。

export const REPRESENTATIVE_WINDOW_HOURS = 48

/** 同じホテルの観測値追加と代表値の作り直しを直列にする。取り込みと定期取得の両方で同じ鍵を使う */
export async function lockCompetitorRatesForHotel(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  // ホテルIDだけを鍵にすると、別機能が同じ形のadvisory lockを足したときに無関係の処理まで止まる
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('competitor-rate-write'), hashtext(${hotelId}))`
}

export interface ObservationLike {
  source: string
  price1P: number | null
  price2P: number | null
  price3P: number | null
  soldOut: boolean
  observedAt: Date
}

export interface Representative {
  price1P: number | null
  price2P: number | null
  price3P: number | null
  soldOut: boolean
  observedAt: Date
  sources: string[]
}

interface RepresentativeValues {
  price1P: number | null
  price2P: number | null
  price3P: number | null
  soldOut: boolean
  observedAt: Date
  dataSource: string
  reliability: string | null
}

const minOrNull = (values: Array<number | null>): number | null => {
  const present = values.filter((v): v is number => v != null)
  return present.length > 0 ? Math.min(...present) : null
}

/** 観測値の集まりから代表値を作る（純関数）。観測値が無ければ null */
export function buildRepresentative(observations: ObservationLike[]): Representative | null {
  if (observations.length === 0) return null
  const latestBySource = new Map<string, ObservationLike>()
  for (const o of observations) {
    if (o.source.endsWith('-breakfast')) continue
    const current = latestBySource.get(o.source)
    if (!current || o.observedAt > current.observedAt) latestBySource.set(o.source, o)
  }
  const latest = [...latestBySource.values()]
  if (!latest.length) return null
  const newest = Math.max(...latest.map((o) => o.observedAt.getTime()))
  const recent = latest.filter((o) => newest - o.observedAt.getTime() <= REPRESENTATIVE_WINDOW_HOURS * 3_600_000)

  return {
    price1P: minOrNull(recent.map((o) => o.price1P)),
    price2P: minOrNull(recent.map((o) => o.price2P)),
    price3P: minOrNull(recent.map((o) => o.price3P)),
    soldOut: recent.every((o) => o.soldOut),
    observedAt: new Date(newest),
    sources: recent.map((o) => o.source).sort(),
  }
}

const valuesOf = (rep: Representative): RepresentativeValues => ({
  price1P: rep.price1P,
  price2P: rep.price2P,
  price3P: rep.price3P,
  soldOut: rep.soldOut,
  observedAt: rep.observedAt,
  dataSource: rep.sources.join('+'),
  reliability: null,
})

function sameValues(existing: Omit<RepresentativeValues, 'observedAt'> & { observedAt: Date | null }, values: RepresentativeValues): boolean {
  return (
    existing.price1P === values.price1P &&
    existing.price2P === values.price2P &&
    existing.price3P === values.price3P &&
    existing.soldOut === values.soldOut &&
    existing.observedAt?.getTime() === values.observedAt.getTime() &&
    existing.dataSource === values.dataSource &&
    existing.reliability === values.reliability
  )
}

type RepresentativeKey = { competitorId: string; stayDate: Date }
type NewObservation = ObservationLike & RepresentativeKey
type RepresentativeDb = Pick<Prisma.TransactionClient, 'competitorRateObservation' | 'competitorPriceData'>

export interface RepresentativePlan {
  competitorId: string
  stayDate: Date
  rep: Representative
  values: RepresentativeValues
  existing: (Omit<RepresentativeValues, 'observedAt' | 'reliability'> & { id: string; observedAt: Date | null; reliability: string | null }) | null
  unchanged: boolean
}

/**
 * 代表値を作り直したらどうなるかを読むだけで計算する。extraObservations は、まだ DB に入れていない入力行
 * （dryRun の確認）を足したいときに使う
 */
export async function planRepresentatives(
  db: RepresentativeDb,
  tenantId: string,
  keys: RepresentativeKey[],
  extraObservations: NewObservation[] = []
): Promise<RepresentativePlan[]> {
  const keyOf = (competitorId: string, stayDate: Date) => `${competitorId}|${stayDate.getTime()}`
  const extraByKey = new Map<string, NewObservation[]>()
  for (const o of extraObservations) {
    const key = keyOf(o.competitorId, o.stayDate)
    extraByKey.set(key, [...(extraByKey.get(key) ?? []), o])
  }

  const unique = [...new Map(keys.map((k) => [keyOf(k.competitorId, k.stayDate), k])).values()]
  if (unique.length === 0) return []
  const competitorIds = [...new Set(unique.map((k) => k.competitorId))]
  const stayDates = [...new Map(unique.map((k) => [k.stayDate.getTime(), k.stayDate])).values()]

  // 代表値に必要なのは取得元ごとの最新だけ。観測を1件ずつ読むのではなく、まず競合×宿泊日×取得元の
  // 最新時刻をまとめて取り、その時刻の行だけを読む（90日×競合数のキーで件数クエリが増えないようにする）
  const validKeys = new Set(unique.map((k) => keyOf(k.competitorId, k.stayDate)))
  const latest = await db.competitorRateObservation.groupBy({
    by: ['competitorId', 'stayDate', 'source'],
    where: { tenantId, NOT: { source: { endsWith: "-breakfast" } }, competitorId: { in: competitorIds }, stayDate: { in: stayDates } },
    _max: { observedAt: true },
  })
  const wanted = latest.flatMap((row) => {
    if (!validKeys.has(keyOf(row.competitorId, row.stayDate))) return []
    const observedAt = row._max.observedAt
    return observedAt ? [{ competitorId: row.competitorId, stayDate: row.stayDate, source: row.source, observedAt }] : []
  })
  const wantedKey = (o: { competitorId: string; stayDate: Date; source: string; observedAt: Date }) =>
    `${keyOf(o.competitorId, o.stayDate)}|${o.source}|${o.observedAt.getTime()}`
  const wantedKeys = new Set(wanted.map(wantedKey))
  const storedRows = wanted.length === 0
    ? []
    : await db.competitorRateObservation.findMany({
        where: {
          tenantId,
          competitorId: { in: [...new Set(wanted.map((o) => o.competitorId))] },
          stayDate: { in: [...new Map(wanted.map((o) => [o.stayDate.getTime(), o.stayDate])).values()] },
          source: { in: [...new Set(wanted.map((o) => o.source))] },
          observedAt: { in: [...new Map(wanted.map((o) => [o.observedAt.getTime(), o.observedAt])).values()] },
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
  const storedByKey = new Map<string, typeof storedRows>()
  for (const row of storedRows) {
    if (!wantedKeys.has(wantedKey(row))) continue
    const key = keyOf(row.competitorId, row.stayDate)
    storedByKey.set(key, [...(storedByKey.get(key) ?? []), row])
  }

  const existingRows = await db.competitorPriceData.findMany({
    where: { tenantId, competitorId: { in: competitorIds }, date: { in: stayDates } },
  })
  const existingByKey = new Map(
    existingRows.filter((row) => validKeys.has(keyOf(row.competitorId, row.date))).map((row) => [keyOf(row.competitorId, row.date), row])
  )

  const plans: RepresentativePlan[] = []
  for (const { competitorId, stayDate } of unique) {
    const key = keyOf(competitorId, stayDate)
    const rep = buildRepresentative([...(storedByKey.get(key) ?? []), ...(extraByKey.get(key) ?? [])])
    if (!rep) continue
    const values = valuesOf(rep)
    const existing = existingByKey.get(key) ?? null
    plans.push({
      competitorId,
      stayDate,
      rep,
      values,
      existing,
      unchanged: existing != null && sameValues(existing, values),
    })
  }
  return plans
}

/** 代表値の変化（変動の監視 — monitoring.ts が使う）。前の代表値があった行だけ */
export interface RepresentativeChange {
  competitorId: string
  stayDate: Date
  before: { price1P: number | null; price2P: number | null; soldOut: boolean }
  after: { price1P: number | null; price2P: number | null; soldOut: boolean }
}

/**
 * 指定した競合×宿泊日の代表値を作り直す（トランザクションの中で呼ぶ）。
 * 新規作成した件数・更新した件数と、前の代表値からの変化を返す
 */
export async function rebuildRepresentatives(
  tx: Prisma.TransactionClient,
  tenantId: string,
  keys: RepresentativeKey[]
): Promise<{ created: number; updated: number; changes: RepresentativeChange[] }> {
  let created = 0
  let updated = 0
  const changes: RepresentativeChange[] = []
  for (const plan of await planRepresentatives(tx, tenantId, keys)) {
    const { competitorId, stayDate, rep, values, existing } = plan
    if (existing) {
      // 再送で代表値が変わらないときは updatedAt も動かさない（取り込みを冪等にする）
      if (!plan.unchanged) {
        await tx.competitorPriceData.update({ where: { id: existing.id }, data: values })
        updated++
        changes.push({
          competitorId,
          stayDate,
          before: { price1P: existing.price1P, price2P: existing.price2P, soldOut: existing.soldOut },
          after: { price1P: rep.price1P, price2P: rep.price2P, soldOut: rep.soldOut },
        })
      }
    } else {
      await tx.competitorPriceData.create({ data: { tenantId, competitorId, date: stayDate, ...values } })
      created++
    }
  }
  return { created, updated, changes }
}
