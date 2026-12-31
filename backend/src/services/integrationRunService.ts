import { watchFormat } from './dgapPolicy.js'
import { Prisma, type AlertSeverity, type IntegrationRunStatus } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { config } from '../lib/config.js'
import { todayJst } from '../lib/date.js'
import { logger } from '../utils/logger.js'
import { isTrialExpired } from './authService.js'
import { dgapMailer, mailer } from '../lib/mailer.js'
import { notifyIntegrationIssue, type NotifierDeps } from './integrationNotifier.js'
import { RULE_COMPETITOR_MOVE } from './competitorRates/monitoring.js'

/**
 * 受信の記録と通知（#141・#144 — P0-2）。
 *
 * - 連携キーの受け口が受けた取り込み1回ごと、と、取得 PC からの実行の報告1回ごとに IntegrationRun を1行残す
 * - 失敗・中断が届いたら、その日の最初の1回だけダッシュボードのアラートを立てて、運用担当・サポートに通知する
 * - 一定時間（INTEGRATION_STALE_HOURS）データが届かなければ、job integration-watch がアラートを立てて通知する。
 *   止まっている間は最初の1回だけ通知し、データが届いたら自動で解決する（台風で1週間止まっても毎時は鳴らさない）
 * - 受信の記録・アラートの開閉・監視の判定はホテル単位で直列化し、届いた直後に古い判定で開き直さない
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
  /** すでに確定済み・古い取得の送り直しなど、新しいデータが入っていない成功。記録だけ残し、アラートは解決しない */
  noNewData?: boolean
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

type AlertDb = Prisma.TransactionClient | typeof prisma

