import type { Prisma } from "@prisma/client"
import { prisma } from '../lib/prisma.js'
import { logger } from '../utils/logger.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import type { AuditLogQuery, PlatformAuditLogQuery } from '../lib/validators.js'

export interface AuditLogEntry {
  tenantId?: string | null
  userId?: string | null
  action:
    | 'CREATE'
    | 'UPDATE'
    | 'DELETE'
    | 'LOGIN'
    | 'LOGOUT'
    | 'LOGIN_FAILED'
    // リフレッシュトークンの再利用検知（#49-4）。全トークン失効を伴う
    | 'TOKEN_REUSE_DETECTED'
    // 連続失敗によるアカウントのロック（#78）
    | 'ACCOUNT_LOCKED'
    // 本人によるパスワード変更・管理者による一時パスワードの発行（#89）。パスワード自体は記録しない
    | 'PASSWORD_CHANGED'
    | 'PASSWORD_RESET'
    // パスワードの有効期限切れで変更を求めた（チェックシート 22-5）
    | 'PASSWORD_EXPIRED'
    // 運営（PLATFORM_ADMIN）がテナントのホテルのデータを開いた（要件書 I-5・クラウドチェック 9-4「当社が閲覧したときの操作履歴」）
    | 'VIEW'
    // 多要素認証（21-3・23-2）。有効化・本人の無効化・管理者のリセット・回復コードでのログインと作り直し
    | 'MFA_ENABLED'
    | 'MFA_DISABLED'
    | 'MFA_RESET'
    | 'MFA_RECOVERY_CODE_USED'
    | 'MFA_RECOVERY_CODES_REGENERATED'
  entity: string
  entityId?: string | null
  oldValue?: unknown
  newValue?: unknown
  ipAddress?: string
  userAgent?: string
}

/**
 * 監査ログを書き込む（要件定義書 §6 監査性）。
 * 監査ログの失敗で本処理を失敗させないため、エラーはログ出力に留める。
 */
export type AuditAction = AuditLogEntry['action']

export async function writeAuditLog(entry: AuditLogEntry, transaction?: Prisma.TransactionClient): Promise<boolean> {
  try {
    await (transaction ?? prisma).auditLog.create({
      data: {
        tenantId: entry.tenantId ?? null,
        userId: entry.userId ?? null,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId ?? null,
        oldValue: entry.oldValue === undefined ? undefined : JSON.parse(JSON.stringify(entry.oldValue)),
        newValue: entry.newValue === undefined ? undefined : JSON.parse(JSON.stringify(entry.newValue)),
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent,
      },
    })
    return true
  } catch (error) {
    if (transaction) throw error
    // 監査ログの失敗で本処理を失敗させないが、握り潰さず必ず warn として残す（S-6）
    logger.warn(
      {
        err: error,
        entry: {
          action: entry.action,
          entity: entry.entity,
          entityId: entry.entityId ?? null,
          tenantId: entry.tenantId ?? null,
          userId: entry.userId ?? null,
        },
      },
      '監査ログの書き込みに失敗しました'
    )
    return false
  }
}

type AuditLogListQuery = Pick<AuditLogQuery, 'from' | 'to' | 'action' | 'cursor' | 'limit'>

function auditLogCreatedAtFilter(query: Pick<AuditLogListQuery, 'from' | 'to'>): { gte?: Date; lt?: Date } {
  const createdAt: { gte?: Date; lt?: Date } = {}
  if (query.from) createdAt.gte = new Date(`${query.from}T00:00:00+09:00`)
  if (query.to) {
    const end = new Date(`${query.to}T00:00:00+09:00`)
    end.setUTCDate(end.getUTCDate() + 1)
    createdAt.lt = end
  }
  return createdAt
}

async function listAuditLogRows(where: Prisma.AuditLogWhereInput, query: AuditLogListQuery) {
  const rows = await prisma.auditLog.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
    include: { user: { select: { name: true, email: true } } },
  })

  const hasMore = rows.length > query.limit
  const items = hasMore ? rows.slice(0, query.limit) : rows
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null }
}

function auditLogFilters(query: AuditLogListQuery): Prisma.AuditLogWhereInput {
  return {
    ...(query.action && { action: query.action }),
    ...((query.from || query.to) && { createdAt: auditLogCreatedAtFilter(query) }),
  }
}

/**
 * 監査ログの閲覧（#89）。指定したホテルが属するテナントのログだけを新しい順に返す。
 *
 * テナントの管理者が操作履歴・ログイン失敗・ロック・トークン再利用の検知を確認するためのもの。
 * 監査ログはテナント単位で書いているので、ホテル単位ではなくテナント単位で絞る
 * （ホテルに紐づかない操作 — ユーザー管理など — も見えるようにする）。
 * ページネーションは (createdAt, id) の降順に対するカーソル方式。
 */
export async function listAuditLogsService(query: AuditLogQuery) {
  const hotel = await prisma.hotel.findFirst({
    where: { id: query.hotelId, isActive: true },
    select: { tenantId: true },
  })
  if (!hotel) throw new NotFoundError('ホテル')
  return listAuditLogRows({ tenantId: hotel.tenantId, ...auditLogFilters(query) }, query)
}

