import type React from "react"
import type { Metadata, Viewport } from "next"
import { headers } from "next/headers"
import { Noto_Sans_JP } from "next/font/google"
import { Analytics } from "@vercel/analytics/next"
import { ThemeProvider } from "@/components/theme-provider"
import { Toaster } from "@/components/ui/sonner"
import { APP_NAME } from "@/lib/brand"
import { metadataBaseUrl } from "@/lib/metadata-base"
import "./globals.css"

// 採用したロゴ資料と同じ日本語の文字組を使用する。
const noto = Noto_Sans_JP({ subsets: ["latin"], variable: "--font-noto", display: "swap" })
const description = "料金設定・実績分析・需要予測をひとつに。ホテル収益管理システム「レブスト」。"
// OGP画像などの相対URLを、AWS/Vercelの公開URLへ解決する。
const publicMetadataBase = metadataBaseUrl(process.env.APP_PUBLIC_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL)

export const viewport: Viewport = {
  // Android Chromeでは、キーボードの表示で本文の高さも縮めてチャットの最新回答を隠さない。
  interactiveWidget: "resizes-content",
}

export const metadata: Metadata = {
  ...(publicMetadataBase ? { metadataBase: publicMetadataBase } : {}),
  title: APP_NAME,
  applicationName: APP_NAME,
  description,
  openGraph: { title: `${APP_NAME} | ホテル収益管理システム`, description, siteName: APP_NAME, locale: "ja_JP", type: "website" },
  twitter: { card: "summary_large_image", title: `${APP_NAME} | ホテル収益管理システム`, description },
  appleWebApp: { title: APP_NAME },
  robots: { index: false, follow: false },
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // middleware.ts が作った CSP の nonce。next-themes はテーマのちらつき防止に
  // インラインスクリプトを出すため、同じ nonce を渡さないと CSP で止まる（#85）。
  // headers() を読むのでページは動的レンダリングになる（nonce はリクエストごとに変わるため必須）
  const nonce = (await headers()).get("x-nonce") ?? undefined

  return (
    // next-themes は描画前に html へ class を付けるため suppressHydrationWarning が必要（U-12）
    <html lang="ja" suppressHydrationWarning>
      <body className={`${noto.variable} font-sans antialiased`}>
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
          nonce={nonce}
        >
          {children}
          <Toaster />
        </ThemeProvider>
        {/* Vercel Insights のスクリプトは Vercel 上にしか存在しない。セルフホストでは
            毎リクエスト 404 になるため、Vercel 環境でのみ読み込む（F-9）。 */}
        {process.env.NEXT_PUBLIC_VERCEL_ENV ? <Analytics /> : null}
      </body>
    </html>
  )
}
