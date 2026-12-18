import { Prisma, type Tenant } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import type { CreateTenantInput, UpdateTenantInput } from '../lib/validators.js'
import { lockTenantUsersForSessionRevocation } from './sessionRevocation.js'

// テナント（顧客企業）の管理（#81）。運営（PLATFORM_ADMIN）専用 API から呼ぶ。
// Tenant はテナント分離の最上位なので tenantId を持たない。

export interface TenantSummary {
  id: string
  name: string
  code: string
  isActive: boolean
  /** IP 制限（#12）が有効か。締め出されたときに運営が解除する */
  ipRestrictionEnabled: boolean
  createdAt: Date
  updatedAt: Date
  hotelCount: number
  userCount: number
}

/** テナント一覧（有効なホテル数・ユーザー数つき）。トライアルはトライアルの管理画面で扱うので、includeTrials=true のときだけ含める */
export async function listTenantsService(includeTrials = false): Promise<TenantSummary[]> {
  const tenants = await prisma.tenant.findMany({
    where: includeTrials ? {} : { trialKind: null },
    orderBy: { createdAt: 'asc' },
    include: {
      _count: {
        select: {
          hotels: { where: { isActive: true } },
          users: { where: { isActive: true } },
        },
      },
    },
  })
  return tenants.map(({ _count, id, name, code, isActive, ipRestrictionEnabled, createdAt, updatedAt }) => ({
    id,
    name,
    code,
    isActive,
    ipRestrictionEnabled,
    createdAt,
    updatedAt,
    hotelCount: _count.hotels,
    userCount: _count.users,
  }))
}

export async function createTenantService(input: CreateTenantInput) {
  const existing = await prisma.tenant.findUnique({ where: { code: input.code } })
  if (existing) throw new ConflictError(`コード「${input.code}」のテナントは既に登録されています`)
  return prisma.tenant.create({ data: { name: input.name, code: input.code } }).catch((error: unknown) => {
    // 同時作成では事前確認のあとに一意制約へ当たる。汎用の500にせず、事前確認と同じ409にそろえる
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target
      const fields = Array.isArray(target) ? target.join(',') : String(target ?? '')
      if (fields.includes('code')) throw new ConflictError(`コード「${input.code}」のテナントは既に登録されています`)
    }
    throw error
  })
}

/**
 * テナントの名称変更・契約停止／再開。
 * 停止したら所属ユーザーのセッションを消す。アクセストークンは authenticate が
 * テナントの状態とセッション版を毎リクエスト確認するので、再開後も失効前のものは使えない
 */
export async function updateTenantService(id: string, input: UpdateTenantInput) {
  return prisma.$transaction(async (tx) => {
    // トライアルは期限の管理があるので、トライアルの API（/platform/trials）で扱う。
    // 監査ログへ渡す更新前は、ほかの更新・停止を待ったあとの値にする
    const rows = await tx.$queryRaw<Tenant[]>`
      SELECT * FROM "Tenant" WHERE "id" = ${id} AND "trialKind" IS NULL FOR UPDATE
    `
    const before = rows[0]
    if (!before) throw new NotFoundError('テナント')

    const updated = await tx.tenant.update({ where: { id }, data: input })
    if (input.isActive === false) {
      await lockTenantUsersForSessionRevocation(tx, id)
      // 再開したときに失効前のアクセストークンが復活しないよう、所属ユーザーの版も進める
      await tx.user.updateMany({ where: { tenantId: id }, data: { sessionVersion: { increment: 1 } } })
      await tx.refreshToken.deleteMany({ where: { tenantId: id } })
    }
    return { before, after: updated }
  })
}
