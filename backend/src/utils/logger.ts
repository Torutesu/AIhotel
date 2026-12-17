import { randomUUID } from 'node:crypto'
import pino from 'pino'
import { config } from '../lib/config.js'

const LOG_LEVEL = config.LOG_LEVEL
const LOG_FORMAT = config.LOG_FORMAT
const IS_DEVELOPMENT = config.isDevelopment

// 機微情報のマスク（S-2）。誤ってリクエスト全体やボディをログに渡しても
// 認証情報・パスワード・トークンが平文で残らないようにする
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'req.body.password',
  'req.body.refreshToken',
  'headers.authorization',
  'headers.cookie',
  'body.password',
  'body.refreshToken',
  '*.password',
  '*.refreshToken',
  '*.accessToken',
  '*.authorization',
  '*.cookie',
]

// Pinoロガーの設定
const pinoOptions: pino.LoggerOptions = {
  level: LOG_LEVEL,
  // 本番環境ではタイムスタンプをISOフォーマットで出力
  timestamp: () => `,"time":"${new Date().toISOString()}"`,
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  // エラーオブジェクトのシリアライズ設定
  serializers: {
    err: pino.stdSerializers.err,
    // Express の Request をそのまま渡しても安全なヘッダーだけに絞る（Authorization/Cookie は出さない）
    req: (req) => ({
      id: req.id,
      method: req.method,
      // ルーター配下では req.url からマウント先のプレフィックスが落ちる（C-8）
      url: req.originalUrl ?? req.url,
      path: req.path,
      headers: {
        host: req.headers?.host,
        'user-agent': req.headers?.['user-agent'],
        'content-type': req.headers?.['content-type'],
      },
    }),
    res: (res) => ({
      statusCode: res.statusCode,
    }),
  },
  // ベース情報
  base: {
    service: 'hotel-revenue-backend',
    env: config.NODE_ENV,
  },
}

// 開発環境ではpino-prettyを使用して見やすく整形
const transport = IS_DEVELOPMENT && LOG_FORMAT !== 'json'
  ? {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    }
  : undefined

// Pinoロガーのインスタンス作成
const pinoLogger = transport
  ? pino(pinoOptions, pino.transport(transport))
  : pino(pinoOptions)

// ======================================
// Logger Interface
// ======================================

interface LogMeta {
  [key: string]: unknown
}

const REDACTED = '[REDACTED]'
const EXACT_SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'secret',
  'apikey',
  'integrationkey',
  'authorization',
  'cookie',
  'set-cookie',
  'otpauthuri',
  'recoverycode',
  'recoverycodes',
])
const SENSITIVE_KEY_WORDS = new Set(['password', 'token', 'secret', 'authorization', 'cookie', 'otpauth'])
// 値ではなく状態を表す項目までは隠さない（監査・障害調査に必要）
const NON_SECRET_KEYS = new Set([
  'passwordchangedat',
  'passwordexpireson',
  'passworddaysleft',
  'integrationkeyid',
  'apikeyid',
])

/** パスワード・トークン・鍵を持ちそうな項目名か。camelCase と区切り文字の両方を見る */
export function isSensitiveLogKey(key: string): boolean {
  const normalized = key.toLowerCase()
  if (NON_SECRET_KEYS.has(normalized)) return false
  if (EXACT_SENSITIVE_KEYS.has(normalized)) return true
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
  return words.some((word) => SENSITIVE_KEY_WORDS.has(word))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * ログへ渡すオブジェクトの機微な項目を再帰的に隠す。
 * pino の redact は決まった深さのパス指定なので、配列の中や任意の深さに入った値まではカバーできない。
 * Error・Date・Express の req/res のようなクラス由来のオブジェクトはシリアライザに任せ、そのまま返す。
 */
export function sanitizeLogValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    const result = value.map((item) => sanitizeLogValue(item, seen))
    seen.delete(value)
    return result
  }
  if (!isPlainObject(value)) return value
  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  const result = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isSensitiveLogKey(key) ? REDACTED : sanitizeLogValue(item, seen),
    ])
  )
  seen.delete(value)
  return result
}

function sanitizeLogMeta(meta: LogMeta): LogMeta {
  return sanitizeLogValue(meta) as LogMeta
}

interface SafeLogger {
  fatal(meta: LogMeta | string, message?: string): void
  error(meta: LogMeta | string | Error, message?: string): void
  warn(meta: LogMeta | string, message?: string): void
  info(meta: LogMeta | string, message?: string): void
  debug(meta: LogMeta | string, message?: string): void
  trace(meta: LogMeta | string, message?: string): void
  child(bindings: pino.Bindings): SafeLogger
}

