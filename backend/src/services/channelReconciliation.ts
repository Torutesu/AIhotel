import { channelCodeSchema } from '../lib/dgapChannel.js'
import { z } from 'zod'
import { importOtaChannelDataSchema } from '../lib/validators.js'
import { todayJst } from '../lib/date.js'

// 過去の確定実績専用。明細・経路グループ・オンハンドを同じ入力に混ぜない。
const id = z.string().trim().min(1).max(100)
const day = z.iso.date()
const amount = z.int().nonnegative()
const scope = { tenantId: id, hotelId: id }
const totals = { date: day, roomsSold: amount, revenue: amount }
const input = z.object({
  master: z.object({ ...scope, codes: z.array(channelCodeSchema).min(1) }).strict(),
  mapping: z.object({ ...scope, version: id, rows: z.array(z.object({
    marks: id, pms: id, from: day, through: day, approved: z.boolean(),
  }).strict()).min(1) }).strict(),
  history: z.object({ ...scope, kind: z.literal('MARKS_CHANNEL_ACTUAL'),
    rows: z.array(z.object({ ...totals, marks: id }).strict()).min(1),
    dailyTotals: z.array(z.object(totals).strict()).min(1),
  }).strict(),
}).strict()

// 明示的に承認した対応だけを有効期間で照合。曖昧なときは一部の取込データも返さない。
export function reconcileChannels(tenantId: string, hotelId: string, source: unknown) {
  const { master, mapping, history } = input.parse(source)
  for (const file of [master, mapping, history]) {
    if (file.tenantId !== tenantId || file.hotelId !== hotelId) throw Error('対象施設が一致しません')
  }
  const codes = new Set(master.codes)
  if (new Set(master.codes.map(c => c.toUpperCase())).size !== master.codes.length) throw Error('PMSコード重複')
  const periods = new Map<string, typeof mapping.rows>()
  for (const [i, row] of mapping.rows.entries()) {
    if (!row.approved || !codes.has(row.pms) || row.from > row.through) throw Error('未承認・未登録・期間逆転の対応行 ' + (i + 1))
    const list = periods.get(row.marks) ?? []
    list.push(row)
    periods.set(row.marks, list)
  }
  for (const list of periods.values()) {
    list.sort((a, b) => a.from.localeCompare(b.from))
    if (list.some((r, i) => i > 0 && list[i - 1].through >= r.from)) throw Error('旧経路の適用期間が重複')
  }
  const through = todayJst().toISOString().slice(0, 10)
  const byDate = new Map<string, Map<string, { date: string; channel: string; roomsSold: number; revenue: number }>>()
  const seen = new Set<string>()
  const unmatched: number[] = []
  for (const [i, r] of history.rows.entries()) {
    if (r.date > through) throw Error('将来の実績は対象外')
    const key = r.date + ':' + r.marks
    if (seen.has(key)) throw Error('同日・同一旧経路の実績重複 ' + (i + 1))
    seen.add(key)
    const match = periods.get(r.marks)?.find(m => m.from <= r.date && r.date <= m.through)
    if (!match) {
      unmatched.push(i + 1)
      continue
    }
    const daily = byDate.get(r.date) ?? new Map<string, { date: string; channel: string; roomsSold: number; revenue: number }>()
    const dest = daily.get(match.pms) ?? { date: r.date, channel: match.pms, roomsSold: 0, revenue: 0 }
    dest.roomsSold += r.roomsSold
    dest.revenue += r.revenue
    daily.set(match.pms, dest)
    byDate.set(r.date, daily)
  }
  if (unmatched.length) throw Error('対応なしの実績行（1始まり） ' + unmatched.join(','))
  const checked = new Set<string>()
  for (const t of history.dailyTotals) {
    const daily = byDate.get(t.date)
    if (!daily || checked.has(t.date)) throw Error('日別合計の重複または明細なし ' + t.date)
    const rooms = [...daily.values()].reduce((v, r) => v + r.roomsSold, 0)
    const revenue = [...daily.values()].reduce((v, r) => v + r.revenue, 0)
    if (rooms !== t.roomsSold || revenue !== t.revenue) throw Error('日別合計が不一致 ' + t.date)
    checked.add(t.date)
  }
  if (checked.size !== byDate.size) throw Error('日別合計が不足')
  const rows = [...byDate.values()].flatMap(daily => [...daily.values()])
  const preview = importOtaChannelDataSchema.parse({ hotelId, dryRun: true, rows })
  return { tenantId, version: mapping.version, inputRows: history.rows.length, checkedDays: checked.size, preview }
}
