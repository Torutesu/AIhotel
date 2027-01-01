import { sendTemporaryPasswordMail } from './accountMailService.js'
import { writeAuditLog } from './auditService.js'
import type { UserRole } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ApiError, BadRequestError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import type { UpdateUserInput } from '../lib/validators.js'
import { randomInt } from 'node:crypto'
import { hashPassword } from '../lib/auth.js'
import { replacePassword } from './passwordHistory.js'

// ユーザー管理（N-3 / #62）。
//
// 操作できるのは ADMIN（テナント管理者）・MANAGER と、運営（PLATFORM_ADMIN）のみ
// （ルータで requireRole 済み）。
// テナント越えの参照・更新を防ぐため、運営以外は ADMIN を含めて必ず actor.tenantId で絞り込む。

/** ユーザー一覧で返す最大件数（#90） */
export const MAX_USERS_PER_LIST = 1000

/** レスポンスに含めるユーザー項目（password は返さない） */
export type { SafeUser } from '../lib/prisma.js'
import type { SafeUser } from '../lib/prisma.js'

/** 操作を行うユーザー（JWT ペイロード由来） */
export interface UserActor {
  userId: string
  tenantId: string | null
  role: UserRole
  /**
   * 所属ホテル。ホテルに所属する利用者は、ユーザー管理の対象も自ホテルのユーザーに限る（#79）。
   * データ系の API が requireHotelAccess でホテル単位の境界を守っているのと揃える
   */
  hotelId: string | null
}

/**
 * ホテルに所属する利用者から見て、対象ユーザーが管理範囲の外か（#79）。
 * 範囲外は 403 ではなく 404 にして、他ホテルにそのユーザーがいるかを判別させない。
 * テナント全体を見るユーザー（hotelId が null）は、ホテル所属の利用者より上位なので範囲外
 */
function outsideActorHotel(actor: UserActor, target: { hotelId: string | null }): boolean {
  return actor.role !== 'PLATFORM_ADMIN' && actor.hotelId !== null && target.hotelId !== actor.hotelId
}

function stripPassword(user: SafeUser & { password: string }): SafeUser {
  const { password: _, ...rest } = user
  return rest
}

/**
 * ホテルが属するテナントのユーザー一覧（N-3）。
 *
 * hotelId で受け取るのは、フロントが「いま見ているホテル」しか持っていないため。
 * 実際の絞り込みはそのホテルのテナント単位で行うので、hotelId が null の
 * テナント横断ユーザー（N-6）も一覧に含まれる。
 * ホテルへのアクセス権はルータの requireHotelAccess が検証済み。
 */
export async function listUsersService(hotelId: string, actor: UserActor): Promise<SafeUser[]> {
  const hotel = await prisma.hotel.findFirst({
    where: { id: hotelId, isActive: true },
    select: { tenantId: true },
  })
  if (!hotel) throw new NotFoundError('ホテル')

  const users = await prisma.user.findMany({
    where: {
      tenantId: hotel.tenantId,
      // ホテルに所属する利用者には自ホテルのユーザーだけを見せる（#79）
      ...(actor.role !== 'PLATFORM_ADMIN' && actor.hotelId !== null && { hotelId: actor.hotelId }),
    },
    orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    // 1テナントのユーザーは多くて数百人の想定。無制限に返さないための上限（#90）
    take: MAX_USERS_PER_LIST,
  })
  return users.map(stripPassword)
}

/**
 * ユーザー更新（名前・ロール・有効/無効 — N-3 / #62）。
 *
 * 不変条件:
 * - 運営（PLATFORM_ADMIN）以外は ADMIN を含め自テナントのユーザーしか操作できない
 *   （他テナントは 404 = 存在を漏らさない）
 * - 運営ユーザーの変更と運営ロールの付与は運営のみ（テナント側から運営権限が生えないようにする）
 * - MANAGER は ADMIN ユーザーを操作できず、ADMIN ロールも付与できない（権限昇格の防止）
 * - 自分自身の無効化・ロール変更はできない（最後の管理者が自分を締め出す事故の防止）
 * - ホテルに所属する利用者は、自ホテルのユーザーしか操作できない（#79）
 */
