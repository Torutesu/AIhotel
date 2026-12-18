import type { AlertSeverity, IntegrationRunStatus } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { config } from '../lib/config.js'
import { todayJst } from '../lib/date.js'
import { logger } from '../utils/logger.js'
import { isTrialExpired } from './authService.js'
import { notifyIntegrationIssue, type NotifierDeps } from './integrationNotifier.js'

/**
 * 受信の記録と通知（#141・#144 — P0-2）。
 *
 * - 連携キーの受け口が受けた取り込み1回ごと、と、取得 PC からの実行の報告1回ごとに IntegrationRun を1行残す
 * - 失敗・中断が届いたら、その日の最初の1回だけダッシュボードのアラートを立てて、運用担当・サポートに通知する
 * - 一定時間（INTEGRATION_STALE_HOURS）データが届かなければ、job integration-watch がアラートを立てて通知する。
 *   止まっている間は最初の1回だけ通知し、データが届いたら自動で解決する（台風で1週間止まっても毎時は鳴らさない）
 */

/** データの取り込み（「届いた」に数えるもの） */
export const INGEST_KINDS = ['reservations', 'otb', 'daily-data'] as const
export type IngestKind = (typeof INGEST_KINDS)[number]
/** 受け口で記録するもの（販売停止・団体・部屋タイプ別・チャネル別の実績・口コミなど、任意の種類は「届いた」には数えない） */
export type RecordedKind = IngestKind | 'site-controller-rates' | 'reservation-stage' | 'recompute' | 'room-closures' | 'groups' | 'ota-promotions' | 'competitor-prices' | 'booking-curve' | 'daily-room-data' | 'ota-channel-data' | 'review-scores'
export type IntegrationRunKind = RecordedKind | 'agent-report' | 'dgap-logon'

const KIND_LABELS: Record<IntegrationRunKind, string> = {
  reservations: '予約明細',
  'site-controller-rates': 'TLリンカーン料金ランク',
  'reservation-stage': '予約履歴の分割受信・確定',
  recompute: '受信後の再計算',
  otb: '予約数（OTB）',
  'daily-data': '日次実績',
  'daily-room-data': '部屋タイプ別の日次実績',
  'room-closures': '販売停止（故障部屋）',
  groups: '団体',
  'ota-promotions': 'OTA 販促',
  'competitor-prices': '競合価格',
  'booking-curve': '過去の予約積上',
  'ota-channel-data': 'チャネル別の日次実績',
  'review-scores': '口コミ評価点',
  'agent-report': 'DGAP の実行',
  'dgap-logon': 'DGAP のWindowsログオン監視',
}

export const RULE_INTEGRATION_STALE = 'INTEGRATION_STALE'
/** 失敗・中断のアラートの ruleKey は `INTEGRATION_FAILED:<種類>:<JST の日付>`。同じ種類の成功で解決する */
export const RULE_INTEGRATION_FAILED_PREFIX = 'INTEGRATION_FAILED:'

export function integrationFailedRuleKey(kind: string, day: string): string {
  return `${RULE_INTEGRATION_FAILED_PREFIX}${kind}:${day}`
}

/** メッセージは500文字まで（本文の値を入れないよう、呼び出し側は要約だけを渡す） */
const MAX_MESSAGE_LENGTH = 500

const formatJst = (d: Date) => d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })

export interface RecordIntegrationRunInput {
  tenantId: string
  hotelId: string
  integrationKeyId: string | null
  kind: IntegrationRunKind
  status: IntegrationRunStatus
  dryRun?: boolean
  rowCount?: number | null
  httpStatus?: number | null
  message?: string | null
  startedAt?: Date | null
  finishedAt?: Date | null
  clientIp?: string | null
}

export interface RunServiceDeps {
  notifier?: NotifierDeps
  /** 通知を待つか（テスト用。既定は待たない — 受け口の応答を通知の送信で遅らせない） */
  awaitNotify?: boolean
  now?: Date
}

