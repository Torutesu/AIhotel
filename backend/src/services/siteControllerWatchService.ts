import { config } from '../lib/config.js'
import { prisma } from '../lib/prisma.js'
import { logger } from '../utils/logger.js'
import { markNoticeUndelivered, tlObservationScope, openIntegrationAlertTx, resolveIntegrationAlertsTx, withIntegrationAlertWrite, type RunServiceDeps } from './integrationRunService.js'
import { notifyIntegrationIssue } from './integrationNotifier.js'

export const RULE_TL_CAPTURE_STALE = 'TL_CAPTURE_STALE'

const tlActive = { kind: 'SITE_CONTROLLER', product: 'TLリンカーン', status: 'ACTIVE' } as const
const formatJst = (date: Date) => date.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })

/** 運用中のTLだけを対象とし、実際の取得日時で監視する。受信し直した古い取得は監視を回復させない。 */
export async function checkSiteControllerWatchService(deps: RunServiceDeps = {}) {
  const now = deps.now ?? new Date()
  const hours = config.INTEGRATION_STALE_HOURS
  const activeTenant = { isActive: true, OR: [{ trialExpiresAt: null }, { trialExpiresAt: { gt: now } }] }

  const integrations = await prisma.hotelIntegration.findMany({
    where: { ...tlActive, tenant: activeTenant, hotel: { isActive: true } },
    select: {
      tenantId: true,
      hotelId: true,
      updatedAt: true,
      hotel: { select: { name: true, scRateGroupCode: true } },
      tenant: { select: { name: true } },
    },
  })

  const inactive = await prisma.alert.updateMany({
    where: {
      ruleKey: RULE_TL_CAPTURE_STALE,
      status: { in: ['OPEN', 'ACKNOWLEDGED'] },
      OR: [
        { hotel: { isActive: false } },
        { tenant: { isActive: false } },
        { tenant: { trialExpiresAt: { lte: now } } },
        { hotel: { hotelIntegrations: { none: tlActive } } },
      ],
    },
    data: { status: 'RESOLVED', resolvedAt: now },
  })

  let stale = 0
  let opened = 0
  let resolved = inactive.count
  let failed = 0

  for (const { tenantId, hotelId, updatedAt, hotel, tenant } of integrations) {
    try {
      const outcome = await withIntegrationAlertWrite(hotelId, async (tx) => {
        // 最新の取得を読んでから開閉までを確定処理と同じ鍵で直列化する。
        // 直列化しないと、判定のあとに届いた capture があるのに古い判定で通知する
        const { rateGroupCode, roomTypeCode } = tlObservationScope(tenantId, hotelId, hotel.scRateGroupCode)
        const latest = rateGroupCode ? await tx.siteControllerCapture.findFirst({
          where: { tenantId, hotelId, source: 'TL_LINCOLN', rateGroupCode, roomTypeCode, capturedAt: { lte: now } },
          orderBy: { capturedAt: 'desc' },
          select: { capturedAt: true },
        }) : null

        const checkpoint = latest?.capturedAt ?? updatedAt
        if (rateGroupCode && now.getTime() - checkpoint.getTime() <= hours * 3_600_000) {
          return {
            fresh: true,
            resolvedCount: await resolveIntegrationAlertsTx(tx, hotelId, RULE_TL_CAPTURE_STALE),
            created: false,
            title: null,
            message: null,
          }
        }

        const title = rateGroupCode ? 'TLリンカーンの料金ランクが届いていません' : 'TLリンカーンの料金グループが未設定です'
        const message = !rateGroupCode ? '設定でTLリンカーンの表示対象料金グループを指定してください。' :
          latest ? `対象料金グループの最後の取得は ${formatJst(latest.capturedAt)} です。取得PC、ログイン、回線を確認してください。` :
            '対象料金グループで、運用開始後に確定した取得がありません。取得PCの設定を確認してください。'
        return {
          fresh: false,
          resolvedCount: 0,
          created: await openIntegrationAlertTx(tx, { id: hotelId, tenantId }, RULE_TL_CAPTURE_STALE, 'RED', title, message),
          title,
          message,
        }
      })
      resolved += outcome.resolvedCount
      if (outcome.fresh) continue

      stale += 1
      if (outcome.created && outcome.title && outcome.message) {
        opened += 1
        const sent = await notifyIntegrationIssue({ hotelName: hotel.name, tenantName: tenant.name, title: outcome.title, message: outcome.message }, deps.notifier)
        if (sent.undelivered) await markNoticeUndelivered(hotelId, RULE_TL_CAPTURE_STALE)
      }
    } catch (error) {
      failed += 1
      logger.error({ err: error, hotelId }, 'TLリンカーンの受信監視に失敗しました')
    }
  }

  return { checked: integrations.length, stale, opened, resolved, failed }
}
