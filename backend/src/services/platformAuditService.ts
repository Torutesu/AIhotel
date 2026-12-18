import { prisma } from '../lib/prisma.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import type { PlatformAuditLogQuery } from '../lib/validators.js'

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

  const createdAt: { gte?: Date; lt?: Date } = {}
  if (query.from) createdAt.gte = new Date(`${query.from}T00:00:00+09:00`)
  if (query.to) {
    const end = new Date(`${query.to}T00:00:00+09:00`)
    end.setUTCDate(end.getUTCDate() + 1)
    createdAt.lt = end
  }

  const rows = await prisma.auditLog.findMany({
    where: {
      tenantId: query.tenantId ?? null,
      // 高頻度の利用計測で認証・設定変更の監査証跡が埋もれないよう、明示指定がない一覧からは外す
      ...(query.action ? { action: query.action } : { action: { not: 'USAGE' } }),
      ...((query.from || query.to) && { createdAt }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    ...(query.cursor && { cursor: { id: query.cursor }, skip: 1 }),
    include: { user: { select: { name: true, email: true } } },
  })

  const hasMore = rows.length > query.limit
  const items = hasMore ? rows.slice(0, query.limit) : rows
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null }
}
