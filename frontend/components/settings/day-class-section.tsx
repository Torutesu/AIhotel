"use client"

// 休前日・休日の指定（GET・PUT /settings/day-classes）。
// 日の区分は、ふだんは曜日（ホテル情報の「週末」）と祝日・特日（祝前日・お盆・年末年始・GW）から自動で決める。
// 地域の行事・飛び石連休の谷・学校の休みなど、自動では分からない日だけ、ここで日付ごとに 休前日・休日・平日 を指定する。
// 指定は日のタイプの区分・連休の並び・予測の週末補正・料金カレンダーの曜日欄に効く（予測は次の日次バッチから）。
// 閲覧は全ロール、指定は MANAGER 以上。

import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { useWeekend } from "@/hooks/use-weekend"
import { api, ApiClientError, type DayClassOverride, type DayClassValue } from "@/lib/api"
import { DAY_NAMES, daysInMonth, monthLabel, monthRange, parseDateStr, toDateStr, todayJstStr } from "@/lib/date"
import { DAY_CLASS_LABELS, holidayNameOf, specialDayNameOf } from "@/components/pricing/pricing-constants"
import { ROLE_LABELS, canManage } from "@shared/types"

const SELECT_CLASS =
  "h-7 w-full rounded border border-input bg-background px-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"

const pad2 = (n: number) => String(n).padStart(2, "0")

/**
 * 指定が無いときの自動の区分（画面の表示用。backend の services/forecast/specialDays.ts と同じ判定）。
 * tone は色分け: holiday = 祝日、special = 祝前日・お盆など、weekend = 週末の曜日、weekday = 平日
 */
export function autoDayClassOf(
  date: Date,
  isWeekendDow: (dow: number) => boolean,
  /** 翌日の指定。翌日を休日にすると祝前日になり、祝日を平日にすると前の日は祝前日でなくなる */
  nextDayClass: DayClassValue | null = null,
): { label: string; tone: "holiday" | "special" | "weekend" | "weekday" } {
  const holiday = holidayNameOf(date)
  if (holiday) return { label: holiday, tone: "holiday" }
  let special = specialDayNameOf(date)
  if (special === "祝前日" && nextDayClass === "WEEKDAY") special = null
  if (!special && nextDayClass === "HOLIDAY") special = "祝前日"
  if (special) return { label: special, tone: "special" }
  if (isWeekendDow(date.getDay())) return { label: "週末", tone: "weekend" }
  return { label: "平日", tone: "weekday" }
}

const TONE_CLASS: Record<"holiday" | "special" | "weekend" | "weekday", string> = {
  holiday: "text-negative",
  special: "text-warning",
  weekend: "text-primary",
  weekday: "text-muted-foreground",
}