/** ホテルの未解決のアラート（ruleKey ごと）を開く。すでに開いていれば内容だけ直す。新しく開いたら true */
export async function openIntegrationAlert(
  hotel: { id: string; tenantId: string },
  ruleKey: string,
  severity: AlertSeverity,
  title: string,
  message: string
): Promise<boolean> {
  const existing = await prisma.alert.findFirst({
    where: { hotelId: hotel.id, ruleKey, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    select: { id: true },
  })
  if (existing) {
    await prisma.alert.update({ where: { id: existing.id }, data: { title, message, severity } })
    return false
  }
  await prisma.alert.create({
    data: {
      tenantId: hotel.tenantId,
      hotelId: hotel.id,
      severity,
      // ダッシュボードに出るのはレベル5・4だけ（F-DASH-05）。データが止まると数字が信用できないので最上位
      level: 5,
      title,
      message,
      linkTab: 'settings',
      ruleKey,
    },
  })
  return true
}

export async function resolveIntegrationAlerts(
  hotelId: string,
  ruleKey: string | { startsWith: string }
): Promise<number> {
  const result = await prisma.alert.updateMany({
    where: { hotelId, ruleKey, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  })
  return result.count
}

async function sendNotice(hotelId: string, title: string, message: string, deps: RunServiceDeps) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { tenantId: true, name: true, tenant: { select: { name: true } } },
  })
  if (!hotel) return
  const dgap = config.DGAP_SETTINGS.find(x => x.hotelId === hotelId && x.tenantId === hotel.tenantId)
  const delivery = title.startsWith('DGAP') ? {
    ...deps.notifier, emails: deps.notifier?.emails ?? [...new Set(dgap?.emails ?? [])], webhookUrl: '',
  } : deps.notifier
  const task = notifyIntegrationIssue({ hotelName: hotel.name, tenantName: hotel.tenant.name, title, message }, delivery)
  if (deps.awaitNotify) {
    await task
  } else {
    task.catch((error) => logger.warn({ err: error }, '連携の異常の通知に失敗しました'))
  }
}

/**
 * 受信を1回記録する。失敗・中断なら種類ごとにその日の最初の1回だけアラートと通知する。
 * 成功なら、同じ種類の失敗・中断のアラート（前日以前のものも）と、取り込みなら「届いていない」アラートを解決する。
 * 解決したあとにまた失敗したら、新しいアラートとして通知する
 */
export async function recordIntegrationRunService(
  input: RecordIntegrationRunInput,
  deps: RunServiceDeps = {}
): Promise<{ id: string; alertCreated: boolean; staleResolved: number; failedResolved: number }> {
  const message = input.message ? input.message.slice(0, MAX_MESSAGE_LENGTH) : null
  const run = await prisma.integrationRun.create({
    data: {
      tenantId: input.tenantId,
      hotelId: input.hotelId,
      integrationKeyId: input.integrationKeyId,
      kind: input.kind,
      status: input.status,
      dryRun: input.dryRun ?? false,
      rowCount: input.rowCount ?? null,
      httpStatus: input.httpStatus ?? null,
      message,
      startedAt: input.startedAt ?? null,
      finishedAt: input.finishedAt ?? null,
      clientIp: input.clientIp ?? null,
    },
    select: { id: true, createdAt: true },
  })

  // 試行（dryRun）は運用の状態を変えない
  if (input.dryRun) return { id: run.id, alertCreated: false, staleResolved: 0, failedResolved: 0 }

  const hotel = { id: input.hotelId, tenantId: input.tenantId }
  if (input.status === 'SUCCEEDED') {
    // 分割取り込みの 202 は本文を預かっただけで、予約・推移はまだ確定していない。
    // 「届いた」・「失敗が直った」に数えるのは最後の chunk が確定したとき（200）だけにする
    const completed = input.httpStatus !== 202
    const staleResolved = completed && (INGEST_KINDS as readonly string[]).includes(input.kind)
      ? await resolveIntegrationAlerts(input.hotelId, RULE_INTEGRATION_STALE)
      : 0
    const failedResolved = completed
      ? await resolveIntegrationAlerts(input.hotelId, {
          startsWith: `${RULE_INTEGRATION_FAILED_PREFIX}${input.kind}:`,
        })
      : 0
    return { id: run.id, alertCreated: false, staleResolved, failedResolved }
  }

  const day = todayJst(deps.now ?? run.createdAt).toISOString().slice(0, 10)
  const title = input.kind === 'dgap-logon' ? 'DGAP のWindowsログオンを確認してください' : input.status === 'ABORTED' ? '取得 PC が取得を中止しました' : 'データの取り込みに失敗しました'
  const detail = message ? `：${message}` : ''
  const alertMessage = `${KIND_LABELS[input.kind]}${detail}（${formatJst(run.createdAt)}）。同じ日の2回目以降は通知しません。次に成功すると自動で解決します。`
  const alertCreated = await openIntegrationAlert(
    hotel,
    integrationFailedRuleKey(input.kind, day),
    'YELLOW',
    title,
    alertMessage
  )
  if (alertCreated) await sendNotice(input.hotelId, title, alertMessage, deps)
  return { id: run.id, alertCreated, staleResolved: 0, failedResolved: 0 }
}

