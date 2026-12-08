"use client"

import { Sparkles } from "lucide-react"

// ダッシュボードのAI解説（U-15 で dashboard-tab.tsx から分割）
// GET /dashboard/ai-summary の実データ（現在は seed の AiComment）。
// 当月だけでなく先々（翌月以降）の見通しも知らせる（PDF a01）。本文の行頭の【当月】【先々】は見出しとして表示する。

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import type { AiSummary } from "@/lib/api"

/** 本文を段落に分け、行頭の【…】を見出しとして取り出す（純関数） */
export function splitSummaryParagraphs(content: string): Array<{ heading: string | null; text: string }> {
  return content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const m = /^【([^】]+)】\s*(.*)$/.exec(line)
      return m ? { heading: m[1], text: m[2] } : { heading: null, text: line }
    })
}

interface AiSummaryCardProps {
  summary: AiSummary | null
  loading: boolean
}

export function AiSummaryCard({ summary, loading }: AiSummaryCardProps) {
  return (
    <Card className="border-border bg-card">
      <CardHeader className="pb-1">
        <CardTitle className="flex items-center gap-2 text-base font-medium">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-secondary"><Sparkles className="size-4" aria-hidden /></span>
          AI解説
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ) : summary?.content ? (
          <>
            {/* 本文は160px以内。長い解説は枠内でスクロールする */}
            <div role="region" aria-label="AI解説の本文" tabIndex={0} className="max-h-40 space-y-2 overflow-y-auto overscroll-contain text-sm leading-relaxed">
              {splitSummaryParagraphs(summary.content).map((p, i) => (
                <p key={i} className="whitespace-pre-wrap">
                  {p.heading && <span className="mr-2 inline-block rounded-md bg-secondary px-2 py-0.5 text-xs font-semibold">【{p.heading}】</span>}
                  {p.text}
                </p>
              ))}
            </div>
            {/* 対象年月に連動させず、最新の1件を出す（当月と先々をまとめて知らせる — PDF a01） */}
            <p className="mt-4 border-t pt-3 text-[11px] text-muted-foreground">
              最新の解説（生成日時: {new Date(summary.generatedAt).toLocaleString("ja-JP")}）
            </p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">AI解説はまだ生成されていません。</p>
        )}
      </CardContent>
    </Card>
  )
}
