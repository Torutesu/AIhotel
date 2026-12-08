import { APP_NAME } from "@/lib/brand"
import { cn } from "@/lib/utils"

/** 2026-11-25 の提供ロゴ資料に基づく形状。出典は public/brand/README.md。 */
export function BrandLockup({ compact = false, size = "default", className }: {
  compact?: boolean
  size?: "small" | "default" | "large"
  className?: string
}) {
  return (
    <span role="img" aria-label={APP_NAME} data-brand="revest-20261125"
      className={cn("inline-flex shrink-0 items-center gap-3 text-foreground", className)}>
      <svg viewBox="0 0 40 44" aria-hidden="true" fill="currentColor"
        className={cn("w-auto shrink-0", size === "large" ? "h-10" : size === "small" ? "h-7" : "h-8")}>
        <path d="M10 12H15Q17 12 17 14V34A10 10 0 0 1 7 44H2Q0 44 0 42V22A10 10 0 0 1 10 12Z" />
        <path d="M33 0H38Q40 0 40 2V22A10 10 0 0 1 30 32H25Q23 32 23 30V10A10 10 0 0 1 33 0Z" />
      </svg>
      {!compact && <span aria-hidden="true"
        className={cn("whitespace-nowrap font-medium leading-8 tracking-[-0.025em]", size === "large" ? "text-[28px]" : size === "small" ? "text-xl" : "text-2xl")}>
        {APP_NAME}
      </span>}
    </span>
  )
}