export interface IntegrationRunsView {
  latestTl: { receiptId: string; capturedAt: Date; receivedAt: Date; rateGroupCode: string; stayFrom: string; stayTo: string } | null
  /** 最後に取り込みが届いた日時（試行を除く） */
  lastReceivedAt: Date | null
  lastReceivedByKind: Record<IngestKind, Date | null>
  /** PC からの最後の報告 */
  lastReport: { status: IntegrationRunStatus; at: Date; message: string | null } | null
  staleHours: number
  /** 連携キーがあり、staleHours を超えて届いていない */
  stale: boolean
  /** 有効な連携キーがあるか（無ければ届かないのは当然なので stale にしない） */
  hasActiveKey: boolean
  runs: Array<{
    id: string
    kind: string
    status: IntegrationRunStatus
    dryRun: boolean
    rowCount: number | null
    httpStatus: number | null
    message: string | null
    startedAt: Date | null
    finishedAt: Date | null
    clientIp: string | null
    createdAt: Date
    integrationKeyName: string | null
  }>
}

const activeKeyWhere = (now: Date) => ({
  revokedAt: null,
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
})

async function lastSuccessAt(hotelId: string, kinds: readonly string[]): Promise<Date | null> {
  const run = await prisma.integrationRun.findFirst({
    where: { hotelId, status: 'SUCCEEDED', dryRun: false, kind: { in: [...kinds] }, NOT: { kind: 'reservations', httpStatus: 202 } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })
  return run?.createdAt ?? null
}

/** いつから届いていないかの起点（最後の成功。一度も無ければ最初の有効な鍵の発行日時） */
function staleSince(lastReceivedAt: Date | null, firstKeyCreatedAt: Date | null): Date | null {
  return lastReceivedAt ?? firstKeyCreatedAt
}

const isStale = (since: Date | null, now: Date, hours: number) =>
  since !== null && now.getTime() - since.getTime() > hours * 3_600_000

/** 受信の記録（設定タブ）。新しい順に limit 件と、最後に届いた日時 */
export async function getIntegrationRunsService(
  hotelId: string,
  limit: number,
  now: Date = new Date()
): Promise<IntegrationRunsView> {
  const hotel = await prisma.hotel.findUniqueOrThrow({ where: { id: hotelId }, select: { tenantId: true, scRateGroupCode: true } })
  const [runs, lastReceivedAt, byKind, lastReport, firstKey, tl] = await Promise.all([
    prisma.integrationRun.findMany({
      where: { hotelId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        kind: true,
        status: true,
        dryRun: true,
        rowCount: true,
        httpStatus: true,
        message: true,
        startedAt: true,
        finishedAt: true,
        clientIp: true,
        createdAt: true,
        integrationKey: { select: { name: true } },
      },
    }),
    lastSuccessAt(hotelId, INGEST_KINDS),
    Promise.all(INGEST_KINDS.map((kind) => lastSuccessAt(hotelId, [kind]))),
    prisma.integrationRun.findFirst({
      where: { hotelId, kind: 'agent-report', dryRun: false },
      orderBy: { createdAt: 'desc' },
      select: { status: true, createdAt: true, message: true },
    }),
    prisma.integrationKey.findFirst({
      where: { hotelId, ...activeKeyWhere(now) },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    // Use the same group and aggregate room scope as the ALL calendar. A retry is not a new observation.
    hotel.scRateGroupCode ? prisma.siteControllerCapture.findFirst({
      where: { tenantId: hotel.tenantId, hotelId, source: 'TL_LINCOLN', roomTypeCode: '', rateGroupCode: hotel.scRateGroupCode },
      orderBy: [{ capturedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, createdAt: true, capturedAt: true, rateGroupCode: true, stayFrom: true, stayTo: true },
    }) : null,
  ])

  const staleHours = config.INTEGRATION_STALE_HOURS
  return {
    latestTl: tl ? { receiptId: tl.id, capturedAt: tl.capturedAt, receivedAt: tl.createdAt, rateGroupCode: tl.rateGroupCode,
      stayFrom: tl.stayFrom.toISOString().slice(0, 10), stayTo: tl.stayTo.toISOString().slice(0, 10) } : null,
    lastReceivedAt,
    lastReceivedByKind: Object.fromEntries(INGEST_KINDS.map((kind, i) => [kind, byKind[i]])) as Record<IngestKind, Date | null>,
    lastReport: lastReport ? { status: lastReport.status, at: lastReport.createdAt, message: lastReport.message } : null,
    staleHours,
    stale: !config.TL_OBSERVATION_BINDINGS.some(b => b.hotelId === hotelId) && firstKey !== null && isStale(staleSince(lastReceivedAt, firstKey.createdAt), now, staleHours),
    hasActiveKey: firstKey !== null,
    runs: runs.map(({ integrationKey, ...run }) => ({ ...run, integrationKeyName: integrationKey?.name ?? null })),
  }
}

/**
 * 届いていないホテルを探して、アラートと通知を出す（job integration-watch。1時間ごとを想定）。
 * 対象は有効な連携キーがあるホテルだけ（手で取り込むホテルは対象外）
 */
export async function checkStaleIntegrationsService(
  deps: RunServiceDeps = {}
): Promise<{ checked: number; stale: number; notified: number; resolved: number }> {
  const now = deps.now ?? new Date()
  const hours = config.INTEGRATION_STALE_HOURS
  const keys = await prisma.integrationKey.findMany({
    where: { ...activeKeyWhere(now), hotel: { isActive: true }, tenant: { isActive: true } },
    select: { hotelId: true, tenantId: true, createdAt: true, tenant: { select: { trialExpiresAt: true } } },
    orderBy: { createdAt: 'asc' },
  })

  // ホテルごとに、最初に発行した有効な鍵
  const hotels = new Map<string, { tenantId: string; firstKeyCreatedAt: Date }>()
  for (const key of keys) {
    if (isTrialExpired(key.tenant, now) || config.TL_OBSERVATION_BINDINGS.some(b => b.hotelId === key.hotelId)) continue
    if (!hotels.has(key.hotelId)) hotels.set(key.hotelId, { tenantId: key.tenantId, firstKeyCreatedAt: key.createdAt })
  }

  let stale = 0
  let notified = 0
  let resolved = 0
  for (const [hotelId, { tenantId, firstKeyCreatedAt }] of hotels) {
    try {
      const lastReceivedAt = await lastSuccessAt(hotelId, INGEST_KINDS)
      const since = staleSince(lastReceivedAt, firstKeyCreatedAt)
      if (!isStale(since, now, hours)) {
        resolved += await resolveIntegrationAlerts(hotelId, RULE_INTEGRATION_STALE)
        continue
      }
      stale += 1
      const elapsedHours = Math.floor((now.getTime() - since!.getTime()) / 3_600_000)
      const title = 'PMS のデータが届いていません'
      const message = lastReceivedAt
        ? `最後に届いたのは ${formatJst(lastReceivedAt)}（${elapsedHours}時間前）です。取得 PC・回線・PMS の状態を確認してください。表示している数字は、最後に届いた時点のものです。`
        : `連携キーを発行してから（${formatJst(firstKeyCreatedAt)}）、まだデータが一度も届いていません。取得 PC の設定を確認してください。`
      const created = await openIntegrationAlert({ id: hotelId, tenantId }, RULE_INTEGRATION_STALE, 'RED', title, message)
      if (created) {
        notified += 1
        await sendNotice(hotelId, title, message, { ...deps, awaitNotify: true })
      }
    } catch (error) {
      logger.error({ err: error, hotelId }, '受信の監視に失敗しました')
    }
  }
  return { checked: hotels.size, stale, notified, resolved }
}

/** 保持期間を過ぎた受信の記録を消す（日次バッチ） */
export async function purgeOldIntegrationRunsService(
  retentionDays: number,
  now: Date = new Date()
): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000)
  const result = await prisma.integrationRun.deleteMany({ where: { createdAt: { lt: cutoff } } })
  return { deleted: result.count }
}
