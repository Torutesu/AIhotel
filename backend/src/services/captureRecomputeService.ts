import { recordIntegrationRunService } from './integrationRunService.js'
import type { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { prisma } from '../lib/prisma.js'
import { config } from '../lib/config.js'
import { addUtcDays, todayJst } from '../lib/date.js'
import { landingHorizonEnd, recomputeForecastService } from './forecast/forecastService.js'
import { recomputeSimulationService } from './pricingService.js'
import { createKpiSnapshotService } from './dashboardService.js'
import { checkDataFreshnessService } from './dataFreshnessService.js'
import { evaluateAlertsService } from './alertRulesService.js'
import { createAgentClient } from './externalSignals/agent/collect.js'
import { generateAiCommentsForHotel } from './aiComments/generate.js'
import { generateAnalysisInsightsForHotel } from './aiComments/analysis.js'
import { logger } from '../utils/logger.js'

/** DB には入力を含み得るエラー本文を残さず、分類のみサーバーログへ同じ照会IDで残す */
export function captureRecomputeFailureMessage(error: unknown, context: { captureId: string; captureIds?: string[]; hotelId: string }): string {
  const reference = randomUUID()
  logger.error({ category: error instanceof TypeError ? 'type' : error instanceof RangeError ? 'range' : 'other', captureId: context.captureId, captureIds: context.captureIds ?? [context.captureId], hotelId: context.hotelId, reference }, '受信後の再計算に失敗しました')
  return `再計算に失敗しました。照会ID: ${reference}`
}

// 同一施設の再計算を直列化しつつ、予約登録時の外部キー確認を妨げない。
export async function lockHotelForRecomputeClaim(tx: Prisma.TransactionClient, hotelId: string) {
  await tx.$queryRaw`SELECT id FROM "Hotel" WHERE id = ${hotelId} FOR NO KEY UPDATE`
}

// A durable queue on the committed capture. Crashed workers can be reclaimed after the lease.
export async function processCaptureRecomputations() {
  const cutoff = new Date(Date.now() - 30 * 60_000)
  const claimable = [{ recomputeStatus: { in: ['PENDING', 'FAILED'] } }, { recomputeStatus: 'RUNNING', recomputeLease: { lt: cutoff } }]
  const pending = await prisma.reservationCapture.findMany({
    where: { status: 'APPLIED', hotel: { isActive: true, tenant: { isActive: true, OR: [{ trialExpiresAt: null }, { trialExpiresAt: { gt: new Date() } }] } },
      OR: claimable },
    distinct: ['hotelId'], select: { hotelId: true },
    orderBy: { capturedAt: 'asc' },
  })
  const results: Array<{ captureId: string; captureIds: string[]; captures: number; hotelId: string; ok: boolean }> = []
  const handledHotels = new Set<string>()
  for (const capture of pending) {
    if (handledHotels.has(capture.hotelId)) continue
    handledHotels.add(capture.hotelId)
    const lease = new Date()
    // One worker per facility, across replicas. The hotel row lock also serializes commits,
    // so every capture claimed here was already reflected in the rows used by the recompute.
    const claimed = await prisma.$transaction(async (tx) => {
      await lockHotelForRecomputeClaim(tx, capture.hotelId)
      const busy = await tx.reservationCapture.findFirst({ where: { hotelId: capture.hotelId, recomputeStatus: 'RUNNING', recomputeLease: { gte: cutoff } } })
      if (busy) return null
      await tx.reservationCapture.updateMany({ where: { hotelId: capture.hotelId, status: 'APPLIED', OR: claimable }, data: { recomputeStatus: 'RUNNING', recomputeLease: lease } })
      const rows = await tx.reservationCapture.findMany({
        where: { hotelId: capture.hotelId, recomputeStatus: 'RUNNING', recomputeLease: lease },
        select: { id: true, tenantId: true, stayTo: true },
        orderBy: { capturedAt: 'asc' },
      })
      return rows.length ? rows : null
    })
    if (!claimed) continue
    const first = claimed[0]
    const captureIds = claimed.map((row) => row.id)
    const stayTo = claimed.reduce((latest, row) => row.stayTo > latest ? row.stayTo : latest, first.stayTo)
    // 期限切れ後に別のワーカーが再取得した場合、古い処理で結果や通知を上書きしない。
    const finish = async (recomputeStatus: 'SUCCEEDED' | 'FAILED', recomputeError: string | null) => {
      const updated = await prisma.reservationCapture.updateMany({
        where: { hotelId: capture.hotelId, recomputeStatus: 'RUNNING', recomputeLease: lease },
        data: { recomputeStatus, recomputeError },
      })
      return updated.count === captureIds.length
    }
    try {
      await recomputeCapturedHotel(capture.hotelId, stayTo)
    } catch (error) {
      const recomputeError = captureRecomputeFailureMessage(error, { captureId: first.id, captureIds, hotelId: capture.hotelId })
      if (!await finish('FAILED', recomputeError)) continue
      await recordIntegrationRunService({ tenantId: first.tenantId, hotelId: capture.hotelId, integrationKeyId: null, kind: 'recompute', status: 'FAILED', message: recomputeError }).catch(() => undefined)
      results.push({ captureId: first.id, captureIds, captures: captureIds.length, hotelId: capture.hotelId, ok: false })
      continue
    }
    if (!await finish('SUCCEEDED', null)) continue
    await recordIntegrationRunService({ tenantId: first.tenantId, hotelId: capture.hotelId, integrationKeyId: null, kind: 'recompute', status: 'SUCCEEDED', message: '受信後の予測・着地・集計の再計算が完了しました' })
      .catch((error) => logger.error({ err: error, hotelId: capture.hotelId }, '再計算の記録に失敗しました'))
    results.push({ captureId: first.id, captureIds, captures: captureIds.length, hotelId: capture.hotelId, ok: true })
  }
  return results
}

export async function recomputeCapturedHotel(hotelId: string, stayTo?: Date) {
  const today = todayJst(), year = today.getUTCFullYear(), month = today.getUTCMonth() + 1
  await checkDataFreshnessService(hotelId, today)
  // Cover the entire forward part of the snapshot, bounded by the import window.
  const landingEnd = landingHorizonEnd(today)
  const horizon = stayTo && stayTo > landingEnd ? new Date(Math.min(stayTo.getTime(), addUtcDays(today, 400).getTime())) : landingEnd
  await recomputeForecastService(hotelId, today, horizon)
  const months = Array.from({ length: config.DAILY_JOB_MONTHS_AHEAD + 1 }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 1 + i, 1))
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
  })
  for (const target of months) await recomputeSimulationService(hotelId, target.year, target.month)
  await createKpiSnapshotService(hotelId, year, month)
  await evaluateAlertsService(hotelId, months, today)
  const client = createAgentClient()
  if (client) {
    // AI の解説は付け足し。失敗しても数字の再計算は終わっているので、再計算の失敗にしない（jobs/daily.ts と同じ）。
    // 失敗にすると推奨価格が「再計算待ち」で止まり、実行のたびに有料の呼び出しをやり直し続ける
    await generateAiCommentsForHotel(client, hotelId, today).catch((error: unknown) => {
      logger.error({ err: error, hotelId }, '受信後の AI 解説を作れませんでした（前の解説が残ります）')
    })
    await generateAnalysisInsightsForHotel(client, hotelId, today).catch((error: unknown) => {
      logger.error({ err: error, hotelId }, '受信後の分析インサイトを作れませんでした（前のインサイトが残ります）')
    })
  }
}