export async function lockIntegrationAlertWrite(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('integration-alert-write'), hashtext(${hotelId}))`
}

/** ホテル単位で、受信・監視の判定・アラート開閉を1つのトランザクションに入れて直列化する */
export async function withIntegrationAlertWrite<T>(
  hotelId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockIntegrationAlertWrite(tx, hotelId)
    return fn(tx)
  })
}

export async function openIntegrationAlertTx(
  tx: Prisma.TransactionClient,
  hotel: { id: string; tenantId: string },
  ruleKey: string,
  severity: AlertSeverity,
  title: string,
  message: string
): Promise<boolean> {
  const existing = await tx.alert.findFirst({
    where: { hotelId: hotel.id, ruleKey, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    select: { id: true },
  })
  if (existing) {
    await tx.alert.update({ where: { id: existing.id }, data: { title, message, severity } })
    return false
  }
  // 呼び出し側は必ずホテル単位の advisory lock を取る。同じ ruleKey の未解決アラートには
  // 部分ユニーク索引もあり、同時に届いた失敗で2件は作られない
  await tx.alert.create({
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
      notifiedAt: new Date(),
    },
  })
  return true
}

/** ホテルの未解決のアラート（ruleKey ごと）を開く。すでに開いていれば内容だけ直す。新しく開いたら true */
export async function openIntegrationAlert(
  hotel: { id: string; tenantId: string },
  ruleKey: string,
  severity: AlertSeverity,
  title: string,
  message: string
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await lockIntegrationAlertWrite(tx, hotel.id)
    return openIntegrationAlertTx(tx, hotel, ruleKey, severity, title, message)
  })
}

export async function resolveIntegrationAlertsTx(
  tx: Prisma.TransactionClient,
  hotelId: string,
  ruleKey: string | { startsWith: string }
): Promise<number> {
  const result = await tx.alert.updateMany({
    where: { hotelId, ruleKey, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  })
  return result.count
}

export async function resolveIntegrationAlerts(
  hotelId: string,
  ruleKey: string | { startsWith: string }
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await lockIntegrationAlertWrite(tx, hotelId)
    return resolveIntegrationAlertsTx(tx, hotelId, ruleKey)
  })
}

/** 送れなかった通知に印を付ける（次の監視で送り直す） */
export async function markNoticeUndelivered(hotelId: string, ruleKey: string): Promise<void> {
  await prisma.alert.updateMany({
    where: { hotelId, ruleKey, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    data: { notifiedAt: null },
  })
}

/** DGAP の施設の宛先へ送る種類。予約の取込・確定・再計算の失敗も、通常のメールが無効な構成で誰にも届かないことがないようにする */
const DGAP_NOTICE_KINDS = new Set<string>(['agent-report', 'dgap-logon', 'reservations', 'reservation-stage', 'recompute'])

/**
 * 前の通知がどこにも届かなかったアラートを送り直す（監視の実行ごと）。
 * 送る前に notifiedAt を入れて取り合い、2つの監視が同時に動いても1回だけ送る
 */
async function resendUndeliveredNotices(deps: RunServiceDeps): Promise<number> {
  const pending = await prisma.alert.findMany({
    where: {
      status: 'OPEN',
      notifiedAt: null,
      hotel: { isActive: true },
      tenant: { isActive: true },
      OR: [{ ruleKey: { in: [RULE_INTEGRATION_STALE, 'TL_CAPTURE_STALE'] } }, { ruleKey: { startsWith: RULE_INTEGRATION_FAILED_PREFIX } }],
    },
    select: { id: true, tenantId: true, hotelId: true, ruleKey: true, title: true, message: true },
  })
  let sent = 0
  for (const alert of pending) {
    const claimed = await prisma.alert.updateMany({ where: { id: alert.id, status: 'OPEN', notifiedAt: null }, data: { notifiedAt: new Date() } })
    if (claimed.count === 0) continue
    const ruleKey = alert.ruleKey!
    const useDgap = ruleKey === RULE_INTEGRATION_STALE
      ? Boolean(watchStart(alert.tenantId, alert.hotelId))
      : DGAP_NOTICE_KINDS.has(ruleKey.split(':')[1])
    await sendNotice(alert.hotelId, ruleKey, alert.title, alert.message, { ...deps, awaitNotify: true }, useDgap)
    sent += 1
  }
  return sent
}

async function sendNotice(hotelId: string, ruleKey: string, title: string, message: string, deps: RunServiceDeps, useDgapDelivery = false) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { tenantId: true, name: true, tenant: { select: { name: true } } },
  })
  if (!hotel) return
  const dgap = config.DGAP_SETTINGS.find(x => x.hotelId === hotelId && x.tenantId === hotel.tenantId)
  // 予約の取込などは、DGAP の設定が無い施設では通常の宛先のまま。DGAP の宛先へ切り替えるのは通常のメールが無効なときだけ
  const kind = ruleKey.split(':')[1]
  const dedicated = kind === undefined || kind === 'agent-report' || kind === 'dgap-logon'
  const delivery = useDgapDelivery && !dedicated ? (
    dgap && !deps.notifier && !mailer.enabled ? { mailer: dgapMailer, emails: [...new Set(dgap.emails)] } : deps.notifier
  ) : useDgapDelivery ? {
    ...deps.notifier, mailer: deps.notifier?.mailer ?? dgapMailer, emails: deps.notifier?.emails ?? [...new Set(dgap?.emails ?? [])], webhookUrl: '',
  } : deps.notifier
  const task = notifyIntegrationIssue({ hotelName: hotel.name, tenantName: hotel.tenant.name, title, message }, delivery).then(async (result) => {
    if (result.undelivered) await markNoticeUndelivered(hotelId, ruleKey)
  })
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
  const outcome = await prisma.$transaction(async (tx) => {
    // 受信の記録とアラートの開閉をホテル単位で直列化する。直列化しないと、
    // 届いたデータの成功と「届いていない」監視が重なったとき、古い判定のアラートが成功のあとに開いて残る
    await lockIntegrationAlertWrite(tx, input.hotelId)
    const run = await tx.integrationRun.create({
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
    if (input.dryRun) return { id: run.id, alertCreated: false, staleResolved: 0, failedResolved: 0, notice: null }

    const hotel = { id: input.hotelId, tenantId: input.tenantId }
    if (input.status === 'SUCCEEDED') {
      // 分割取り込みの 202 は本文を預かっただけで、予約・推移はまだ確定していない。
      // 「届いた」・「失敗が直った」に数えるのは最後の chunk が確定したとき（200）だけにする
      // 確定済みの再送・古い取得の保管（noNewData）も、失敗した日のデータが入ったことにはならない
      const completed = input.httpStatus !== 202 && !input.noNewData
      const staleResolved = !watchStart(input.tenantId, input.hotelId) && completed && (INGEST_KINDS as readonly string[]).includes(input.kind)
        ? await resolveIntegrationAlertsTx(tx, input.hotelId, RULE_INTEGRATION_STALE)
        : 0
      const failedResolved = completed
        ? await resolveIntegrationAlertsTx(tx, input.hotelId, {
            startsWith: `${RULE_INTEGRATION_FAILED_PREFIX}${input.kind}:`,
          })
        : 0
      return { id: run.id, alertCreated: false, staleResolved, failedResolved, notice: null }
    }

    const day = todayJst(deps.now ?? run.createdAt).toISOString().slice(0, 10)
    const title = input.kind === 'dgap-logon' ? 'DGAP のWindowsログオンを確認してください' : input.status === 'ABORTED' ? '取得 PC が取得を中止しました' : 'データの取り込みに失敗しました'
    const detail = message ? `：${message}` : ''
    const alertMessage = `${KIND_LABELS[input.kind]}${detail}（${formatJst(run.createdAt)}）。同じ日の2回目以降は通知しません。次に成功すると自動で解決します。`
    const alertCreated = await openIntegrationAlertTx(
      tx,
      hotel,
      integrationFailedRuleKey(input.kind, day),
      'YELLOW',
      title,
      alertMessage
    )
    return {
      id: run.id,
      alertCreated,
      staleResolved: 0,
      failedResolved: 0,
      notice: alertCreated ? { ruleKey: integrationFailedRuleKey(input.kind, day), title, message: alertMessage, useDgapDelivery: DGAP_NOTICE_KINDS.has(input.kind) } : null,
    }
  })
  if (outcome.notice) await sendNotice(input.hotelId, outcome.notice.ruleKey, outcome.notice.title, outcome.notice.message, deps, outcome.notice.useDgapDelivery)
  const { notice: _notice, ...result } = outcome
  return result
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

async function lastSuccessAt(hotelId: string, kinds: readonly string[], db: AlertDb = prisma): Promise<Date | null> {
  const run = await db.integrationRun.findFirst({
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

// TLと予約の併用時は、TLが届いても予約未着の監視を継続する。
function isTlOnly(tenantId: string, hotelId: string) {
  return config.TL_OBSERVATION_BINDINGS.some(b =>
    b.tenantId === tenantId && b.hotelId === hotelId && b.allowReservationSnapshots !== true)
}

function watchStart(tenantId: string, hotelId: string) {
  const value = config.DGAP_SETTINGS.find(s => s.tenantId === tenantId && s.hotelId === hotelId)?.reservationWatchFrom
  return value ? new Date(value) : null
}

// 確定済みの当該施設の観測だけを採用し、再送・別経路の成功で復旧扱いにしない。
async function lastObservation(db: AlertDb, tenantId: string, hotelId: string, start: Date, now: Date) {
  const row = await db.reservationCapture.findFirst({
    where: { tenantId, hotelId, format: watchFormat(tenantId, hotelId), status: 'APPLIED', committedAt: { lte: now },
      capturedAt: { gte: start, lte: now } },
    select: { capturedAt: true }, orderBy: { capturedAt: 'desc' },
  })
  return row?.capturedAt ?? null
}

/** 受信の記録（設定タブ）。新しい順に limit 件と、最後に届いた日時 */
export async function getIntegrationRunsService(
  hotelId: string,
  limit: number,
  now: Date = new Date()
): Promise<IntegrationRunsView> {
  const hotel = await prisma.hotel.findUniqueOrThrow({ where: { id: hotelId }, select: { tenantId: true, scRateGroupCode: true } })
  const start = watchStart(hotel.tenantId, hotelId)
  const tlScope = tlObservationScope(hotel.tenantId, hotelId, hotel.scRateGroupCode)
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
    start ? lastObservation(prisma, hotel.tenantId, hotelId, start, now) : lastSuccessAt(hotelId, INGEST_KINDS),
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

    tlScope.rateGroupCode ? prisma.siteControllerCapture.findFirst({
      where: { tenantId: hotel.tenantId, hotelId, source: 'TL_LINCOLN', roomTypeCode: tlScope.roomTypeCode, rateGroupCode: tlScope.rateGroupCode, capturedAt: { lte: now } },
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
    stale: start ? isStale(lastReceivedAt ?? start, now, staleHours) : !isTlOnly(hotel.tenantId, hotelId) && firstKey !== null && isStale(staleSince(lastReceivedAt, firstKey.createdAt), now, staleHours),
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
): Promise<{ checked: number; stale: number; notified: number; resolved: number; failed: number }> {
  const now = deps.now ?? new Date()
  const hours = config.INTEGRATION_STALE_HOURS
  await resendUndeliveredNotices(deps).catch((error) => logger.error({ err: error }, '届かなかった通知の送り直しに失敗しました'))
  const keys = await prisma.integrationKey.findMany({
    where: { ...activeKeyWhere(now), hotel: { isActive: true }, tenant: { isActive: true } },
    select: { hotelId: true, tenantId: true, createdAt: true, tenant: { select: { trialExpiresAt: true } } },
    orderBy: { createdAt: 'asc' },
  })

  // ホテルごとに、最初に発行した有効な鍵
  const hotels = new Map<string, { tenantId: string; firstKeyCreatedAt: Date }>()
  for (const key of keys) {
    if (isTrialExpired(key.tenant, now) || isTlOnly(key.tenantId, key.hotelId)) continue
    if (!hotels.has(key.hotelId)) hotels.set(key.hotelId, { tenantId: key.tenantId, firstKeyCreatedAt: key.createdAt })
  }

  // 明示した開始日以降は未発行・失効した鍵による初回未着も検知する。
  for (const setting of config.DGAP_SETTINGS) {
    const start = watchStart(setting.tenantId, setting.hotelId)
    if (!start) continue
    const { hotelId, tenantId } = setting
    hotels.delete(hotelId)
    if (start > now) continue
    const active = await prisma.hotel.findFirst({
      where: { id: hotelId, tenantId, isActive: true, tenant: { isActive: true,
        OR: [{ trialExpiresAt: null }, { trialExpiresAt: { gt: now } }] } },
      select: { id: true },
    })
    if (active) hotels.set(hotelId, { tenantId, firstKeyCreatedAt: start })
  }

  let stale = 0
  let notified = 0
  let resolved = 0
  let failed = 0
  for (const [hotelId, { tenantId, firstKeyCreatedAt }] of hotels) {
    try {
      const start = watchStart(tenantId, hotelId)
      const outcome = await prisma.$transaction(async (tx) => {
        // 最後の成功を読んでからアラートを開閉するまでを、受信の記録と同じ鍵で直列化する
        await lockIntegrationAlertWrite(tx, hotelId)
        const lastReceivedAt = start ? await lastObservation(tx, tenantId, hotelId, start, now) : await lastSuccessAt(hotelId, INGEST_KINDS, tx)
        const since = staleSince(lastReceivedAt, firstKeyCreatedAt)
        if (!isStale(since, now, hours)) {
          return {
            isStale: false,
            created: false,
            resolvedCount: await resolveIntegrationAlertsTx(tx, hotelId, RULE_INTEGRATION_STALE),
            title: null,
            message: null,
          }
        }
        const elapsedHours = Math.floor((now.getTime() - since!.getTime()) / 3_600_000)
        const title = 'PMS のデータが届いていません'
        const message = lastReceivedAt
          ? `最後に届いたのは ${formatJst(lastReceivedAt)}（${elapsedHours}時間前）です。取得 PC・回線・PMS の状態を確認してください。表示している数字は、最後に届いた時点のものです。`
          : start ? `DGAP予約の監視開始（${formatJst(start)}）以降の確定済みデータがありません。連携キーと取得PCを確認してください。`
          : `連携キーを発行してから（${formatJst(firstKeyCreatedAt)}）、まだデータが一度も届いていません。取得 PC の設定を確認してください。`
        return {
          isStale: true,
          created: await openIntegrationAlertTx(tx, { id: hotelId, tenantId }, RULE_INTEGRATION_STALE, 'RED', title, message),
          resolvedCount: 0,
          title,
          message,
        }
      })
      resolved += outcome.resolvedCount
      if (!outcome.isStale) continue
      stale += 1
      if (outcome.created && outcome.title && outcome.message) {
        notified += 1
        await sendNotice(hotelId, RULE_INTEGRATION_STALE, outcome.title, outcome.message, { ...deps, awaitNotify: true }, Boolean(start))
      }
    } catch (error) {
      failed += 1
      logger.error({ err: error, hotelId }, '受信の監視に失敗しました')
    }
  }
  return { checked: hotels.size, stale, notified, resolved, failed }
}

/** 保持期間の削除を1クエリに閉じ込める件数。導入後の最初の削除でも長時間ロックしないようにする */
export const INTEGRATION_RUN_PURGE_BATCH_SIZE = 1000

/** 保持期間を過ぎた受信の記録を消す（日次バッチ） */
export async function purgeOldIntegrationRunsService(
  retentionDays: number,
  now: Date = new Date()
): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000)
  let deleted = 0
  for (;;) {
    const rows = await prisma.integrationRun.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      take: INTEGRATION_RUN_PURGE_BATCH_SIZE,
    })
    if (rows.length === 0) break
    const result = await prisma.integrationRun.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })
    deleted += result.count
    if (rows.length < INTEGRATION_RUN_PURGE_BATCH_SIZE) break
  }
  return { deleted }
}

/** 保持期間の削除を1クエリに閉じ込める件数。失敗が毎日続いたホテルでも長時間ロックしないようにする */
export const INTEGRATION_ALERT_PURGE_BATCH_SIZE = 1000

/**
 * 保持期間を過ぎた取り込み失敗・競合価格変動のアラートを消す（日次バッチ）。
 * どちらも日付・時刻入りの ruleKey で増える。未解決のまま古くなったものも消すが、
 * 失敗・変動が続いている間は当日分が別に開くため、現場に必要な案内は残る。
 * 「届いていない」アラート（INTEGRATION_STALE）は同じ状態を更新し続ける1件なので消さない。
 */
export async function purgeOldIntegrationAlertsService(
  retentionDays: number,
  now: Date = new Date()
): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000)
  let deleted = 0
  for (;;) {
    const rows = await prisma.alert.findMany({
      where: {
        OR: [{ ruleKey: { startsWith: RULE_INTEGRATION_FAILED_PREFIX } }, { ruleKey: { startsWith: `${RULE_COMPETITOR_MOVE}:` } }],
        detectedAt: { lt: cutoff },
      },
      select: { id: true },
      take: INTEGRATION_ALERT_PURGE_BATCH_SIZE,
    })
    if (rows.length === 0) break
    const result = await prisma.alert.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })
    deleted += result.count
    if (rows.length < INTEGRATION_ALERT_PURGE_BATCH_SIZE) break
  }
  return { deleted }
}


// 監視と受信履歴は、取込時と同じ施設・料金グループ・客室に限定する。
export function tlObservationScope(tenantId: string, hotelId: string, fallback: string | null) {
  const binding = config.TL_OBSERVATION_BINDINGS.find(b => b.hotelId === hotelId)
  if (!binding) return { rateGroupCode: fallback, roomTypeCode: '' }
  if (binding.tenantId !== tenantId) return { rateGroupCode: null, roomTypeCode: '' }
  return { rateGroupCode: binding.rateGroupCode, roomTypeCode: binding.roomTypeCode }
}
