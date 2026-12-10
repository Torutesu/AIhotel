import { PrismaClient, type User } from '@prisma/client'
import { config } from './config.js'

// PrismaClient のシングルトンインスタンスを作成
// 開発環境でホットリロード時に複数のインスタンスが作成されるのを防ぐ

// 多要素認証の秘密（暗号化した鍵・回復コードのハッシュ・最後に使った時間帯）は、既定ではどのクエリでも読まない。
// ユーザーを応答や監査ログにそのまま出している所が多いため、漏れを1か所で止める。
// 読むのは多要素認証の処理（services/mfaService.ts）だけで、クエリごとに select で明示する
export const USER_SECRET_OMIT = {
  mfaSecret: true,
  mfaPendingSecret: true,
  mfaRecoveryCodes: true,
  mfaLastUsedStep: true,
} as const

/** 応答・監査ログに出してよいユーザー（パスワードと多要素認証の秘密を除く） */
export type SafeUser = Omit<User, 'password' | keyof typeof USER_SECRET_OMIT>

function createClient() {
  return new PrismaClient({ log: logLevels, omit: { user: USER_SECRET_OMIT } })
}

const globalForPrisma = globalThis as unknown as {
  prisma: ReturnType<typeof createClient> | undefined
}

// クエリログは既定で出さない。SQL本文が大量に出て他のログが読めなくなるうえ、
// 将来 Prisma のログ形式が変わった場合に値が混ざるリスクもあるため、
// 明示的に LOG_LEVEL=debug/trace を指定した開発環境でのみ有効にする。
const logLevels: ('query' | 'info' | 'warn' | 'error')[] = config.isDevelopment
  ? config.LOG_LEVEL === 'debug' || config.LOG_LEVEL === 'trace'
    ? ['query', 'info', 'warn', 'error']
    : ['warn', 'error']
  : ['error']

export const prisma = globalForPrisma.prisma ?? createClient()

if (!config.isProduction) {
  globalForPrisma.prisma = prisma
}

// Graceful shutdown は server.ts の disconnectDatabase() で行う。
// process.on('beforeExit') は process.exit() 経由の終了では発火しないため、
// ここでハンドラを登録しても確実な切断にはならない。