type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'

function writeLog(instance: pino.Logger, level: LogLevel, meta: LogMeta | string | Error, message?: string): void {
  if (typeof meta === 'string') {
    if (level === 'fatal') instance.fatal(meta)
    else if (level === 'error') instance.error(meta)
    else if (level === 'warn') instance.warn(meta)
    else if (level === 'info') instance.info(meta)
    else if (level === 'debug') instance.debug(meta)
    else instance.trace(meta)
    return
  }

  if (level === 'error' && meta instanceof Error) {
    instance.error({ err: meta }, message || meta.message)
    return
  }

  const sanitized = sanitizeLogMeta(meta as LogMeta)
  if (level === 'fatal') instance.fatal(sanitized, message)
  else if (level === 'error') instance.error(sanitized, message)
  else if (level === 'warn') instance.warn(sanitized, message)
  else if (level === 'info') instance.info(sanitized, message)
  else if (level === 'debug') instance.debug(sanitized, message)
  else instance.trace(sanitized, message)
}

/** child 経由でも再帰マスクを外れないよう、pino の各レベルを同じルールで包む */
function createSafeLogger(instance: pino.Logger): SafeLogger {
  return {
    fatal: (meta, message) => writeLog(instance, 'fatal', meta, message),
    error: (meta, message) => writeLog(instance, 'error', meta, message),
    warn: (meta, message) => writeLog(instance, 'warn', meta, message),
    info: (meta, message) => writeLog(instance, 'info', meta, message),
    debug: (meta, message) => writeLog(instance, 'debug', meta, message),
    trace: (meta, message) => writeLog(instance, 'trace', meta, message),
    child: (bindings) => createSafeLogger(instance.child(sanitizeLogValue(bindings) as pino.Bindings)),
  }
}

export const logger = createSafeLogger(pinoLogger)

// ミドルウェアが必要とする最小限の構造だけを型で表す（C-11）。
// express の型に依存しないことで、ロガーを他の実行環境へ持ち出しやすくしている。
interface LoggableRequest {
  id?: string
  method?: string
  url?: string
  originalUrl?: string
  ip?: string
  headers: Record<string, string | string[] | undefined>
  socket?: { remoteAddress?: string }
}

interface LoggableResponse {
  statusCode: number
  setHeader(name: string, value: string): void
  on(event: 'finish', listener: () => void): void
}

// リクエスト相関 ID のヘッダー名（C-8）
export const REQUEST_ID_HEADER = 'x-request-id'

// クライアントが送ってきた値をそのままログに載せないよう、長さと文字種を制限する
const MAX_REQUEST_ID_LENGTH = 128
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]+$/

/**
 * リクエスト相関 ID を採番するミドルウェア（C-8）。
 *
 * 受信した x-request-id が使える形式ならそれを引き継ぎ（ロードバランサや
 * フロントエンドが採番したトレース ID をそのまま使えるようにする）、
 * 無ければ生成する。いずれの場合もレスポンスヘッダーに echo back し、
 * リクエストログ・エラーログの両方に含める。
 */
export function requestId() {
  return (req: LoggableRequest, res: LoggableResponse, next: () => void) => {
    const incoming = req.headers?.[REQUEST_ID_HEADER]
    const candidate = Array.isArray(incoming) ? incoming[0] : incoming
    const id =
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      candidate.length <= MAX_REQUEST_ID_LENGTH &&
      SAFE_REQUEST_ID.test(candidate)
        ? candidate
        : randomUUID()

    req.id = id
    res.setHeader(REQUEST_ID_HEADER, id)
    next()
  }
}

// HTTPリクエストログ用ミドルウェア
export function requestLogger() {
  return (req: LoggableRequest, res: LoggableResponse, next: () => void) => {
    const startTime = Date.now()

    // レスポンス完了時にログ出力
    res.on('finish', () => {
      const duration = Date.now() - startTime
      const logData = {
        requestId: req.id,
        method: req.method,
        // req.url はルーターにマウントされた時点でプレフィックスが落ちるため
        // （/api/v1/events/:id が /:id になる）、必ず originalUrl を使う（C-8）
        url: req.originalUrl ?? req.url,
        statusCode: res.statusCode,
        duration: `${duration}ms`,
        userAgent: req.headers['user-agent'],
        ip: req.ip || req.socket?.remoteAddress,
      }

      if (res.statusCode >= 500) {
        logger.error(logData, 'Request failed')
      } else if (res.statusCode >= 400) {
        logger.warn(logData, 'Request error')
      } else {
        logger.info(logData, 'Request completed')
      }
    })

    next()
  }
}

export default logger
