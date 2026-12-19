import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { todayJst } from '../lib/date.js'
import { verifyPassword } from '../lib/auth.js'
import { ApiError, ConflictError, NotFoundError, BadRequestError } from '../middlewares/errorHandler.js'
import { applyRankApproval, keepRankError, rankChangesError, withPreviousDayRanks } from '@hotel-revenue-system/shared/pricing'
import type { ApproveRanksRequest, RankApprovalState, ApprovedRank } from '@hotel-revenue-system/shared/types'
import { writeAuditLog } from './auditService.js'
import { ACCOUNT_LOCKED_MESSAGE, isLocked, registerFailedAttempt, type RequestContext } from './accountLockout.js'

export async function getRankApprovals(hotelId: string, year: number, month: number): Promise<RankApprovalState> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const row = await prisma.rankApprovalMonth.findFirst({ where: { hotelId, tenantId: hotel.tenantId, year, month } })
  const state = { hotelId, year, month, version: row?.version ?? 0, entries: (row?.entries ?? []) as unknown as ApprovedRank[] }
  return rankHistory(state, hotel.tenantId, prisma)
}

async function rankHistory(state: RankApprovalState, tenantId: string, db: Prisma.TransactionClient | typeof prisma) {
  const now = new Date()
  const today = new Date(`${new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10)}T00:00:00+09:00`)
  const where = { tenantId, entity: 'RankApprovalMonth', entityId: `${state.hotelId}:${state.year}-${state.month}`, action: 'UPDATE' as const }
  // 過去全件の読込を避け、境界の両側の確定スナップショットを取得する。
  const [prior, firstToday] = await Promise.all([
    db.auditLog.findFirst({ where: { ...where, createdAt: { lt: today } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    db.auditLog.findFirst({ where: { ...where, createdAt: { gte: today } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
  ])
  return withPreviousDayRanks(state, [prior, firstToday].flatMap(log => log?.newValue ? [{
    at: log.createdAt.toISOString(), after: log.newValue as unknown as RankApprovalState,
    before: log.oldValue as unknown as RankApprovalState,
  }] : []), now)
}

export async function approveRanks(input: ApproveRanksRequest, userId: string, ctx?: RequestContext): Promise<RankApprovalState> {
  const user = await prisma.user.findFirst({ where: { id: userId, isActive: true } })
  if (!user || !['ADMIN','MANAGER','PLATFORM_ADMIN'].includes(user.role)) throw new ApiError(403, '料金ランクの承認権限がありません')
  // 高い影響のある料金承認をセッションだけで通さないための再確認。誤りは
  // ログイン・多要素認証の確認と同じ失敗として数え、ロック中は正しいパスワードでも通さない
  if (isLocked(user)) throw new ApiError(429, ACCOUNT_LOCKED_MESSAGE)
  if (!await verifyPassword(input.password, user.password)) {
    await registerFailedAttempt(user, ctx)
    throw new ApiError(400, '確認用パスワードが正しくありません')
  }
  try {
    return await prisma.$transaction(async tx => {
      const { hotelId, year, month, changes, expectedVersion } = input
      const hotel = await tx.hotel.findFirst({ where: { id: hotelId, isActive: true, ...(user.role === 'PLATFORM_ADMIN' ? {} : { tenantId: user.tenantId! }) } })
      if (!hotel) throw new NotFoundError('ホテル')
      const [types, ranks] = await Promise.all([
        tx.roomType.findMany({ where: { hotelId, tenantId: hotel.tenantId, isActive: true } }),
        tx.priceRank.findMany({ where: { hotelId, tenantId: hotel.tenantId, isActive: true } }),
      ])
      const invalid = rankChangesError(changes, year, month, todayJst().toISOString().slice(0,10), types.map(t=>t.id), ranks.map(r=>r.rank))
      if (invalid) throw new BadRequestError(invalid)
      const row = await tx.rankApprovalMonth.findFirst({ where: { hotelId, tenantId: hotel.tenantId, year, month } })
      if ((row?.version ?? 0) !== expectedVersion) throw new ConflictError('他の操作で承認内容が更新されました。最新の内容を確認してから承認してください')
      const before: RankApprovalState = { hotelId, year, month, version: row?.version ?? 0, entries: (row?.entries ?? []) as unknown as ApprovedRank[] }
      const keepError = keepRankError(before, changes)
      if (keepError) throw new BadRequestError(keepError)
      const after = applyRankApproval(before, changes, Object.fromEntries(ranks.map(r=>[r.rank,r.label])), user.name, new Date().toISOString())
      const entries = JSON.parse(JSON.stringify(after.entries)) as Prisma.InputJsonValue
      if (row) {
        const result = await tx.rankApprovalMonth.updateMany({ where: { id: row.id, tenantId: hotel.tenantId, version: expectedVersion }, data: { version: after.version, entries } })
        if (result.count !== 1) throw new ConflictError('他の操作で承認内容が更新されました。再確認してください')
      } else await tx.rankApprovalMonth.create({ data: { hotelId, tenantId: hotel.tenantId, year, month, version: after.version, entries } })
      await writeAuditLog({ tenantId: hotel.tenantId, userId, action: 'UPDATE', entity: 'RankApprovalMonth', entityId: `${hotelId}:${year}-${month}`, oldValue: before, newValue: after }, tx)
      return rankHistory(after, hotel.tenantId, tx)
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002','P2034'].includes(error.code)) throw new ConflictError('他の操作で承認内容が更新されました。再確認してください')
    throw error
  }
}
