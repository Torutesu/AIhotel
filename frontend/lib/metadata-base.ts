/** OGP/Twitter画像の基準URLを解決する。metadata 用の補助設定で画面自体を落とさない。 */
export function metadataBaseUrl(configuredPublicUrl?: string, vercelProductionHost?: string): URL | undefined {
  const configured = configuredPublicUrl?.trim()
  const vercelHost = vercelProductionHost?.trim()
  const value = configured || vercelHost
  if (!value) return undefined
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`)
    return url.protocol === "https:" || url.protocol === "http:" ? url : undefined
  } catch {
    return undefined
  }
}