/**
 * 運営だけが見る監査ログ（R-3-10）。tenantId を省略するとテナントに属さない記録
 * （運営のログイン、存在しないメールでのログイン失敗）、指定するとそのテナントの記録を返す。
 * ホテルがまだ無いテナントもここで確認できる
 */
export async function listPlatformAuditLogsService(query: PlatformAuditLogQuery) {
  if (query.tenantId) {
    const tenant = await prisma.tenant.findUnique({ where: { id: query.tenantId }, select: { id: true } })
    if (!tenant) throw new NotFoundError('テナント')
  }
  return listAuditLogRows({ tenantId: query.tenantId ?? null, ...auditLogFilters(query) }, query)
}

/**
 * 保持期間を過ぎた監査ログの削除（#49-5）。日次バッチから、AUDIT_LOG_RETENTION_DAYS を設定したときだけ呼ぶ
 */
export async function purgeOldAuditLogsService(retentionDays: number, now: Date = new Date()): Promise<{ deleted: number }> {
  const threshold = new Date(now.getTime() - retentionDays * 86_400_000)
  const { count } = await prisma.auditLog.deleteMany({ where: { createdAt: { lt: threshold } } })
  return { deleted: count }
}

// ======================================
// 運営の閲覧の記録（要件書 I-5、クラウドチェック 9-4）
// ======================================

/** 同じ運営ユーザー・ホテル・画面の領域は、この間隔に1回だけ記録する（画面を開くと API が何本も呼ばれるため） */
export const PLATFORM_VIEW_INTERVAL_MS = 60 * 60 * 1000
const recentPlatformViews = new Map<string, number>()

/** /api/v1/<領域>/... の領域（例 analysis・pricing）。クエリは含めない */
export function apiAreaOf(path: string): string {
  const segments = path.split('?')[0].split('/').filter(Boolean)
  const v1 = segments.indexOf('v1')
  return (v1 >= 0 ? segments[v1 + 1] : segments[0]) ?? ''
}

function rememberPlatformView(key: string, now: number): boolean {
  const last = recentPlatformViews.get(key)
  if (last !== undefined && now - last < PLATFORM_VIEW_INTERVAL_MS) return false
  recentPlatformViews.set(key, now)
  // 記憶が増え続けないよう、古いものを捨てる
  if (recentPlatformViews.size > 5000) {
    for (const [k, t] of recentPlatformViews) if (now - t >= PLATFORM_VIEW_INTERVAL_MS) recentPlatformViews.delete(k)
  }
  return true
}

function forgetPlatformView(key: string, now: number): void {
  if (recentPlatformViews.get(key) === now) recentPlatformViews.delete(key)
}

/**
 * 運営（PLATFORM_ADMIN）がテナントのホテルのデータにアクセスしたことを監査ログに残す。
 * 1時間・領域ごとに1回（コンテナごとの記憶なので、複数台では台数分まで重なる）。
 * 記録の失敗で本処理は止めない（writeAuditLog と同じ）
 */
export async function recordPlatformAccess(
  input: { userId: string; tenantId: string; hotelId: string; method: string; path: string; ipAddress?: string; userAgent?: string },
  now: number = Date.now()
): Promise<boolean> {
  const area = apiAreaOf(input.path)
  const key = `${input.userId}|${input.hotelId}|${area}`
  if (!rememberPlatformView(key, now)) return false
  const written = await writeAuditLog({
    tenantId: input.tenantId,
    userId: input.userId,
    action: 'VIEW',
    entity: 'PlatformAccess',
    entityId: input.hotelId,
    newValue: { area, method: input.method, path: input.path.split('?')[0] },
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
  })
  if (!written) forgetPlatformView(key, now)
  return written
}

/**
 * ホテル一覧やテナント単位の記録のように、1回の応答がホテル単位に留まらない閲覧を残す。
 * scope は呼び出し側の単位（hotel-list・audit-logs など）。キーをホテル単位の記録と分け、
 * 一覧を見たあとのホテル詳細・業務画面の記録まで1時間の間引きで消えないようにする。
 * tenantId が null のときは運営・テナント外の記録の閲覧として残す
 */
export async function recordPlatformTenantAccess(
  input: {
    userId: string
    tenantId: string | null
    method: string
    path: string
    scope: string
    hotelCount?: number
    ipAddress?: string
    userAgent?: string
  },
  now: number = Date.now()
): Promise<boolean> {
  const area = apiAreaOf(input.path)
  const key = `${input.userId}|tenant:${input.tenantId ?? '-'}|${area}|${input.scope}`
  if (!rememberPlatformView(key, now)) return false
  const written = await writeAuditLog({
    tenantId: input.tenantId,
    userId: input.userId,
    action: 'VIEW',
    entity: 'PlatformAccess',
    entityId: input.tenantId,
    newValue: {
      area,
      method: input.method,
      path: input.path.split('?')[0],
      scope: input.scope,
      ...(input.hotelCount !== undefined && { hotelCount: input.hotelCount }),
    },
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
  })
  if (!written) forgetPlatformView(key, now)
  return written
}

/** テスト用: 記憶を消す */
export function resetPlatformAccessMemory(): void {
  recentPlatformViews.clear()
}
