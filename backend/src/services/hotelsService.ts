import type { Hotel } from '@hotel-revenue-system/shared/types'
import type { HotelType, UserRole } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'

/**
 * ホテル一覧を取得。運営（PLATFORM_ADMIN）は全件、それ以外は自テナントのみ（テナント分離 — #62）。
 * hotelId を持つユーザーには自ホテルだけを返し、データ系APIと同じホテル単位の境界にする（R-3-6）。
 *
 * ADMIN はテナント管理者であり他テナントのホテルを列挙してはならないため、
 * MANAGER / OPERATOR とまったく同じテナント条件で絞り込む。
 * PLATFORM_ADMIN 以外で tenantId が無いユーザーはどのテナントにも属さないため、
 * DB に問い合わせず空リストを返す（S-1）。
 */
export async function getHotelsService(scope: {
  role: UserRole
  tenantId: string | null | undefined
  hotelId: string | null | undefined
}): Promise<Hotel[]> {
  const isPlatformAdmin = scope.role === 'PLATFORM_ADMIN'

  if (!isPlatformAdmin && !scope.tenantId) {
    return []
  }

  const hotels = await prisma.hotel.findMany({
    where: {
      isActive: true,
      ...(!isPlatformAdmin && {
        tenantId: scope.tenantId as string,
        ...(scope.hotelId && { id: scope.hotelId }),
      }),
    },
    orderBy: { name: 'asc' },
  })
  return hotels
}

/**
 * IDでホテルを取得（論理削除済みは 404）
 */
export async function getHotelByIdService(id: string): Promise<Hotel> {
  const hotel = await prisma.hotel.findFirst({
    where: { id, isActive: true },
  })

  if (!hotel) {
    throw new NotFoundError('ホテル')
  }

  return hotel
}

/**
 * アクセス制御用の軽量ルックアップ（S-5）。
 * 有効な（isActive=true の）ホテルの id / tenantId のみを返し、論理削除済み・存在しない場合は null。
 * middlewares/ からは prisma を直接 import できないため、requireHotelAccess はこの関数を使う
 */
export async function findActiveHotelService(
  id: string
): Promise<{ id: string; tenantId: string } | null> {
  return prisma.hotel.findFirst({
    where: { id, isActive: true },
    select: { id: true, tenantId: true },
  })
}

/**
 * バッチ処理用: 有効な全ホテルの最小情報を返す（N-5）。
 *
 * jobs/ からは prisma を直接 import できない規約のため、日次バッチはこの関数で
 * 対象ホテルを列挙する。ユーザーのアクセス制御を経由しないので、
 * リクエスト処理からは呼ばないこと（バッチ専用）。
 */
export async function listActiveHotelsForJobService(): Promise<
  Array<{
    id: string
    name: string
    tenantId: string
    address: string | null
    prefectureCode: string | null
    municipalityCode: string | null
    marketArea: string | null
    weatherAreaCode: string | null
    totalRooms: number
  }>
> {
  return prisma.hotel.findMany({
    // 契約停止中・期限切れのトライアルのテナントは対象外（誰も使えないホテルの予測を作らない）
    where: {
      isActive: true,
      tenant: {
        isActive: true,
        OR: [{ trialExpiresAt: null }, { trialExpiresAt: { gt: new Date() } }],
      },
    },
    // 外部要因ジョブ（D-13）がホテルの所在地（天気の予報区・エージェントの検索範囲）を使う
    select: {
      id: true,
      name: true,
      tenantId: true,
      address: true,
      prefectureCode: true,
      municipalityCode: true,
      marketArea: true,
      weatherAreaCode: true,
      totalRooms: true,
    },
    orderBy: { createdAt: 'asc' },
  })
}

/**
 * ホテルを作成
 */
export async function createHotelService(data: {
  tenantId: string
  name: string
  address?: string
  phone?: string
  email?: string
  totalRooms: number
  hotelType?: HotelType | null
  prefectureCode?: string | null
  municipalityCode?: string | null
  marketArea?: string | null
}): Promise<Hotel> {
  const hotel = await prisma.hotel.create({
    data,
  })
  return hotel
}

/**
 * ホテルを更新。都道府県コードと市区町村コードは片方だけの更新でも、
 * 保存後の組み合わせが食い違わないようロック後の既存値とマージして確かめる
 */
export async function updateHotelService(
  id: string,
  data: Partial<{
    name: string
    address?: string
    phone?: string
    email?: string
    totalRooms: number
    isActive: boolean
    hotelType: HotelType | null
    prefectureCode: string | null
    municipalityCode: string | null
    marketArea: string | null
  }>
): Promise<{ before: Hotel; after: Hotel }> {
  return prisma.$transaction(async (tx) => {
    // 同時更新・削除を待ってから読み直し、監査ログへ渡す更新前を実際の直前の値にする。
    // 削除が先に確定した場合は、ロック待ちのあと WHERE を評価し直して対象から外れる
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Hotel" WHERE "id" = ${id} AND "isActive" = true FOR UPDATE
    `
    if (rows.length === 0) throw new NotFoundError('ホテル')

    const before = await tx.hotel.findUniqueOrThrow({ where: { id } })
    const prefectureCode = data.prefectureCode === undefined ? before.prefectureCode : data.prefectureCode
    const municipalityCode = data.municipalityCode === undefined ? before.municipalityCode : data.municipalityCode
    const touchesLocation = data.prefectureCode !== undefined || data.municipalityCode !== undefined
    if (touchesLocation && prefectureCode && municipalityCode && !municipalityCode.startsWith(prefectureCode)) {
      throw new BadRequestError('市区町村コードの先頭2桁が都道府県コードと一致しません', [
        { field: 'municipalityCode', message: '市区町村コードの先頭2桁が都道府県コードと一致しません' },
      ])
    }

    const after = await tx.hotel.update({
      where: { id },
      data,
    })
    return { before, after }
  })
}

/**
 * ホテルを削除（論理削除）
 */
export async function deleteHotelService(id: string): Promise<Hotel> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Hotel" WHERE "id" = ${id} AND "isActive" = true FOR UPDATE
    `
    if (rows.length === 0) throw new NotFoundError('ホテル')

    const before = await tx.hotel.findUniqueOrThrow({ where: { id } })
    await tx.hotel.update({
      where: { id },
      data: { isActive: false },
    })
    return before
  })
}
