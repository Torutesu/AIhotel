import { prisma } from '../../../lib/prisma.js'
import { config } from '../../../lib/config.js'
import { todayJst } from '../../../lib/date.js'
import { logger } from '../../../utils/logger.js'
import type { ExternalSignalStep, HotelForSignals } from '../job.js'
import { collectExternalFactors, createAgentClient, type MessagesClient } from './collect.js'
import { saveAgentFindings } from './save.js'

// 外部要因ジョブのホテルごとの段（D-13）。ANTHROPIC_API_KEY が無ければ段ごと外す（何もしない）。
// 同じホテルは EXTERNAL_AGENT_INTERVAL_DAYS 日に1回だけ集める（Web 検索とトークンの費用を抑える）。
// 実行ごとに ExternalAgentRun を残す（検索回数・トークン数・保存件数・失敗の理由）。

const DAY_MS = 86_400_000
/** running のまま残った実行を、プロセス中断とみなして失敗に戻すまでの時間 */
export const EXTERNAL_AGENT_RUN_STALE_MS = 2 * 3_600_000
/** 実行記録を残す日数。受信の記録と同じく1年＋余裕を残す */
export const EXTERNAL_AGENT_RUN_RETENTION_DAYS = 400
/** 最初の削除でも長時間実行にならないよう、1回の削除を分ける件数 */
export const EXTERNAL_AGENT_RUN_PURGE_BATCH_SIZE = 1000

export async function runAgentForHotel(
  client: MessagesClient,
  hotel: HotelForSignals,
  now: Date = new Date()
): Promise<'skipped' | 'succeeded' | 'failed'> {
  // Claude API を呼ぶ前の確認と実行行の作成だけをホテル単位で直列化する。
  // 直列化しないと、日次バッチの多重起動や手動再実行が同時に動いたとき、
  // 同じ収集に対して複数の実行行と API 費用が発生しうる
  const run = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('external-agent-run'), hashtext(${hotel.id}))`
    const staleBefore = new Date(now.getTime() - EXTERNAL_AGENT_RUN_STALE_MS)
    await tx.externalAgentRun.updateMany({
      where: { hotelId: hotel.id, status: 'running', startedAt: { lt: staleBefore } },
      data: { status: 'failed', finishedAt: now, errorMessage: '実行が中断されたため失敗として記録しました' },
    })
    // running→succeeded の更新が2回の読み取りの間に入ると、どちらの条件にも当たらない瞬間がある。
    // その隙間で重複起動しないよう、成功済みと実行中の確認は1クエリにする
    const existing = await tx.externalAgentRun.findFirst({
      where: {
        hotelId: hotel.id,
        OR: [
          {
            status: 'succeeded',
            startedAt: { gte: new Date(now.getTime() - config.EXTERNAL_AGENT_INTERVAL_DAYS * DAY_MS) },
          },
          { status: 'running', startedAt: { gte: staleBefore } },
        ],
      },
      select: { id: true },
    })
    if (existing) return null
    return tx.externalAgentRun.create({
      data: { tenantId: hotel.tenantId, hotelId: hotel.id, model: config.EXTERNAL_AGENT_MODEL, startedAt: now },
    })
  })
  if (!run) return 'skipped'

  try {
    const collected = await collectExternalFactors(client, hotel, todayJst(now))
    const saved = await prisma.$transaction(async (tx) => {
      // 古い running を中断とみなした再実行が先に入ったときは、この収集結果を保存しない。
      // 実行行を保存の完了までロックし、状態の確認と結果の保存を切り離さない
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status" FROM "ExternalAgentRun" WHERE "id" = ${run.id} FOR UPDATE
      `
      if (locked[0]?.status !== 'running') return null
      const savedFindings = await saveAgentFindings(hotel, collected.findings, tx)
      await tx.externalAgentRun.update({
        where: { id: run.id },
        data: {
          status: 'succeeded',
          finishedAt: new Date(),
          model: collected.model,
          webSearches: collected.webSearches,
          inputTokens: collected.inputTokens,
          outputTokens: collected.outputTokens,
          eventsSaved: savedFindings.events,
          openingsSaved: savedFindings.openings,
          signalsSaved: savedFindings.signals,
        },
      })
      return savedFindings
    })
    if (!saved) {
      logger.info({ hotelId: hotel.id }, '外部要因エージェント: 再実行へ譲ったため結果を保存しませんでした')
      return 'skipped'
    }
    logger.info({ hotelId: hotel.id, ...saved, dropped: collected.dropped, webSearches: collected.webSearches }, '外部要因エージェント: 保存しました')
    return 'succeeded'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await prisma.externalAgentRun.update({
      where: { id: run.id },
      data: { status: 'failed', finishedAt: new Date(), errorMessage: message.slice(0, 1000) },
    })
    logger.error({ hotelId: hotel.id, error: message }, '外部要因エージェントが失敗しました')
    return 'failed'
  }
}

/** 保持期間を過ぎた外部要因エージェントの実行記録を消す（日次バッチ） */
export async function purgeOldExternalAgentRunsService(now: Date = new Date()): Promise<{ deleted: number }> {
  const where = { startedAt: { lt: new Date(now.getTime() - EXTERNAL_AGENT_RUN_RETENTION_DAYS * DAY_MS) } }
  let deleted = 0
  for (;;) {
    const rows = await prisma.externalAgentRun.findMany({
      where,
      select: { id: true },
      take: EXTERNAL_AGENT_RUN_PURGE_BATCH_SIZE,
    })
    if (rows.length === 0) break
    const result = await prisma.externalAgentRun.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })
    deleted += result.count
    if (rows.length < EXTERNAL_AGENT_RUN_PURGE_BATCH_SIZE) break
  }
  return { deleted }
}

export function externalAgentStep(hotels: HotelForSignals[], client: MessagesClient | null = createAgentClient()): ExternalSignalStep | null {
  if (!client) return null
  return {
    key: 'agent',
    async run() {
      const counts = { succeeded: 0, skipped: 0, failed: 0 }
      for (const hotel of hotels) {
        // 実行記録の読み書きで DB の例外が出ても、残りのホテルは続ける
        try {
          counts[await runAgentForHotel(client, hotel)]++
        } catch (error) {
          counts.failed++
          logger.error({ hotelId: hotel.id, error: error instanceof Error ? error.message : String(error) }, '外部要因エージェントの実行記録を残せませんでした')
        }
      }
      return { ok: counts.failed === 0, summary: counts }
    },
  }
}
