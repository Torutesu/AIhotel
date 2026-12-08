"use client"

import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ArrowLeftRight } from "lucide-react"
import { cn } from "@/lib/utils"

/** 列名・対象日を残して比較する業務表。表の中だけをスクロールする。 */
export function DataTableViewport({ children, label, bounded = false, className }: {
  children: ReactNode
  label: string
  bounded?: boolean
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const descriptionId = useId()
  const [wide, setWide] = useState(false)

  useEffect(() => {
    const viewport = ref.current
    if (!viewport) return
    const update = () => setWide(viewport.scrollWidth > viewport.clientWidth + 1)
    update()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(update)
    observer.observe(viewport)
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild)
    return () => observer.disconnect()
  }, [children])

  return (
    <div className="min-w-0">
      {wide && <p id={descriptionId} className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <ArrowLeftRight className="size-3.5 shrink-0" aria-hidden />
        横にスクロールして比較できます
      </p>}
      <div ref={ref} role="region" aria-label={label} aria-describedby={wide ? descriptionId : undefined}
        tabIndex={0} data-testid="data-table-viewport"
        className={cn("data-table-viewport relative w-full overflow-auto rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", bounded && "max-h-[min(36rem,70dvh)]", className)}>
        {children}
      </div>
    </div>
  )
}
