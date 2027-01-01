import { prisma } from '../../lib/prisma.js'
import { competitorRateSources } from './sources.js'
import type { CompetitorPriceSourceKey, CompetitorRateSource } from './types.js'

// 競合価格の取得状況（#9 段階C）。設定タブで「どのサイトを、いつまで取れているか」を見るためのもの。
// 取得元ごとに、URL を登録した競合の数・最後の実行・最後に成功した日時・連続失敗の回数を返す。

// 旧巡回は施設全体の結果を各取得元に複写した。例外やアクセス制限は失敗のまま残す。
export function displayRun<T extends { source: string; status: string; observations: number; errorMessage: string | null }>(run: T) {
  const msg = run.errorMessage
  if (!msg || !['failed', 'succeeded'].includes(run.status) || !['jalan', 'rakuten', 'jtb', 'official'].includes(run.source)) return run
  const match = /^.+：\d+日中\d+日取得。(?:公式休館\d+日。)?(?:未取得 \d{4}-\d{2}-\d{2}(?:、\d{4}-\d{2}-\d{2})*。)?((?:jalan|rakuten|jtb|official) (?:休止・設定確認|休止中))?$/.exec(msg)
  if (!match) return run
  const paused = match[1]?.startsWith(run.source + ' ')
  const status = run.observations ? 'partial' : paused ? 'skipped' : 'unconfirmed'
  return { ...run, status, errorMessage: '全サイト合計（旧記録） ' + msg }
}

export interface CompetitorFetchSourceStatus {
  source: string
  /** 自動取得の処理が登録されているか。false なら CSV の取り込みで入れる */
  automated: boolean
  /** この取得元の URL を登録した競合の数 */
  competitorsWithUrl: number
  lastRun: {
    startedAt: string
    finishedAt: string | null
    status: string
    observations: number
    errorMessage: string | null
  } | null
  lastSucceededAt: string | null
  /** 直近から数えて続いている失敗の回数 */
  consecutiveFailures: number
  failuresMayBeHigher: boolean
}

export async function getCompetitorFetchStatusService(
  hotelId: string,
  sources: CompetitorRateSource[] = competitorRateSources
): Promise<CompetitorFetchSourceStatus[]> {
  const [competitors, runs, successes] = await Promise.all([
    prisma.competitor.findMany({ where: { hotelId, isActive: true }, select: { otaUrls: true } }),
    prisma.competitorFetchRun.findMany({
      where: { hotelId },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: 500,
      select: { source: true, startedAt: true, finishedAt: true, status: true, observations: true, errorMessage: true },
    }),
    prisma.competitorFetchRun.groupBy({
      by: ['source'],
      where: { hotelId, status: { in: ['succeeded', 'partial'] }, observations: { gt: 0 } },
      _max: { finishedAt: true, startedAt: true },
    }),
  ])

  const urlCounts = new Map<string, number>()
  for (const c of competitors) {
    for (const [key, url] of Object.entries((c.otaUrls as Record<string, string | null> | null) ?? {})) {
      if (url) urlCounts.set(key, (urlCounts.get(key) ?? 0) + 1)
    }
  }
  const automated = new Set<string>(sources.map((s) => s.key))
  const keys = [...new Set<string>([...automated, ...urlCounts.keys(), ...successes.map((r) => r.source), ...runs.map((r) => r.source)])]

  return keys
    .map((source): CompetitorFetchSourceStatus => {
      const own = runs.filter((r) => r.source === source).map(displayRun)
      const finished = own.filter((r) => r.status !== 'running')
      const firstNonFailure = finished.findIndex((r) => r.status !== 'failed')
      const last = own[0]
      const lastSucceeded = successes.find((r) => r.source === source)?._max
      return {
        source,
        automated: automated.has(source as CompetitorPriceSourceKey),
        competitorsWithUrl: urlCounts.get(source) ?? 0,
        lastRun: last
          ? {
              startedAt: last.startedAt.toISOString(),
              finishedAt: last.finishedAt?.toISOString() ?? null,
              status: last.status,
              observations: last.observations,
              errorMessage: last.errorMessage,
            }
          : null,
        lastSucceededAt: (lastSucceeded?.finishedAt ?? lastSucceeded?.startedAt)?.toISOString() ?? null,
        failuresMayBeHigher: firstNonFailure === -1 && runs.length === 500,
        consecutiveFailures: firstNonFailure === -1 ? finished.length : firstNonFailure,
      }
    })
    .sort((a, b) => Number(b.automated) - Number(a.automated) || b.competitorsWithUrl - a.competitorsWithUrl || a.source.localeCompare(b.source))
}
