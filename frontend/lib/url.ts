/** 外部サイトへのリンクに使ってよい URL だけを返す。http(s) 以外（javascript: など）はリンクにしない */
export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null
  } catch {
    return null
  }
}
