import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// CSP 以外のセキュリティヘッダ（#85）。CSP はリクエストごとの nonce が要るため
// middleware.ts（lib/security-headers.ts）で付ける。
// Strict-Transport-Security は HTTPS で配信したときだけブラウザが解釈する
const SECURITY_HEADERS = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: path.resolve(__dirname, ".."),
  // X-Powered-By: Next.js を出さない（#85）
  poweredByHeader: false,
  // 本番イメージには必要な依存だけを載せる（devDependencies を含む全 node_modules を配らない）。
  // standalone では `next start` が非対応なので、Docker イメージのビルドだけ NEXT_STANDALONE=true を付ける。
  // pnpm monorepo では tracing 起点をリポジトリの根にしないと、必要な依存が standalone に入らない
  ...(process.env.NEXT_STANDALONE === 'true'
    ? { output: 'standalone', outputFileTracingRoot: path.resolve(__dirname, '..') }
    : {}),
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }]
  },
  env: {
    // デモモードは opt-in。lib/api/ 側で「"true" のときだけ有効」と判定する。
    // 未設定時は '' がインライン化されて無効になり、デモ分岐はツリーシェイクで成果物から消える
    // （scripts/verify-demo-mode.mjs --expect-disabled で検証できる）。
    // クライアントへのUI確認・デモ用ビルドでのみ NEXT_PUBLIC_DEMO_MODE=true を設定する。
    NEXT_PUBLIC_DEMO_MODE: process.env.NEXT_PUBLIC_DEMO_MODE ?? '',
    // デモの運営ログイン（テナント管理・トライアル管理）を出すか。配布用のデモ URL では設定せず、
    // 運営用の別 URL（別の Vercel プロジェクト）でだけ "true" にする。デモモードが無効なら意味を持たない
    NEXT_PUBLIC_DEMO_ADMIN_CONSOLE: process.env.NEXT_PUBLIC_DEMO_ADMIN_CONSOLE ?? '',
  },
  images: {
    unoptimized: true,
  },
  webpack: (config) => {
    // コンパイルタイムアウトを延長
    config.watchOptions = {
      ...config.watchOptions,
      aggregateTimeout: 600,
      poll: 1000,
    }
    // Shared ESM uses runtime .js imports; resolve its TypeScript sources in Next builds.
    config.resolve.extensionAlias = { ...config.resolve.extensionAlias, ".js": [".ts", ".tsx", ".js"] }
    // Path aliases for shared types
    config.resolve.alias = {
      ...config.resolve.alias,
      '@shared': path.resolve(__dirname, '../shared'),
    }
    return config
  },
  // 開発サーバーのタイムアウト設定
  onDemandEntries: {
    maxInactiveAge: 60 * 1000,
    pagesBufferLength: 5,
  },
  // /api/* の中継は app/api/[...path]/route.ts のルートハンドラで行う。
  // rewrites() の destination は `next build` 時に routes-manifest.json へ焼き込まれ、
  // 実行時の BACKEND_URL では差し替えられないため、ここでは定義しない（F-10）。
}

export default nextConfig