export async function updateUserService(
  id: string,
  input: UpdateUserInput,
  actor: UserActor
): Promise<{ before: SafeUser; after: SafeUser }> {
  const isPlatformAdmin = actor.role === 'PLATFORM_ADMIN'

  // 運営以外はテナント条件を必ず付ける（ADMIN も例外ではない — #62）。
  // 該当なしは 403 ではなく 404 にして
  // 「他テナントに、そのIDのユーザーが存在するか」を判別できないようにする
  const initial = await prisma.user.findFirst({
    where: {
      id,
      ...(!isPlatformAdmin && { tenantId: actor.tenantId ?? '__no_tenant__' }),
    },
  })
  if (!initial) throw new NotFoundError('ユーザー')
  if (outsideActorHotel(actor, initial)) throw new NotFoundError('ユーザー')

  // 運営ユーザーの変更・運営ロールの付与は運営だけに許す。
  // テナント管理者（ADMIN）が自分やほかのユーザーを運営に昇格できると
  // テナント境界が実質無効になるため（#62）
  if (!isPlatformAdmin) {
    if (initial.role === 'PLATFORM_ADMIN') {
      throw new ApiError(403, '運営（PLATFORM_ADMIN）ユーザーを変更できるのは運営のみです')
    }
    if (input.role === 'PLATFORM_ADMIN') {
      throw new ApiError(403, '運営（PLATFORM_ADMIN）ロールを付与できるのは運営のみです')
    }
  }

  // 運営とテナントのユーザーは行き来させない（「運営 ⇔ tenantId が null」— R-3-5）。
  // テナントのユーザーを運営にすると tenantId が残り、運営をテナントのロールにするとテナントの無い利用者になる
  if (input.role !== undefined && input.role !== initial.role) {
    if (input.role === 'PLATFORM_ADMIN') {
      throw new BadRequestError('テナントのユーザーは運営（PLATFORM_ADMIN）にできません。運営は新しく作成してください')
    }
    if (initial.role === 'PLATFORM_ADMIN') {
      throw new BadRequestError('運営（PLATFORM_ADMIN）ユーザーのロールは変更できません')
    }
  }

  if (actor.role !== 'ADMIN' && !isPlatformAdmin) {
    if (initial.role === 'ADMIN') {
      throw new ApiError(403, 'ADMIN ユーザーを変更できるのは ADMIN のみです')
    }
    if (input.role === 'ADMIN') {
      throw new ApiError(403, 'ADMIN ロールを付与できるのは ADMIN のみです')
    }
  }

  if (id === actor.userId) {
    if (input.isActive === false) {
      throw new BadRequestError('自分自身を無効化することはできません')
    }
    if (input.role !== undefined && input.role !== initial.role) {
      throw new BadRequestError('自分自身のロールを変更することはできません')
    }
  }

  return prisma.$transaction(async (tx) => {
    // 権限は読んだ時点のロールで判断したので、書き込み時点でも同じロールのときだけ更新する。
    // 先にロックを取り、監査に渡す更新前の値はロック後に読み直す
    if (isPlatformAdmin) {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} FOR UPDATE`
    } else {
      const tenantId = actor.tenantId ?? '__no_tenant__'
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`
    }
    const before = await tx.user.findFirst({
      where: {
        id,
        ...(!isPlatformAdmin && { tenantId: actor.tenantId ?? '__no_tenant__' }),
      },
    })
    if (!before) throw new NotFoundError('ユーザー')
    if (before.role !== initial.role) {
      throw new ConflictError('別の操作でユーザーのロールが変わりました。画面を読み込み直してからやり直してください')
    }

    // PostgreSQL は行ロック待ちのあと WHERE を評価し直す。昇格中のユーザーを古い権限で変更しない
    const result = await tx.user.updateMany({
      where: { id, role: initial.role },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.role !== undefined && { role: input.role }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        // 有効化の操作はロックアウトの解除も兼ねる（#78）。ロック中の利用者を
        // 管理者が 15 分待たせずに戻せるようにする
        ...(input.isActive === true && { failedLoginCount: 0, lockedUntil: null }),
        // 再有効化したときに失効前のアクセストークンが復活しないようセッション版も進める
        ...(input.isActive === false && { sessionVersion: { increment: 1 } }),
      },
    })
    if (result.count !== 1) {
      throw new ConflictError('別の操作でユーザーのロールが変わりました。画面を読み込み直してからやり直してください')
    }
    const updated = await tx.user.findUniqueOrThrow({ where: { id } })


    // 無効化したユーザーのセッションは即座に断つ（リフレッシュトークンを全削除）。
    // アクセストークンは authenticate が毎リクエスト isActive を確認するので（#78）、
    // これで次のリクエストからすべての端末がログアウトされる
    if (input.isActive === false) {
      await tx.refreshToken.deleteMany({ where: { userId: id } })
    }
    return { before: stripPassword(before), after: stripPassword(updated) }
  })
}

/**
 * 一時パスワードを作る（passwordSchema を満たす12文字）。
 * 見間違えやすい文字（0/O・1/l/I）は使わない。記号は口頭やメールで伝えても紛れにくいものだけ
 */
