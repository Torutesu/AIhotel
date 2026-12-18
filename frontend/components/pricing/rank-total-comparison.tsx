"use client"

import { useState } from 'react'
import type { PricingCalendarDay, PricingCalendar } from '@/lib/api'
import type { PriceRank, RankApprovalState } from '@shared/types'
import { rankCellKey } from '@shared/pricing'
import { formatPercent, formatYen } from '@/lib/format'
import { changedMetric, dayMetric, totalMetrics, type ComparisonMetric } from './rank-comparison'

type Props = {
  days: PricingCalendarDay[]; totalRooms: number; today: string; filter: string
  calendars: (PricingCalendar & { roomTypeId: string })[]
  ranks: PriceRank[]; approvals: RankApprovalState
  drafts: Record<string, { date: string; roomTypeId: string; rank: number }>
  elasticity: number
}

export function RankTotalComparison({ days, totalRooms, today, filter, calendars, ranks, approvals, drafts, elasticity }: Props) {
  const [selected, setSelected] = useState('month')
  const scope = selected === 'month' || !days.some(d => d.date === selected) ? 'month' : selected
  const dates = days.filter(d => scope === 'month' || d.date === scope)
  const type = calendars.find(c => c.roomTypeId === filter)
  const baseline = filter === 'all' ? dates : (type?.calendar ?? []).filter(d => scope === 'month' || d.date === scope)
  const capacity = filter === 'all' ? totalRooms : type?.totalRooms ?? 0
  // 現在値は販売可能室数で出す。タイプ別カレンダーのAI予測はAPIでは販売可能室数ベースで返るので、
  // 室数へ戻すときだけ販売可能室数を使い、表示する予測稼働率は客室数ベースのままにする
  const capacitiesFor = (d: PricingCalendarDay, base: number, mode: 'budget' | 'current' | 'recommended', typeSpecific = filter !== 'all') => {
    const capacity = mode === 'current' ? (d.availableRooms ?? base) : base
    return { capacity, predictionCapacity: mode === 'recommended' && typeSpecific ? (d.availableRooms ?? base) : capacity }
  }
  const metrics = (mode: 'budget' | 'current' | 'recommended') => baseline.map(d => {
    const effectiveMode = mode === 'recommended' && d.date < today ? 'current' : mode
    const metricCapacities = capacitiesFor(d, capacity, effectiveMode)
    return dayMetric(d, metricCapacities.capacity, effectiveMode, metricCapacities.predictionCapacity)
  })
  const revised: ComparisonMetric[] = []
  for (const day of baseline) {
    const relevant = calendars.filter(c => filter === 'all' || c.roomTypeId === filter)
    const edits = relevant.map(c => ({ calendar: c, rank: drafts[rankCellKey({date:day.date,roomTypeId:c.roomTypeId})]?.rank ?? approvals.entries.find(a => a.date === day.date && a.roomTypeId === c.roomTypeId)?.rank }))
    if (day.date < today || !edits.some(e => e.rank != null)) {
      const mode = day.date < today ? 'current' : 'recommended'
      const metricCapacities = capacitiesFor(day, capacity, mode)
      revised.push(dayMetric(day, metricCapacities.capacity, mode, metricCapacities.predictionCapacity))
    } else if (filter === "all" && relevant.reduce((n,c) => n + (c.totalRooms ?? 0),0) !== totalRooms) {
      // 未登録・休止タイプを落とした部分合計をホテル全体の見込みにしない。
      revised.push({capacity,rooms:null,revenue:null})
    } else {
      for (const {calendar,rank} of edits) {
        const d = calendar.calendar.find(d => d.date === day.date)
        const count = calendar.totalRooms ?? 0
        if (!d) revised.push({capacity:count,rooms:null,revenue:null})
        else {
          const metricCapacities = capacitiesFor(d, count, 'recommended', true)
          if (rank == null || rank === d.recommendedRank) revised.push(dayMetric(d, metricCapacities.capacity, 'recommended', metricCapacities.predictionCapacity))
          else revised.push(changedMetric(d, metricCapacities.capacity, ranks.find(r => r.rank === rank)?.price1P ?? null, elasticity, metricCapacities.predictionCapacity))
        }
      }
    }
  }
  const rows = [
    {label:'予算', values:totalMetrics(metrics('budget'))},
    {label:'現在（実績・予約）', values:totalMetrics(metrics('current'))},
    {label:'推奨時の見込み', values:totalMetrics(metrics('recommended'))},
    {label:'変更後の見込み', values:totalMetrics(revised)},
  ]
  const value = (n:number|null, percent=false) => n == null ? '未取得' : percent ? formatPercent(n) : formatYen(n)
  return <section aria-label="TOTAL比較" className="rounded-lg border bg-muted/20">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
      <h3 className="text-sm font-semibold">TOTAL比較 <span className="font-normal text-muted-foreground">／ {filter === 'all' ? '全タイプ' : type?.roomType?.name ?? '選択タイプ'}</span></h3>
      <label className="flex items-center gap-2 text-xs">対象
        <select aria-label="TOTAL比較の対象" className="h-10 rounded-md border bg-background px-2 text-sm" value={scope} onChange={e => setSelected(e.target.value)}>
          <option value="month">月合計</option>{days.map(d => <option key={d.date} value={d.date}>{d.date}</option>)}
        </select>
      </label>
    </div>
    <div className="overflow-x-auto" role="region" aria-label="TOTAL比較の数値" tabIndex={0}>
      <table className="w-full min-w-[420px] text-sm tabular-nums">
        <thead><tr className="text-xs text-muted-foreground"><th className="px-4 py-2 text-left">区分</th><th className="px-3 py-2 text-right">ADR</th><th className="px-3 py-2 text-right">稼働率</th><th className="px-4 py-2 text-right">室料売上</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.label} className="border-t"><th scope="row" className="px-4 py-3 text-left font-medium">{r.label}</th><td className="px-3 text-right">{value(r.values.adr)}</td><td className="px-3 text-right">{value(r.values.occupancy,true)}</td><td className="px-4 text-right">{value(r.values.revenue)}</td></tr>)}</tbody>
      </table>
    </div>
    <p className="border-t px-4 py-3 text-xs leading-relaxed text-muted-foreground">見込みには過去日の実績を含みます。変更後は承認済みランクと未承認案を使った試算です。タイプ別予算・予約単価・予約室数が未連携の場合は「未取得」と表示します。外部の販売料金は変更しません。</p>
  </section>
}
