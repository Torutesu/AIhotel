import { recordIntegrationRunService } from './integrationRunService.js'
import { randomUUID } from 'node:crypto'
import { prisma } from '../lib/prisma.js'
import { config } from '../lib/config.js'
import { addUtcDays, todayJst } from '../lib/date.js'
import { recomputeForecastService } from './forecast/forecastService.js'
import { recomputeSimulationService } from './pricingService.js'
import { createKpiSnapshotService } from './dashboardService.js'
import { checkDataFreshnessService } from './dataFreshnessService.js'
import { evaluateAlertsService } from './alertRulesService.js'
import { createAgentClient } from './externalSignals/agent/collect.js'
import { generateAiCommentsForHotel } from './aiComments/generate.js'
import { generateAnalysisInsightsForHotel } from './aiComments/analysis.js'
import { logger } from '../utils/logger.js'

/** DB には入力を含み得るエラー本文を残さず、原因はサーバーログへ同じ照会IDで残す */
export function captureRecomputeFailureMessage(error: unknown, context: { captureId: string; hotelId: string }): string {
  const reference = randomUUID()
  logger.error({ err: error, captureId: context.captureId, hotelId: context.hotelId, reference }, '受信後の再計算に失敗しました')
  return `再計算に失敗しました。照会ID: ${reference}`
}

// A durable queue on the committed capture. Crashed workers can be reclaimed after the lease.
export async function processCaptureRecomputations() {
  const cutoff = new Date(Date.now() - 30 * 60_000)
  const pending = await prisma.reservationCapture.findMany({
    where: { status: 'APPLIED', hotel: { isActive: true, tenant: { isActive: true, OR: [{ trialExpiresAt: null }, { trialExpiresAt: { gt: new Date() } }] } },
      OR: [{ recomputeStatus: { in: ['PENDING', 'FAILED'] } }, { recomputeStatus: 'RUNNING', recomputeLease: { lt: cutoff } }] },
    orderBy: { capturedAt: 'asc' }, take: 50,
  })
  const results: Array<{ captureId: string; hotelId: string; ok: boolean }> = []
  for (const capture of pending) {
    const lease = new Date()
    // One worker per facility, across replicas. A transaction lock makes checking and claiming atomic.
    const claimed = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Hotel" WHERE id = ${capture.hotelId} FOR UPDATE`
      const busy = await tx.reservationCapture.findFirst({ where: { hotelId: capture.hotelId, recomputeStatus: 'RUNNING', recomputeLease: { gte: cutoff } } })
      if (busy) return false
      const claim = await tx.reservationCapture.updateMany({ where: { id: capture.id, OR: [{ recomputeStatus: { in: ['PENDING', 'FAILED'] } }, { recomputeStatus: 'RUNNING', recomputeLease: { lt: cutoff } }] }, data: { recomputeStatus: 'RUNNING', recomputeLease: lease } })
      return claim.count === 1
    })
    if (!claimed) continue
    try {
      await recomputeCapturedHotel(capture.hotelId, capture.stayTo)
      await recordIntegrationRunService({ tenantId: capture.tenantId, hotelId: capture.hotelId, integrationKeyId: null, kind: 'recompute', status: 'SUCCEEDED', message: '受信後の予測・着地・集計の再計算が完了しました' })
      await prisma.reservationCapture.updateMany({ where: { id: capture.id, recomputeLease: lease }, data: { recomputeStatus: 'SUCCEEDED', recomputeError: null } })
      results.push({ captureId: capture.id, hotelId: capture.hotelId, ok: true })
    } catch (error) {
      await recordIntegrationRunService({ tenantId: capture.tenantId, hotelId: capture.hotelId, integrationKeyId: null, kind: 'recompute', status: 'FAILED', message: '受信後の再計算に失敗しました。次のジョブで再試行します' }).catch(() => undefined)
      // 照会IDだけをDBへ残し、入力を含み得る本文は残さない。詳細は同じ照会IDのサーバーログで調べる
      const recomputeError = captureRecomputeFailureMessage(error, { captureId: capture.id, hotelId: capture.hotelId })
      await prisma.reservationCapture.updateMany({ where: { id: capture.id, recomputeLease: lease }, data: { recomputeStatus: 'FAILED', recomputeError } })
      results.push({ captureId: capture.id, hotelId: capture.hotelId, ok: false })
    }
  }
  return results
}

export async function recomputeCapturedHotel(hotelId: string, stayTo?: Date) {
  const today = todayJst(), year = today.getUTCFullYear(), month = today.getUTCMonth() + 1
  await checkDataFreshnessService(hotelId, today)
  // Cover the entire forward part of the snapshot, bounded by the import window.
  const horizon = stayTo && stayTo > addUtcDays(today, 90) ? new Date(Math.min(stayTo.getTime(), addUtcDays(today, 400).getTime())) : undefined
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
    await generateAiCommentsForHotel(client, hotelId, today)
    await generateAnalysisInsightsForHotel(client, hotelId, today)
  }
}
