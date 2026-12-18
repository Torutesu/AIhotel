"use client"

// 過去の予約日時点と現在の予約残高の比較（PC-1）。
// 予約明細の bookedDate / cancelledDate から残高を復元する。実績スナップショットの比較とは別に、
// 「まだ宿泊していない需要がどう増えたか」を見るためのカード。

import { useState } from "react"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { DataTableViewport } from "@/components/ui/data-table-viewport"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api } from "@/lib/api"
import { parseDateStr, toDateStr, todayJstStr } from "@/lib/date"
import { formatSignedPercent, formatSignedYen, formatPercent, formatYen } from "@/lib/format"
import type { BookingBalance, BookingComparison } from "@shared/pricing"

const DAY_MS = 86400000

function shiftIsoDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

interface BookingColumn {
  key: keyof BookingBalance
  label: string
  kind: "yen" | "count" | "percent"
  unit?: string
}

const BOOKING_COLUMNS: BookingColumn[] = [
  { key: "revenue", label: "予約室料売上", kind: "yen" },
  { key: "roomNights", label: "予約室数（延べ）", kind: "count", unit: "室泊" },
  { key: "adr", label: "予約ADR", kind: "yen" },
  { key: "occupancy", label: "予約稼働率", kind: "percent" },
  { key: "revPar", label: "予約RevPAR", kind: "yen" },
  { key: "guests", label: "予約人数（延べ）", kind: "count", unit: "人泊" },
]

function formatBookingValue(value: number | null, column: BookingColumn): string {
  if (value == null) return "未取得"
  if (column.kind === "yen") return formatYen(value)
  if (column.kind === "percent") return formatPercent(value)
  return `${Math.round(value).toLocaleString()}${column.unit ?? ""}`
}

function formatBookingDiff(before: number | null, current: number | null, column: BookingColumn): string {
  if (before == null || current == null) return "—"
  const diff = current - before
  if (column.kind === "yen") return formatSignedYen(diff)
  if (column.kind === "percent") return formatSignedPercent(diff)
  return `${diff >= 0 ? "+" : ""}${Math.round(diff).toLocaleString()}${column.unit ?? ""}`
}

export function BookingComparisonSection({ year, month }: { year: number; month: number }) {
  const { hotelId } = useAuth()
  const today = todayJstStr()
  const oldest = shiftIsoDate(today, -365)
  const [date, setDate] = useState(() => shiftIsoDate(today, -30))
  const validIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && toDateStr(parseDateStr(date)) === date
  const valid = validIsoDate && date >= oldest && date <= today

  const { data, loading, error, reload } = useApiQuery<BookingComparison>(
    hotelId && valid ? () => api.bookingComparison(hotelId, year, month, date) : null,
    [hotelId, year, month, date, valid],
    "予約比較を取得できませんでした",
  )

  const ready = data?.hotelId === hotelId && data.year === year && data.month === month && data.baseDate === date

  return (
    <Card>
      <CardHeader>
        <CardTitle>過去の予約日との比較</CardTitle>
        <p className="text-sm text-muted-foreground">
          宿泊対象：{year}年{month}月。同じ宿泊月の予約残高を、比較日と現在で見比べます。
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Label htmlFor="booking-base-date">比較日（365日前まで）</Label>
          <Input
            id="booking-base-date"
            type="date"
            value={date}
            min={oldest}
            max={today}
            onChange={(event) => setDate(event.target.value)}
            className="w-44"
          />
          <span className="text-sm text-muted-foreground">→ 現在：{today}</span>
        </div>

        {!valid ? (
          <p role="alert" className="text-sm text-negative">
            比較日は{oldest}〜{today}で選択してください。
          </p>
        ) : loading ? (
          <div className="space-y-2" role="status" aria-label="予約履歴を集計中">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : ready && data.before && data.current ? (
          <>
            <DataTableViewport label="予約残高の比較表">
              <table className="w-full min-w-[440px] border-collapse text-xs">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="border-r px-2 py-1.5 text-left font-medium">指標</th>
                    <th className="whitespace-nowrap border-r px-2 py-1.5 text-right font-medium">{date}時点</th>
                    <th className="border-r px-2 py-1.5 text-right font-medium">{today}時点</th>
                    <th className="px-2 py-1.5 text-right font-medium">増減</th>
                  </tr>
                </thead>
                <tbody>
                  {BOOKING_COLUMNS.map((column) => {
                    const before = data.before![column.key]
                    const current = data.current![column.key]
                    return (
                      <tr key={column.key} className="border-b hover:bg-muted/20">
                        <th scope="row" className="whitespace-nowrap border-r bg-muted/10 px-2 py-1.5 text-left font-medium">
                          {column.label}
                        </th>
                        <td className="whitespace-nowrap border-r px-2 py-1.5 text-right text-muted-foreground">
                          {formatBookingValue(before, column)}
                        </td>
                        <td className="whitespace-nowrap border-r px-2 py-1.5 text-right font-semibold">
                          {formatBookingValue(current, column)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-right">
                          {formatBookingDiff(before, current, column)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </DataTableViewport>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {data.source === "snapshot" ? "比較日は、その日に保存した予約明細です。" : data.source === "sample" ? "デモの予約明細サンプルです。" : "取り込み済み予約明細から再集計しています。"}
              比較日までの予約を含み、比較日までの取消を除外します。月をまたぐ宿泊は対象月の泊数で按分します。
              予約の変更前の金額・泊数は、変更履歴がない場合は再現できません。未取込の予約は含まれません。
            </p>
          </>
        ) : ready ? (
          <p className="text-sm text-muted-foreground">
            対象月の予約履歴がありません。予約日・取消日を含む予約明細を取り込むと比較できます。
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}
