import type { Request, Response, NextFunction } from 'express'
import type { UserRole } from '@prisma/client'
import { verifyAccessToken, JWTPayload, type VerifiedAccessTokenPayload } from '../lib/auth.js'
import { ApiError, NotFoundError } from './errorHandler.js'
import { findActiveHotelService } from '../services/hotelsService.js'
import { recordPlatformAccess } from '../services/auditService.js'
import { resolveAuthSubjectService } from '../services/authService.js'
import { IP_NOT_ALLOWED_MESSAGE } from '../lib/ipAllowlist.js'

// Express Requestの拡張
declare global {
  namespace Express {
    interface Request {
      user?: JWTPayload
      /** リクエスト相関 ID（utils/logger.ts の requestId ミドルウェアが採番 — C-8） */
      id?: string
    }
  }
}

/**
 * 一時パスワードの変更待ち（mustChangePassword）のユーザーが使える API（#89）。
 * 本人がパスワードを変えるまで、ほかのデータには触れさせない
 */
const PASSWORD_CHANGE_ALLOWED_PATHS = new Set([
  '/api/v1/auth/password',
  '/api/v1/auth/me',
  '/api/v1/auth/logout',
  '/api/v1/auth/logout-all',
])

/**
 * 認証が必要なエンドポイント用ミドルウェア
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization
    
    if (!authHeader) {
      throw new ApiError(401, '認証が必要です')
    }
    
    const parts = authHeader.split(' ')
    
    if (parts.length !== 2 || parts[0] !== 'Bearer') {
      throw new ApiError(401, '無効な認証形式です')
    }
    
    const token = parts[1]
    let payload: VerifiedAccessTokenPayload
    try {
      payload = verifyAccessToken(token)
    } catch (error) {
      throw new ApiError(401, error instanceof Error ? error.message : '認証に失敗しました')
    }

    // 署名が正しくても、無効化・削除されたユーザーや契約停止中のテナントは通さない。
    // ロール・所属はトークン発行時の値ではなく DB の現在値を使い、降格や異動を
    // 次のリクエストから反映する（#78）
    const subject = await resolveAuthSubjectService(payload.userId, req.ip, payload.passwordChangedAt, payload.sessionVersion)
    if (!subject) {
      throw new ApiError(401, 'このアカウントは現在利用できません')
    }
    // テナントの IP 制限（#12）。許可リスト外からは、ログイン済みでも使わせない
    if (subject.networkBlocked) {
      throw new ApiError(403, IP_NOT_ALLOWED_MESSAGE)
    }

    const path = req.originalUrl.split('?')[0]
    // Provisioned review accounts have a reserved immutable ID namespace.
    // Never infer permission from a mutable email, display name or a JWT role.
    if (subject.userId.startsWith('viewer-')) {
      const personal = (req.method === 'PUT' && path === '/api/v1/auth/password') ||
        (req.method === 'POST' && ['/api/v1/auth/logout', '/api/v1/auth/logout-all', '/api/v1/chat',
          '/api/v1/auth/mfa/setup', '/api/v1/auth/mfa/enable', '/api/v1/auth/mfa/disable',
          '/api/v1/auth/mfa/recovery-codes'].includes(path))
      if (!subject.hotelId || !subject.tenantId || subject.role !== 'OPERATOR' ||
          (!personal && req.method !== 'GET' && req.method !== 'HEAD')) {
        throw new ApiError(403, '閲覧専用アカウントです。業務データは変更できません。')
      }
    }
    if (subject.mustChangePassword && !PASSWORD_CHANGE_ALLOWED_PATHS.has(path)) {
      throw new ApiError(403, 'パスワードの変更が必要です。新しいパスワードを設定してください')
    }

    const { mustChangePassword: _mustChange, networkBlocked: _blocked, ...user } = subject
    req.user = user
    next()
  } catch (error) {
    next(error)
  }
}

/**
 * 特定のロールが必要なエンドポイント用ミドルウェア
 * authenticate の後に使用すること
 *
 * PLATFORM_ADMIN（運営）は全ロールの上位集合として扱い、requireRole の指定に
 * 明示的に含まれていなくても常に通す（#62）。運営はテナントの新規作成・ホテルの
 * 払い出し・緊急サポートのために全操作を行える必要があり、既存ルートの
 * requireRole('ADMIN', 'MANAGER') を一つずつ書き換えると追加漏れが必ず起きるため、
 * ここで一元的に許可する。
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new ApiError(401, '認証が必要です'))
    }

    if (req.user.role !== 'PLATFORM_ADMIN' && !allowedRoles.includes(req.user.role)) {
      return next(new ApiError(403, 'この操作を行う権限がありません'))
    }

    next()
  }
}

/**
 * 特定のホテルへのアクセス権限をチェックするミドルウェア
 * authenticate の後に使用すること。
 *
 * アクセス範囲（N-6 / #62）:
 * - PLATFORM_ADMIN（運営）: 全テナント・全ホテル。テナントを越えられる唯一のロール
 * - ADMIN / MANAGER / OPERATOR で hotelId が設定済み: そのホテルのみ
 * - ADMIN / MANAGER / OPERATOR で hotelId が null: 自テナント内の全ホテル
 *   （複数施設を統括するレベニューマネージャー・テナント管理者向け。hotelId を
 *    持たないユーザーがどのホテルにもアクセスできず締め出されていた問題への対応）
 *
 * ADMIN（テナント管理者）は自テナント内では最上位だが、テナント境界は
 * MANAGER / OPERATOR とまったく同じに扱う。他テナントのデータは読めても書けてもいけない（#62）。
 *
 * テナントが異なる場合はロールを問わず 403、
 * 論理削除（isActive=false）されたホテルへのアクセスは 404 にする（S-5）。
 */
