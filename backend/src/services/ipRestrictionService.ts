import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ApiError, BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'
import { isIpAllowed, normalizeIp, readAllowlist, type IpAllowEntry } from '../lib/ipAllowlist.js'

// テナントの IP 制限（#12）。設定するのはテナントの管理者（ADMIN）。
//
// 締め出し防止: 制限を有効にして保存するとき、保存している本人のアクセス元 IP が許可リストに入っていなければ 400 にする。
// それでも締め出されたとき（アクセス元 IP が変わった等）は、運営が /platform から制限を解除する（運用手順書 §7.2）。

export interface IpRestrictionSettings {
  enabled: boolean
  entries: IpAllowEntry[]
  /** この API を呼んだ本人のアクセス元 IP（許可リストに追加しやすくするため） */
  currentIp: string | null
}

export async function getIpRestrictionService(tenantId: string, clientIp: string | undefined): Promise<IpRestrictionSettings> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { ipRestrictionEnabled: true, ipAllowlist: true },
  })
  if (!tenant) throw new NotFoundError('テナント')
  return { enabled: tenant.ipRestrictionEnabled, entries: readAllowlist(tenant.ipAllowlist), currentIp: normalizeIp(clientIp) }
}

async function lockTenantIpRestriction(tx: Prisma.TransactionClient, tenantId: string) {
  const rows = await tx.$queryRaw<Array<{ ipRestrictionEnabled: boolean; ipAllowlist: unknown }>>`
    SELECT "ipRestrictionEnabled", "ipAllowlist" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE
  `
  const tenant = rows[0]
  if (!tenant) throw new NotFoundError('テナント')
  return tenant
}

function restrictionView(
  tenant: { ipRestrictionEnabled: boolean; ipAllowlist: unknown },
  clientIp: string | undefined
): IpRestrictionSettings {
  return { enabled: tenant.ipRestrictionEnabled, entries: readAllowlist(tenant.ipAllowlist), currentIp: normalizeIp(clientIp) }
}

export async function updateIpRestrictionService(
  tenantId: string,
  input: { enabled: boolean; entries: IpAllowEntry[] },
  clientIp: string | undefined,
  /** 操作している利用者の所属ホテル（テナント全体の利用者は null） */
  actorHotelId: string | null = null
): Promise<{ before: IpRestrictionSettings; after: IpRestrictionSettings }> {
  return prisma.$transaction(async (tx) => {
    // IP 制限はテナントの全ホテルに効く。1つのホテルに所属する管理者が、触れないはずの他のホテルを締め出せないようにする（#79 と同じ境界）
    if (actorHotelId && await tx.hotel.findFirst({ where: { tenantId, isActive: true, id: { not: actorHotelId } }, select: { id: true } })) {
      throw new ApiError(403, 'IP 制限は会社のすべてのホテルに効くため、会社全体の管理者だけが変更できます')
    }
    // 監査ログへ渡す before は、ほかの保存・運営解除を待ったあとの値にする
    const locked = await lockTenantIpRestriction(tx, tenantId)
    const before = restrictionView(locked, clientIp)
    if (before.entries.some(e => e.scope)) throw new BadRequestError('用途別の接続元設定は運営にお問い合わせください')
    if (input.enabled && input.entries.length === 0) {
      throw new BadRequestError('IP 制限を有効にするには、許可するアドレスを1件以上登録してください')
    }
    if (input.enabled && !isIpAllowed(clientIp, input.entries)) {
      throw new BadRequestError(
        `今のアクセス元（${normalizeIp(clientIp) ?? '不明'}）が許可リストに入っていません。このまま保存すると、あなた自身がログインできなくなります`
      )
    }
    await tx.tenant.update({
      where: { id: tenantId },
      data: { ipRestrictionEnabled: input.enabled, ipAllowlist: input.entries as unknown as Prisma.InputJsonValue },
    })
    return {
      before,
      after: { enabled: input.enabled, entries: input.entries, currentIp: normalizeIp(clientIp) },
    }
  })
}

/** 運営による IP 制限の解除（締め出されたテナントの復旧用）。許可リストは残す */
export async function disableIpRestrictionByPlatformService(tenantId: string): Promise<{ wasEnabled: boolean }> {
  return prisma.$transaction(async (tx) => {
    // 管理画面の保存と同じ行ロックで直列化し、解除前の状態をロック取得後に読む
    const locked = await lockTenantIpRestriction(tx, tenantId)
    await tx.tenant.update({ where: { id: tenantId }, data: { ipRestrictionEnabled: false } })
    return { wasEnabled: locked.ipRestrictionEnabled }
  })
}
