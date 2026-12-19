import { prisma } from '../../lib/prisma.js'
import { addUtcDays, todayJst } from '../../lib/date.js'
import { lockCompetitorRatesForHotel, rebuildRepresentatives } from './representative.js'
import { raisePriceMoveAlerts } from './monitoring.js'
import type { CompetitorRateSource } from './types.js'
import { SiteBlockedError } from './crawler/pageSignals.js'
import { RobotsDisallowedError } from './crawler/politeFetcher.js'
import { config } from '../../lib/config.js'

// 競合価格の定期取得（#9 段階B）。登録済みの取得元（sources.ts）を、URL が登録されている競合に対して順に呼ぶ。
// 取得元ごとに実行記録（CompetitorFetchRun）を残し、観測値を保存してから代表値を作り直す。
// 1つの取得元の失敗で他の取得元・他のホテルを止めない。
// サイトに止められた兆候（SiteBlockedError）で失敗したら、実行記録の理由を "BLOCKED:" で始め、CRAWL_BLOCK_COOLDOWN_HOURS の間は
// どのホテルについてもその取得元を呼ばない（D-13 — 止められた直後に取り直してブロックを強めない）。

/** 取得する宿泊日の範囲（今日から何日先まで — #9 §2） */
export const FETCH_DAYS_AHEAD = 90
/** running のまま残った取得を、プロセス中断とみなして失敗に戻すまでの時間 */
export const COMPETITOR_FETCH_RUN_STALE_MS = 2 * 3_600_000
/** 実行記録を残す日数。受信の記録と同じく1年＋余裕を残す */
export const COMPETITOR_FETCH_RUN_RETENTION_DAYS = 400
/** 観測値への外部キー更新を伴うため、1回の削除を小さく分ける件数 */
export const COMPETITOR_FETCH_RUN_PURGE_BATCH_SIZE = 100
/** 生の観測値を残す日数。代表値の再構築と取得順の確認には直近の観測だけを使う */
export const COMPETITOR_RATE_OBSERVATION_RETENTION_DAYS = 30
/** 1回の削除を小さく分ける件数 */
export const COMPETITOR_RATE_OBSERVATION_PURGE_BATCH_SIZE = 1000

export interface HotelFetchResult {
  hotelId: string
  source: string
  status: 'succeeded' | 'failed' | 'skipped'
  observations: number
  /** 価格の変動を知らせるアラートを作った件数（monitoring.ts） */
  alerts: number
  /** 同じ取得元が直前にも失敗していたら true（連続失敗 — 運営に通知する） */
  consecutiveFailure: boolean
  errorMessage?: string
}