export function generateTemporaryPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghijkmnpqrstuvwxyz'
  const digits = '23456789'
  const symbols = '#$%&+=?@'
  const all = upper + lower + digits + symbols
  const pick = (chars: string) => chars[randomInt(chars.length)]
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)]
  while (chars.length < 12) chars.push(pick(all))
  // 先頭3文字の種類が固定にならないよう並べ替える
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

/**
 * 管理者による一時パスワードの発行（#89）。
 *
 * 手渡し以外はSMTP受付を確認してから更新を確定する。
 * 対象の選び方は updateUserService と同じ（テナント内のみ、MANAGER は ADMIN を対象にできない、
 * 運営ユーザーは運営だけ）。自分自身はパスワード変更画面を使うので対象外。
 */
export async function resetUserPasswordService(
  id: string,
  actor: UserActor,
  manualHotelId?: string,
  audit: { ipAddress?: string; userAgent?: string } = {}
): Promise<{ user: SafeUser; temporaryPassword: string | null }> {
  if (manualHotelId !== undefined && actor.role !== 'PLATFORM_ADMIN') {
    throw new ApiError(403, '運営のみ手渡しで発行できます')
  }
  const isPlatformAdmin = actor.role === 'PLATFORM_ADMIN'
  const target = await prisma.user.findFirst({
    where: { id, ...(!isPlatformAdmin && { tenantId: actor.tenantId ?? '__no_tenant__' }) },
  })
  if (!target) throw new NotFoundError('ユーザー')
  if (outsideActorHotel(actor, target)) throw new NotFoundError('ユーザー')

  if (id === actor.userId) {
    throw new BadRequestError('自分のパスワードは設定タブの「パスワード変更」から変更してください')
  }
  if (!isPlatformAdmin && target.role === 'PLATFORM_ADMIN') {
    throw new ApiError(403, '運営（PLATFORM_ADMIN）ユーザーのパスワードを発行できるのは運営のみです')
  }
  if (actor.role === 'MANAGER' && target.role === 'ADMIN') {
    throw new ApiError(403, 'ADMIN ユーザーのパスワードを発行できるのは ADMIN のみです')
  }

  if (manualHotelId !== undefined && (!target.isActive || target.hotelId !== manualHotelId ||
      !target.tenantId || target.role === 'PLATFORM_ADMIN' ||
      !await prisma.hotel.findFirst({ where: { id: manualHotelId, tenantId: target.tenantId, isActive: true } }))) {
    throw new NotFoundError('対象施設の有効なユーザー')
  }
  const temporaryPassword = generateTemporaryPassword()
  const password = await hashPassword(temporaryPassword)
  const user = await prisma.$transaction(async (tx) => {
    // 本人のパスワードは履歴に残す（一時パスワードから元のパスワードに戻させない）
    // ロックアウト中の利用者を戻す手段も兼ねる（#78）。一時パスワードの発行時刻を期限の起点にする
    await replacePassword(
      tx,
      target,
      {
        password,
        mustChangePassword: true,
        passwordChangedAt: new Date(),
        failedLoginCount: 0,
        lockedUntil: null,
        sessionVersion: { increment: 1 },
      },
      // 権限は読んだ時点のロールで判断した。昇格が先に済んでいたら発行し直さない
      { email: target.email, role: target.role, hotelId: target.hotelId, tenantId: target.tenantId, isActive: target.isActive },
      '別の操作でユーザーのロールかパスワードが変わりました。画面を読み込み直してからやり直してください'
    )
    const updated = await tx.user.findUniqueOrThrow({ where: { id } })
    // 以前のパスワードで作られたセッションはすべて断つ
    await tx.refreshToken.deleteMany({ where: { userId: id } })
    const manual = manualHotelId !== undefined
    await writeAuditLog({
      ...audit,
      tenantId: updated.tenantId,
      userId: actor.userId,
      action: 'PASSWORD_RESET',
      entity: 'User',
      entityId: updated.id,
      newValue: { email: updated.email, emailSent: !manual, delivery: manual ? 'manual' : 'email' },
    }, tx)
    // SMTP失敗なら履歴・セッション・成功監査もまとめてロールバック。再送はしない。
    if (!manual && !await sendTemporaryPasswordMail({
      kind: 'reset', to: updated.email, name: updated.name, temporaryPassword,
    })) {
      throw new ApiError(503, 'メールの送信を確認できませんでした。パスワードは変更していません。届いても今回のメールは使用しないでください。')
    }
    return updated
  }, { timeout: 15000 })
  return { user: stripPassword(user), temporaryPassword: manualHotelId === undefined ? null : temporaryPassword }
}