export function requireHotelAccess(hotelIdExtractor: (req: Request) => unknown) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        throw new ApiError(401, '認証が必要です')
      }

      // 抽出値は必ずここで型を確かめる。ルート側では validate() を先に置いて
      // zod 済みの値を渡す運用だが、順序を誤っても配列やオブジェクトが
      // そのまま比較に流れ込まないよう、この層でも弾く
      const rawHotelId = hotelIdExtractor(req)
      if (rawHotelId !== undefined && rawHotelId !== null && typeof rawHotelId !== 'string') {
        throw new ApiError(400, 'ホテルIDの形式が正しくありません')
      }
      const requestedHotelId = rawHotelId ?? undefined

      // 運営（PLATFORM_ADMIN）だけが全テナントのホテルにアクセスできる（#62）。
      // ADMIN は以降のテナント判定に落として自テナント内に閉じ込める。
      // hotelId 未指定は後段の zod 検証に任せる
      if (req.user.role === 'PLATFORM_ADMIN') {
        if (requestedHotelId) {
          const hotel = await findActiveHotelService(requestedHotelId)
          if (!hotel) throw new NotFoundError('ホテル')
          // 運営がテナントのデータを開いたことを残す（要件書 I-5・クラウドチェック 9-4。閲覧も含めて1年保持）
          await recordPlatformAccess({
            userId: req.user.userId,
            tenantId: hotel.tenantId,
            hotelId: hotel.id,
            method: req.method,
            path: req.originalUrl,
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
          })
        }
        return next()
      }

      if (!requestedHotelId) {
        throw new ApiError(400, 'ホテルIDが必要です')
      }

      // ホテル固定のユーザーは自ホテル以外を拒否する。
      // DB 参照より前に弾くことで、他ホテルの存在有無を 403/404 の差から
      // 推測できないようにする
      if (req.user.hotelId && req.user.hotelId !== requestedHotelId) {
        throw new ApiError(403, 'このホテルへのアクセス権限がありません')
      }

      // テナントに属さないユーザー（hotelId も tenantId も無い）はどのホテルにも触れない
      if (!req.user.tenantId) {
        throw new ApiError(403, 'このホテルへのアクセス権限がありません')
      }

      const hotel = await findActiveHotelService(requestedHotelId)
      if (!hotel) {
        throw new NotFoundError('ホテル')
      }

      // テナント越えは常に拒否する。
      // hotelId が null のユーザーにとってはここが唯一の境界であり、
      // hotelId を持つユーザーにとってはトークン発行後にテナントが変わった等の
      // 不整合を弾く二重チェックになる
      if (req.user.tenantId !== hotel.tenantId) {
        throw new ApiError(403, 'このホテルへのアクセス権限がありません')
      }

      next()
    } catch (error) {
      next(error)
    }
  }
}

