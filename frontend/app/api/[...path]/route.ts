// バックエンドAPIへのリバースプロキシ（same-origin 中継）。
//
// ブラウザは常に same-origin の /api/* を叩く（frontend/lib/api/）。ここで
// サーバー側だけが知る BACKEND_URL へ中継するため、バックエンドのURLがブラウザに
// 露出せず、CORS 設定も不要になる。
//
// next.config.mjs の rewrites() ではなくルートハンドラを使う理由:
// rewrites の destination は `next build` 時に .next/routes-manifest.json へ
// 焼き込まれるため、実行時に環境変数を差し替えても反映されない。
// コンテナイメージを一度ビルドして環境ごとに BACKEND_URL を変える運用
// （docker/frontend.Dockerfile の想定）では、ここで毎リクエスト解決する必要がある。

import { type NextRequest } from 'next/server'

import { BACKEND_UNREACHABLE_HEADER } from '@/lib/backend-unreachable'
import { HOP_BY_HOP, upstreamRequestHeaders } from '@/lib/backend-proxy'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function backendOrigin(): string {
  return (
    process.env.BACKEND_URL || process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:3001'
  ).replace(/\/$/, '')
}

function filterHeaders(source: Headers): Headers {
  const out = new Headers()
  source.forEach((value, key) => {
    const lower = key.toLowerCase()
    // 到達不能の目印はこの中継だけが付ける。上流の同名ヘッダーは中継しない。
    // content-encoding は Node/undici の fetch がbodyを展開した後でも残るため、
    // そのまま返すとブラウザが二重に展開しようとする。展開済みのbodyに合わせて外す
    if (!HOP_BY_HOP.has(lower) && lower !== BACKEND_UNREACHABLE_HEADER && lower !== 'content-encoding') out.append(key, value)
  })
  return out
}

async function proxy(request: NextRequest, path: string[]): Promise<Response> {
  const target = `${backendOrigin()}/api/${path.join('/')}${request.nextUrl.search}`

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
  let upstream: Response
  try {
    const init: RequestInit & { duplex?: 'half' } = {
      method: request.method,
      headers: upstreamRequestHeaders(request),
      // 本文を一度 ArrayBuffer にすると、大きいリクエストが全量メモリに乗る。
      // Node runtime では stream をそのまま中継し、backend 側の body 制限に任せる
      body: hasBody ? request.body : undefined,
      redirect: 'manual',
      cache: 'no-store',
    }
    if (hasBody) init.duplex = 'half'
    upstream = await fetch(target, init)
  } catch {
    // バックエンドに到達できない場合も API 契約どおりの JSON を返す。
    // これによりクライアント側は「サーバーエラー(502)」ではなく通常のエラー表示ができる。
    // バックエンド自身のエラーと区別できるよう目印のヘッダーを付ける（デモモードの発動条件）
    return Response.json(
      { success: false, error: 'バックエンドに接続できません' },
      { status: 502, headers: { [BACKEND_UNREACHABLE_HEADER]: '1' } }
    )
  }

  // PDF / Excel などバイナリも、そのまま stream で返す。ArrayBuffer にすると
  // 大きい応答が全量メモリに乗り、同時接続数だけ frontend のメモリを使う
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: filterHeaders(upstream.headers),
  })
}

type Context = { params: Promise<{ path: string[] }> }

export async function GET(request: NextRequest, ctx: Context) {
  return proxy(request, (await ctx.params).path)
}
export async function POST(request: NextRequest, ctx: Context) {
  return proxy(request, (await ctx.params).path)
}
export async function PUT(request: NextRequest, ctx: Context) {
  return proxy(request, (await ctx.params).path)
}
export async function PATCH(request: NextRequest, ctx: Context) {
  return proxy(request, (await ctx.params).path)
}
export async function DELETE(request: NextRequest, ctx: Context) {
  return proxy(request, (await ctx.params).path)
}
export async function HEAD(request: NextRequest, ctx: Context) {
  return proxy(request, (await ctx.params).path)
}
export async function OPTIONS(request: NextRequest, ctx: Context) {
  return proxy(request, (await ctx.params).path)
}
