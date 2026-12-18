"use client"

const options = [
  ["all", "すべて"], ["adr", "トータルADR"], ["individualAdr", "個人ADR"], ["groupAdr", "団体ADR"],
] as const
export type AdrSeries = typeof options[number][0]

export function AdrSeriesPicker({ value, onChange, available }: {
  value: AdrSeries
  onChange: (value: AdrSeries) => void
  available: { adr: boolean; individualAdr: boolean; groupAdr: boolean }
}) {
  return (
    <div className="space-y-1">
      <div role="group" aria-label="ADRの表示切替" className="flex flex-wrap gap-1">
        {options.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
            className="min-h-9 rounded-md border px-3 text-xs font-medium transition-colors hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground">
            {label}
          </button>
        ))}
      </div>
      {value !== "all" && !available[value] && (
        <p role="status" className="text-xs text-muted-foreground">選択したADRは対象日の予約明細から算出できません。</p>
      )}
    </div>
  )
}