export async function fetchCompetitorRatesForHotel(
  hotelId: string,
  sources: CompetitorRateSource[],
  now: Date = new Date()
): Promise<HotelFetchResult[]> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true }, select: { tenantId: true } })
  if (!hotel || sources.length === 0) return []

  const competitors = await prisma.competitor.findMany({
    where: { hotelId, isActive: true },
    select: { id: true, name: true, otaUrls: true },
  })
  const today = todayJst(now)
  const stayDates = Array.from({ length: FETCH_DAYS_AHEAD }, (_, i) => addUtcDays(today, i).toISOString().slice(0, 10))

  const results: HotelFetchResult[] = []
  for (const source of sources) {
    const targets = competitors.flatMap((c) => {
      const url = (c.otaUrls as Record<string, string | null> | null)?.[source.key]
      return url ? [{ competitorId: c.id, competitorName: c.name, url }] : []
    })
    if (targets.length === 0) continue
    // 1回の取得の上限で後ろの競合がいつまでも取られないことが無いよう、最後に取れた時刻が古い競合から並べる
    const lastSeen = await prisma.competitorRateObservation.groupBy({
      by: ['competitorId'],
      where: { competitorId: { in: targets.map((t) => t.competitorId) }, source: source.key },
      _max: { observedAt: true },
    })
    const seenAt = new Map(lastSeen.map((r) => [r.competitorId, r._max.observedAt?.getTime() ?? 0]))
    targets.sort((a, b) => (seenAt.get(a.competitorId) ?? 0) - (seenAt.get(b.competitorId) ?? 0))
    if (await isCoolingDown(source.key, now)) {
      results.push({ hotelId, source: source.key, status: 'skipped', observations: 0, alerts: 0, consecutiveFailure: false, errorMessage: 'ブロックの兆候のため休止中' })
      continue
    }

    // 実行行の作成だけをホテル×取得元で直列化し、複数コンテナの日次ジョブが
    // 同じサイトへの取得を重複して始めないようにする。長い取得そのものはトランザクションに入れない
    const lockKey = `${hotelId}:${source.key}`
    const run = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('competitor-fetch-run'), hashtext(${lockKey}))`
      const staleBefore = new Date(now.getTime() - COMPETITOR_FETCH_RUN_STALE_MS)
      await tx.competitorFetchRun.updateMany({
        where: { hotelId, source: source.key, status: 'running', startedAt: { lt: staleBefore } },
        data: { status: 'failed', finishedAt: now, errorMessage: '実行が中断されたため失敗として記録しました' },
      })
      const active = await tx.competitorFetchRun.findFirst({
        where: { hotelId, source: source.key, status: 'running', startedAt: { gte: staleBefore } },
        select: { id: true },
      })
      if (active) return null
      return tx.competitorFetchRun.create({
        data: { tenantId: hotel.tenantId, hotelId, source: source.key, startedAt: now },
      })
    })
    if (!run) {
      results.push({
        hotelId,
        source: source.key,
        status: 'skipped',
        observations: 0,
        alerts: 0,
        consecutiveFailure: false,
        errorMessage: 'この取得元の取得が既に動いています',
      })
      continue
    }
    try {
      const rows: Array<{ competitorId: string; rates: Awaited<ReturnType<CompetitorRateSource['fetch']>> }> = []
      // 1社の失敗で他社の結果を捨てない。止められた兆候・robots.txt の禁止だけは、その取得元をすぐやめる
      const failed: string[] = []
      if (source.fetchBatch) {
        const byCompetitor = await source.fetchBatch(targets, stayDates)
        for (const target of targets) {
          const rates = byCompetitor.get(target.competitorId)
          if (rates) rows.push({ competitorId: target.competitorId, rates })
          else failed.push(`${target.competitorName}: 取得できませんでした`)
        }
      } else {
        for (const target of targets) {
          try {
            rows.push({ competitorId: target.competitorId, rates: await source.fetch(target, stayDates) })
          } catch (error) {
            if (error instanceof SiteBlockedError || error instanceof RobotsDisallowedError) throw error
            failed.push(`${target.competitorName}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      // Empty pages are not evidence of a sell-out. Reject malformed responses per property.
      for (let i = rows.length - 1; i >= 0; i--) {
        const { competitorId, rates } = rows[i]
        const dates = new Set<string>()
        const valid = rates.length > 0 && rates.every(r => {
          if (!stayDates.includes(r.stayDate) || dates.has(r.stayDate)) return false
          dates.add(r.stayDate)
          const prices = [r.price1P, r.price2P, r.price3P].filter(p => p != null)
          return r.soldOut || (prices.length > 0 && prices.every(p => Number.isSafeInteger(p) && p > 0))
        })
        if (!valid) {
          failed.push((targets.find(t => t.competitorId === competitorId)?.competitorName ?? '競合') + 'の有効な料金・満室情報を確認できません')
          rows.splice(i, 1)
        }
      }
      if (rows.length === 0) throw new Error(failed.join(' / ') || '取得できませんでした')
      const partialError = failed.length > 0 ? `一部の競合を取れませんでした（${failed.join(' / ')}）`.slice(0, 1000) : null

      const observations = rows.flatMap(({ competitorId, rates }) =>
        rates.map((r) => ({
          tenantId: hotel.tenantId,
          competitorId,
          stayDate: new Date(`${r.stayDate}T00:00:00Z`),
          source: source.key,
          price1P: r.soldOut ? null : r.price1P,
          price2P: r.soldOut ? null : r.price2P,
          price3P: r.soldOut ? null : r.price3P,
          soldOut: r.soldOut,
          observedAt: now,
          runId: run.id,
        }))
      )
      const alerts = await prisma.$transaction(
        async (tx) => {
          // 手動取り込みと同時に動いたとき、片方の観測値を見ない代表値で上書きしないよう同じ鍵で直列にする
          await lockCompetitorRatesForHotel(tx, hotelId)
          if (observations.length > 0) await tx.competitorRateObservation.createMany({ data: observations })
          const { changes } = await rebuildRepresentatives(tx, hotel.tenantId, observations)
          const raised = await raisePriceMoveAlerts(tx, { hotelId, tenantId: hotel.tenantId, changes, now })
          await tx.competitorFetchRun.update({
            where: { id: run.id },
            data: { status: 'succeeded', finishedAt: new Date(), observations: observations.length, errorMessage: partialError },
          })
          return raised
        },
        { timeout: 120_000 }
      )
      results.push({
        hotelId,
        source: source.key,
        status: 'succeeded',
        observations: observations.length,
        alerts,
        consecutiveFailure: false,
        ...(partialError ? { errorMessage: partialError } : {}),
      })
    } catch (error) {
      const message = `${error instanceof SiteBlockedError ? BLOCKED_PREFIX : ''}${error instanceof Error ? error.message : String(error)}`
      await prisma.competitorFetchRun.update({
        where: { id: run.id },
        data: { status: 'failed', finishedAt: new Date(), errorMessage: message.slice(0, 1000) },
      })
      const previous = await prisma.competitorFetchRun.findFirst({
        where: { hotelId, source: source.key, id: { not: run.id }, status: { not: 'running' } },
        orderBy: { startedAt: 'desc' },
        select: { status: true },
      })
      results.push({
        hotelId,
        source: source.key,
        status: 'failed',
        observations: 0,
        alerts: 0,
        consecutiveFailure: previous?.status === 'failed',
        errorMessage: message,
      })
    }
  }
  return results
}

