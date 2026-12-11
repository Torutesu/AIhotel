"use client"

// 外部要因の一覧（気候要因・インバウンド動向・アクセスなど — 2026-10 の画面修正）。
// 要因のケースが増えても見られるよう、カードをクリックすると全件を表で開き、CSV に書き出せる。
// 中身は GET /external-signals/factors（天気は気象庁、ほかは外部要因エージェントが集めた市場の動き — D-13）。

import { isDemoModeEnabled } from "@/lib/api"
import { Download } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { downloadCsv, fileDateStamp } from "@/lib/csv-export"
import { FACTOR_SOURCE_LABELS, FACTOR_STATUS_LABELS, FACTOR_TREND_LABELS, factorsToCsvRows, type ExternalFactorRow } from "./factors"

interface FactorListDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
  category: string
  factors: ExternalFactorRow[]
  /** 天気の行があるときの出典（「出典：気象庁ホームページ」） */
  attribution?: string | null
}

export function FactorListDialog({ open, onOpenChange, onCloseAutoFocus, category, factors, attribution }: FactorListDialogProps) {
  const kpiCount = factors.reduce((sum, f) => sum + (f.kpis?.length ?? 0), 0)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus} className="max-h-[90vh] w-full overflow-y-auto sm:!max-w-[90vw] lg:!max-w-[70vw]">
        <DialogHeader>
          <DialogTitle>{category}の一覧</DialogTitle>
          <DialogDescription>
            {factors.length}項目・指標{kpiCount}件。CSV に書き出して社内の資料やほかのツールで使えます。
          </DialogDescription>
        </DialogHeader>
        {factors.length === 0 && (
          <p className="text-sm text-muted-foreground">この区分の情報はまだありません。取得状況は「外部要因の取得状況」で確認できます。</p>
        )}
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            disabled={factors.length === 0}
            onClick={() => downloadCsv(`外部需要動向_${category}_${fileDateStamp()}${isDemoModeEnabled() ? "_サンプル" : ""}.csv`, factorsToCsvRows(category, factors, isDemoModeEnabled()))}
          >
            <Download className="h-4 w-4" aria-hidden />
            CSV出力
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2 pr-3 font-medium">項目</th>
                <th className="py-2 pr-3 font-medium">状況</th>
                <th className="py-2 pr-3 font-medium">傾向</th>
                <th className="py-2 pr-3 font-medium">内容</th>
                <th className="py-2 pr-3 font-medium">指標</th>
                <th className="py-2 font-medium">出どころ</th>
              </tr>
            </thead>
            <tbody>
              {factors.map((f) => (
                <tr key={f.name} className="border-b align-top last:border-0">
                  <td className="whitespace-nowrap py-2 pr-3 font-medium">{f.name}</td>
                  <td className="py-2 pr-3">
                    <Badge variant={f.status === "normal" ? "secondary" : "outline"} className="whitespace-nowrap text-[11px]">
                      {FACTOR_STATUS_LABELS[f.status] ?? f.status}
                    </Badge>
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 text-xs">{FACTOR_TREND_LABELS[f.trend] ?? f.trend}</td>
                  <td className="py-2 pr-3 text-xs leading-relaxed text-muted-foreground">{f.note}</td>
                  <td className="py-2 text-xs">
                    {f.kpis && f.kpis.length > 0 ? (
                      <dl className="space-y-1">
                        {f.kpis.map((k) => (
                          <div key={k.label} className="flex flex-wrap gap-x-2">
                            <dt className="text-muted-foreground">{k.label}</dt>
                            <dd className="font-semibold tabular-nums">{k.value}</dd>
                            {k.hint && <span className="text-[10px] text-muted-foreground">（{k.hint}）</span>}
                          </div>
                        ))}
                      </dl>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="whitespace-nowrap py-2 text-xs">
                    {f.sourceUrl && /^https?:\/\//.test(f.sourceUrl) ? (
                      <a href={f.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                        {FACTOR_SOURCE_LABELS[f.source ?? ""] ?? "根拠"}
                      </a>
                    ) : (
                      (FACTOR_SOURCE_LABELS[f.source ?? ""] ?? "-")
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {attribution && factors.some((f) => f.source === "jma") && <p className="text-[11px] text-muted-foreground">{attribution}</p>}
      </DialogContent>
    </Dialog>
  )
}
