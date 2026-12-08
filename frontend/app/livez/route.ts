// 画面（Next.js）の liveness（#139）。ページを描画せず、プロセスが応答できるかだけを返す。
// コンテナの HEALTHCHECK と ALB のヘルスチェックはこのパスを使う。`/` を取りに行くと、
// ページの描画（サーバーコンポーネント・CSP の nonce 付け）まで走って重く、描画の不具合でタスクが入れ替えられる。
// バックエンドの状態は見ない（バックエンドの障害で画面のタスクまで入れ替えさせない）。

export const dynamic = "force-dynamic"

export function GET() {
  return Response.json(
    { success: true, data: { status: "ok", timestamp: new Date().toISOString() } },
    { headers: { "Cache-Control": "no-store" } }
  )
}
