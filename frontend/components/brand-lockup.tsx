import { APP_NAME, APP_NAME_EN } from "@/lib/brand"
import { cn } from "@/lib/utils"

/** favicon と同じ R マーク。ログイン・ナビゲーションで比率と基準線を統一する。 */
export function BrandLockup({ compact = false, size = "default", className }: {
  compact?: boolean
  size?: "small" | "default" | "large"
  className?: string
}) {
  return <div className={cn("inline-flex min-w-0 items-center gap-3", className)} aria-label={compact ? APP_NAME : undefined}>
    <svg viewBox="0 0 32 32" aria-hidden className={cn("shrink-0", size === "large" ? "size-11" : size === "small" ? "size-8" : "size-9")}>
      <rect width="32" height="32" rx="7" className="fill-primary" />
      <path d="M9 23.5V8.5h5.5a3.75 3.75 0 0 1 0 7.5H9M13.5 16l5 7.5" className="stroke-primary-foreground" strokeWidth="2.6" strokeLinecap="square" fill="none" />
      <circle cx="23" cy="10.5" r="2.2" className="fill-primary-foreground" />
    </svg>
    {!compact && <div className="min-w-0">
      <span className={cn("block truncate font-semibold leading-tight tracking-[0.04em]", size === "large" ? "text-2xl" : "text-base")}>{APP_NAME}</span>
      <span className="mt-1 block truncate text-[10px] font-medium leading-none tracking-[0.06em] text-muted-foreground">{APP_NAME_EN}</span>
    </div>}
  </div>
}
