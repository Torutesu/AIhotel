import type { Request, Response, NextFunction } from 'express'
import { Prisma } from '@prisma/client'
import { ZodError } from 'zod'
import { config } from '../lib/config.js'
import { logger } from '../utils/logger.js'

// ======================================
// Custom Error Classes
// ======================================

export class ApiError extends Error {
  public statusCode: number
  public errors?: Array<{ field: string; message: string }>
  public isOperational: boolean

  constructor(
    statusCode: number,
    message: string,
    errors?: Array<{ field: string; message: string }>,
    isOperational = true
  ) {
    super(message)
    this.statusCode = statusCode
    this.errors = errors
    this.isOperational = isOperational
    
    // Maintains proper stack trace for where error was thrown
    Error.captureStackTrace(this, this.constructor)
  }
}

export class NotFoundError extends ApiError {
  constructor(resource = 'リソース') {
    super(404, `${resource}が見つかりません`)
  }
}

// 401 / 403 は authenticate・requireRole が ApiError を直接投げるため、
// 専用クラス（UnauthorizedError / ForbiddenError）は使われておらず削除した（C-11）

export class BadRequestError extends ApiError {
  constructor(message = '不正なリクエストです', errors?: Array<{ field: string; message: string }>) {
    super(400, message, errors)
  }
}

export class ConflictError extends ApiError {
  constructor(message = 'リソースが競合しています') {
    super(409, message)
  }
}

// ======================================
// API Response Interface
// ======================================

export interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  message?: string
  errors?: Array<{ field: string; message: string }>
  meta?: {
    page?: number
    limit?: number
    total?: number
    totalPages?: number
  }
}

// ======================================
// Error Handler Middleware
// ======================================

/** express.json（body-parser）のエラーの種類。ほかのエラーなら undefined */
function bodyParserErrorType(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('type' in err)) return undefined
  const type = (err as { type: unknown }).type
  return typeof type === 'string' ? type : undefined
}

/** 値の長さ・型・必須など、送られた値に原因がある Prisma のエラー */
const INVALID_DATA_CODES = new Set(['P2000', 'P2005', 'P2006', 'P2007', 'P2011', 'P2012', 'P2013', 'P2014', 'P2019', 'P2020', 'P2023'])
/** 接続できない・切れた・時間切れ・接続プール待ち・書き込みの競合 */
const TRANSIENT_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2034'])

/** 送り直せば通る DB エラーか。生 SQL（P2010）は PostgreSQL の SQLSTATE で見分ける */
export function isTransientDatabaseError(err: Prisma.PrismaClientKnownRequestError): boolean {
  if (TRANSIENT_CODES.has(err.code)) return true
  if (err.code !== 'P2010') return false
  const sqlState = String(err.meta?.code ?? '')
  return /^(08...|57P0[1-3]|53...|40001|40P01|55P03)$/.test(sqlState)
}

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  // Default error values
  let statusCode = 500
  let message = 'サーバーエラーが発生しました'
  let errors: Array<{ field: string; message: string }> | undefined
  let isOperational = false

  // Handle known error types
  if (err instanceof ApiError) {
    statusCode = err.statusCode
    message = err.message
    errors = err.errors
    isOperational = err.isOperational
  } else if (err instanceof ZodError) {
    statusCode = 400
    message = 'バリデーションエラー'
    errors = err.issues.map((e) => ({
      field: e.path.join('.'),
      message: e.message,
    }))
    isOperational = true
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // 旧実装は「code が文字列の Error」を全て Prisma エラー扱いしていたため、
    // fs の ENOENT 等まで 400「データベースエラー」になっていた（S-2）。instanceof で厳密に判定する
    isOperational = true
    switch (err.code) {
      case 'P2002':
        statusCode = 409
        message = '既に存在するデータです'
        break
      case 'P2025':
        statusCode = 404
        message = 'データが見つかりません'
        break
      case 'P2003':
        statusCode = 400
        message = '関連するデータが存在しません'
        break
      default:
        if (isTransientDatabaseError(err)) {
          // 接続断・混雑・デッドロックは送り直せば通る。400 で返すと取得 PC が「データの誤り」と受け取り、再送用にためない
          statusCode = 503
          message = 'データベースが混み合っています。時間をおいてもう一度お試しください'
        } else if (INVALID_DATA_CODES.has(err.code)) {
          statusCode = 400
          message = '入力データが不正です'
        } else {
          statusCode = 500
          message = 'データベースエラーが発生しました'
        }
    }
  } else if (err instanceof Prisma.PrismaClientInitializationError) {
    // 起動してから一度も DB につながっていないときは、P1001 ではなくこの型で投げられる
    statusCode = 503
    message = 'データベースに接続できません。時間をおいてもう一度お試しください'
    isOperational = true
  } else if (err instanceof Prisma.PrismaClientValidationError) {
    statusCode = 400
    message = '入力データが不正です'
    isOperational = true
  } else if (bodyParserErrorType(err) === 'entity.too.large') {
    // express.json の上限超え。以前は 500 になっていた
    statusCode = 413
    message = '送信データが大きすぎます'
    isOperational = true
  } else if (bodyParserErrorType(err) === 'entity.parse.failed') {
    statusCode = 400
    message = 'JSON の形式が正しくありません'
    isOperational = true
  }

  // Log the error。
  // req.headers / req.body をそのまま出力しない（Authorization・パスワード・リフレッシュトークンが
  // ログに残るため — S-2）。req は logger の serializer で安全なヘッダーのみに絞られ、
  // 万一含まれた場合も pino の redact でマスクされる
  // requestId を付けてリクエストログと突き合わせられるようにする（C-8）
  const requestId = req.id

  if (!isOperational || statusCode >= 500) {
    logger.error({
      err,
      req,
      requestId,
      statusCode,
      message,
    }, message)
  } else {
    logger.warn({
      requestId,
      statusCode,
      message,
      errors,
      path: req.originalUrl,
      method: req.method,
    }, message)
  }

  // Send response
  const response: ApiResponse = {
    success: false,
    error: message,
    ...(errors && { errors }),
    ...(config.isDevelopment && !isOperational && {
      message: err.message,
      stack: err.stack,
    }),
  }

  res.status(statusCode).json(response)
}

// ======================================
// Async Handler Wrapper
// ======================================

type AsyncRequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<unknown>

/**
 * Expressのasync関数をラップしてエラーハンドリングを自動化
 */
export function asyncHandler(fn: AsyncRequestHandler) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next)
  }
}
