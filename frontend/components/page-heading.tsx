import type { ReactNode } from "react"

export function PageHeading({ title, description, eyebrow, actions }: {
  title: string
  description?: string
  eyebrow?: string
  actions?: ReactNode
}) {
  return <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pb-1">
    <div className="min-w-0 flex-1 basis-48">
      {eyebrow && <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground">{eyebrow}</p>}
      <h1 className="text-balance text-[22px] font-medium leading-snug tracking-tight sm:text-[26px]">{title}</h1>
      {description && <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{description}</p>}
    </div>
    {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
  </header>
}