/** 保持期間を過ぎた生の観測値を消す（日次バッチ）。最初の実行で大量にあっても長くロックしないよう分ける */
export async function purgeOldCompetitorRateObservationsService(now: Date = new Date()): Promise<{ deleted: number }> {
  const where = { observedAt: { lt: new Date(now.getTime() - COMPETITOR_RATE_OBSERVATION_RETENTION_DAYS * 86_400_000) } }
  let deleted = 0
  for (;;) {
    const rows = await prisma.competitorRateObservation.findMany({
      where,
      select: { id: true },
      take: COMPETITOR_RATE_OBSERVATION_PURGE_BATCH_SIZE,
    })
    if (rows.length === 0) break
    const result = await prisma.competitorRateObservation.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })
    deleted += result.count
    if (rows.length < COMPETITOR_RATE_OBSERVATION_PURGE_BATCH_SIZE) break
  }
  return { deleted }
}

/** 保持期間を過ぎた取得の実行記録を消す（日次バッチ）。残っている観測値の runId は外部キーの SetNull で外れる */
export async function purgeOldCompetitorFetchRunsService(now: Date = new Date()): Promise<{ deleted: number }> {
  const where = { startedAt: { lt: new Date(now.getTime() - COMPETITOR_FETCH_RUN_RETENTION_DAYS * 86_400_000) } }
  let deleted = 0
  for (;;) {
    const rows = await prisma.competitorFetchRun.findMany({
      where,
      select: { id: true },
      take: COMPETITOR_FETCH_RUN_PURGE_BATCH_SIZE,
    })
    if (rows.length === 0) break
    const result = await prisma.competitorFetchRun.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })
    deleted += result.count
    if (rows.length < COMPETITOR_FETCH_RUN_PURGE_BATCH_SIZE) break
  }
  return { deleted }
}

export const BLOCKED_PREFIX = 'BLOCKED: '

/** 取得元が、止められた兆候のあと休止している間か（全ホテル共通） */
export async function isCoolingDown(source: string, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - config.CRAWL_BLOCK_COOLDOWN_HOURS * 3600_000)
  const blocked = await prisma.competitorFetchRun.findFirst({
    where: { source, status: 'failed', errorMessage: { startsWith: BLOCKED_PREFIX }, finishedAt: { gte: since } },
    select: { id: true },
  })
  return blocked != null
}