export function DayClassSection() {
  const { hotelId, user } = useAuth()
  const editable = canManage(user?.role)
  const { isWeekendDow } = useWeekend()
  const today = todayJstStr()
  const [cursor, setCursor] = useState(() => ({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) }))
  const [note, setNote] = useState("")
  const [savingDate, setSavingDate] = useState<string | null>(null)

  const { startDate, endDate } = monthRange(cursor.year, cursor.month)
  // 月末の自動の判定（祝前日）に翌月1日の指定が要るので、1日先まで読む
  const nextMonthFirst = toDateStr(new Date(cursor.year, cursor.month, 1))
  const { data, loading, error, reload, setData } = useApiQuery<DayClassOverride[]>(
    hotelId ? () => api.dayClasses(hotelId, startDate, nextMonthFirst) : null,
    [hotelId, startDate, nextMonthFirst],
    "休前日・休日の指定の取得に失敗しました",
  )
  const byDate = useMemo(() => new Map((data ?? []).map((o) => [o.date, o])), [data])
  // 保存の完了時に、そのときに表示している範囲を見るための参照
  const startDateRef = useRef(startDate)
  const nextMonthFirstRef = useRef(nextMonthFirst)
  useEffect(() => {
    startDateRef.current = startDate
    nextMonthFirstRef.current = nextMonthFirst
  }, [startDate, nextMonthFirst])
  // 一覧に出すのはこの月の分だけ
  const monthOverrides = useMemo(() => (data ?? []).filter((o) => o.date >= startDate && o.date <= endDate), [data, startDate, endDate])

  const days = daysInMonth(cursor.year, cursor.month)
  const firstDow = parseDateStr(startDate).getDay()

  const move = (delta: number) =>
    setCursor(({ year, month }) => {
      const m = month - 1 + delta
      return { year: year + Math.floor(m / 12), month: ((m % 12) + 12) % 12 + 1 }
    })

  async function change(date: string, value: string) {
    if (!hotelId) return
    const dayClass = value === "" ? null : (value as DayClassValue)
    setSavingDate(date)
    try {
      const saved = await api.setDayClass(hotelId, date, dayClass, dayClass ? note.trim() || null : null)
      // 保存中に月を切り替えていたら、表示中の範囲（この月と翌月1日）の外なので足さない
      setData((prev) => {
        if (date < startDateRef.current || date > nextMonthFirstRef.current) return prev
        const rest = (prev ?? []).filter((o) => o.date !== date)
        return "id" in saved ? [...rest, saved].sort((a, b) => a.date.localeCompare(b.date)) : rest
      })
      toast.success(dayClass ? `${date} を${DAY_CLASS_LABELS[dayClass]}に指定しました` : `${date} を自動の判定に戻しました`)
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "日の区分の保存に失敗しました")
    } finally {
      setSavingDate(null)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">休前日・休日の指定</CardTitle>
        <CardDescription>
          日の区分は、曜日（ホテル情報の週末）と祝日・祝前日・お盆・年末年始・GW から自動で決めます。地域の行事・飛び石連休・学校の休みなど、
          自動では分からない日だけ「休前日」「休日」「平日」を指定してください。指定は日のタイプ・連休の並び・予測の週末補正・料金カレンダーに反映され、
          予測は次の日次バッチ（または予測の再計算）から変わります。
          {!editable && user && ` 指定は${ROLE_LABELS.MANAGER}以上が行えます。`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" className="h-8 w-8" aria-label="前の月" onClick={() => move(-1)}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="min-w-28 text-center text-sm font-medium" aria-live="polite">
              {monthLabel(cursor.year, cursor.month)}
            </span>
            <Button variant="outline" size="icon" className="h-8 w-8" aria-label="次の月" onClick={() => move(1)}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          {editable && (
            <div className="w-full max-w-xs space-y-1">
              <Label htmlFor="day-class-note" className="text-xs">理由（任意。次に指定する日に付きます）</Label>
              <Input id="day-class-note" value={note} maxLength={100} placeholder="例: 地元の祭り" onChange={(e) => setNote(e.target.value)} />
            </div>
          )}
        </div>

        {error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : loading && !data ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <div className="grid grid-cols-7 gap-1" role="grid" aria-label={`${monthLabel(cursor.year, cursor.month)}の日の区分`}>
            {DAY_NAMES.map((name, dow) => (
              <div key={name} role="columnheader" className={`py-1 text-center text-xs font-medium ${isWeekendDow(dow) ? "text-primary" : "text-muted-foreground"}`}>
                {name}
              </div>
            ))}
            {Array.from({ length: firstDow }, (_, i) => (
              <div key={`blank-${i}`} aria-hidden />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const date = `${cursor.year}-${pad2(cursor.month)}-${pad2(i + 1)}`
              const nextDate = i + 1 < days ? `${cursor.year}-${pad2(cursor.month)}-${pad2(i + 2)}` : nextMonthFirst
              const auto = autoDayClassOf(parseDateStr(date), isWeekendDow, byDate.get(nextDate)?.dayClass ?? null)
              const override = byDate.get(date)
              return (
                <div
                  key={date}
                  role="gridcell"
                  className={`space-y-1 rounded border p-1 ${override ? "border-primary bg-primary/5" : ""} ${date === today ? "ring-1 ring-primary/40" : ""}`}
                  title={override?.note ?? undefined}
                >
                  <div className="flex items-baseline justify-between gap-1 text-xs">
                    <span className="font-medium">{i + 1}</span>
                    <span className={`truncate text-[10px] ${TONE_CLASS[auto.tone]}`}>{auto.label}</span>
                  </div>
                  {editable ? (
                    <select
                      aria-label={`${cursor.month}月${i + 1}日の区分`}
                      className={SELECT_CLASS}
                      value={override?.dayClass ?? ""}
                      disabled={savingDate === date}
                      onChange={(e) => void change(date, e.target.value)}
                    >
                      <option value="">自動</option>
                      <option value="HOLIDAY_EVE">休前日</option>
                      <option value="HOLIDAY">休日</option>
                      <option value="WEEKDAY">平日</option>
                    </select>
                  ) : (
                    <p className="text-[10px]">{override ? `${DAY_CLASS_LABELS[override.dayClass]}（指定）` : "自動"}</p>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {monthOverrides.length > 0 && (
          <ul className="space-y-0.5 text-xs text-muted-foreground" aria-label="この月の指定">
            {monthOverrides.map((o) => (
              <li key={o.id}>
                {Number(o.date.slice(5, 7))}/{Number(o.date.slice(8, 10))}: {DAY_CLASS_LABELS[o.dayClass]}
                {o.note ? `（${o.note}）` : ""}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
