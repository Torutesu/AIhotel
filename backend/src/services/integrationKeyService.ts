import { randomBytes } from 'node:crypto'
import { prisma } from '../lib/prisma.js'
import { hashToken } from '../lib/auth.js'
import { isBlockedByIpRestriction } from '../lib/ipAllowlist.js'
import { isTrialExpired } from './authService.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import type { CreateIntegrationKeyInput } from '../lib/validators.js'

/**
 * 連携キー（#141 — 受け口の最小版）。
 *
 * ホテルの PC の取得プログラムが、人のログインなしで取り込み API を呼ぶための鍵。
 * - 1つの鍵は1つのホテルにだけ効き、取り込み（/api/v1/integrations/*）しかできない
 * - 鍵そのものは発行時に1回だけ返す。DB には SHA-256 のハッシュだけを残す
 * - 失効・有効期限・テナントの停止・トライアル切れ・テナントの IP 制限は、人のログインと同じに効かせる
 */

/** 鍵の先頭に付ける目印。ログやチャットに貼られたときに、何の鍵か分かるようにする */
export const INTEGRATION_KEY_PREFIX = 'rsk_'
/** 画面で見分けるために残す先頭の文字数（目印を含む）。鍵として使えない長さにとどめる */
const DISPLAY_PREFIX_LENGTH = INTEGRATION_KEY_PREFIX.length + 8

/** 新しい鍵の文字列（目印 + 32バイトの乱数を base64url） */
export function generateIntegrationKey(): string {
  return INTEGRATION_KEY_PREFIX + randomBytes(32).toString('base64url')
}

/** 鍵の形をしているか（ハッシュを引く前に、明らかに違うものを弾く） */
export function looksLikeIntegrationKey(value: string): boolean {
  return /^rsk_[A-Za-z0-9_-]{43}$/.test(value)
}

export interface IntegrationKeySummary {
  id: string
  hotelId: string
  name: string
  keyPrefix: string
  createdByUserId: string | null
  expiresAt: Date | null
  revokedAt: Date | null
  lastUsedAt: Date | null
  lastUsedIp: string | null
  createdAt: Date
}

const summarySelect = {
  id: true,
  hotelId: true,
  name: true,
  keyPrefix: true,
  createdByUserId: true,
  expiresAt: true,
  revokedAt: true,
  lastUsedAt: true,
  lastUsedIp: true,
  createdAt: true,
} as const

/** ホテルの連携キーの一覧（失効したものも含む。鍵そのものは返さない） */
export async function listIntegrationKeysService(hotelId: string): Promise<IntegrationKeySummary[]> {
  return prisma.integrationKey.findMany({
    where: { hotelId },
    select: summarySelect,
    orderBy: { createdAt: 'desc' },
  })
}

/**
 * 連携キーを発行する。戻り値の key は、この1回しか取り出せない
 * （呼び出し側はホテルへのアクセス権を requireHotelAccess で確かめてから呼ぶ）
 */
export async function createIntegrationKeyService(
  input: CreateIntegrationKeyInput,
  createdByUserId: string
): Promise<{ tenantId: string; key: string; summary: IntegrationKeySummary }> {
  const hotel = await prisma.hotel.findFirst({
    where: { id: input.hotelId, isActive: true },
    select: { id: true, tenantId: true },
  })
  if (!hotel) throw new NotFoundError('ホテル')

  const key = generateIntegrationKey()
  const expiresAt = input.expiresInDays
    ? new Date(Date.now() + input.expiresInDays * 86_400_000)
    : null
  const summary = await prisma.integrationKey.create({
    data: {
      tenantId: hotel.tenantId,
      hotelId: hotel.id,
      name: input.name,
      keyPrefix: key.slice(0, DISPLAY_PREFIX_LENGTH),
      keyHash: hashToken(key),
      createdByUserId,
      expiresAt,
    },
    select: summarySelect,
  })
  return { tenantId: hotel.tenantId, key, summary }
}

/**
 * 連携キーを失効させる。hotelId で絞るので、ほかのホテル・テナントの鍵の ID を渡されても 404 になる。
 * すでに失効していればそのまま返す（失効日時は最初のまま）
 */
export async function revokeIntegrationKeyService(
  id: string,
  hotelId: string
): Promise<{ tenantId: string; summary: IntegrationKeySummary }> {
  const existing = await prisma.integrationKey.findFirst({
    where: { id, hotelId },
    select: { tenantId: true, revokedAt: true },
  })
  if (!existing) throw new NotFoundError('連携キー')

  // 失効日時は最初の1回だけ記録する。読んでから書くまでに別の失効が入っても、
  // 条件つき UPDATE が行ロック待ちのあと revokedAt を評価し直すので上書きしない
  await prisma.integrationKey.updateMany({
    where: { id, hotelId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  const summary = await prisma.integrationKey.findUniqueOrThrow({ where: { id }, select: summarySelect })
  return { tenantId: existing.tenantId, summary }
}

/** 受け口で鍵を確かめた結果 */
export type IntegrationKeyResolution =
  | { ok: true; keyId: string; tenantId: string; hotelId: string; hotelName: string }
  | { ok: false; reason: 'invalid' | 'ip_blocked' }

/** lastUsedAt を毎回書くと、14日分の送り直しで同じ行を何十回も更新する。この間隔より古いときだけ書く */
const LAST_USED_WRITE_INTERVAL_MS = 60_000

/**
 * 受け口で鍵を確かめる。使えない理由（存在しない・失効・期限切れ・ホテルの削除・テナントの停止・トライアル切れ）は
 * 区別して返さない（鍵を推測する手がかりにしない）。IP 制限だけは、現地で原因が分かるように分けて返す
 */
export async function resolveIntegrationKeyService(
  rawKey: string,
  clientIp: string | undefined,
  now: Date = new Date()
): Promise<IntegrationKeyResolution> {
  if (!looksLikeIntegrationKey(rawKey)) return { ok: false, reason: 'invalid' }

  const record = await prisma.integrationKey.findUnique({
    where: { keyHash: hashToken(rawKey) },
    select: {
      id: true,
      tenantId: true,
      hotelId: true,
      revokedAt: true,
      expiresAt: true,
      lastUsedAt: true,
      hotel: { select: { name: true, isActive: true, tenantId: true } },
      tenant: {
        select: { isActive: true, trialExpiresAt: true, ipRestrictionEnabled: true, ipAllowlist: true },
      },
    },
  })
  if (!record) return { ok: false, reason: 'invalid' }
  if (record.revokedAt) return { ok: false, reason: 'invalid' }
  if (record.expiresAt && record.expiresAt <= now) return { ok: false, reason: 'invalid' }
  // ホテルの所属が変わっていたら（通常は起きない）鍵は効かない
  if (!record.hotel.isActive || record.hotel.tenantId !== record.tenantId) return { ok: false, reason: 'invalid' }
  if (!record.tenant.isActive || isTrialExpired(record.tenant, now)) return { ok: false, reason: 'invalid' }
  if (isBlockedByIpRestriction(record.tenant, clientIp, 'integration')) return { ok: false, reason: 'ip_blocked' }

  if (!record.lastUsedAt || now.getTime() - record.lastUsedAt.getTime() >= LAST_USED_WRITE_INTERVAL_MS) {
    await prisma.integrationKey.update({
      where: { id: record.id },
      data: { lastUsedAt: now, lastUsedIp: clientIp ?? null },
    })
  }

  return { ok: true, keyId: record.id, tenantId: record.tenantId, hotelId: record.hotelId, hotelName: record.hotel.name }
}
