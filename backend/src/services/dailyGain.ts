import type { DesiredAlert } from './alertRulesService.js'
import { simulateOccupancy } from './forecast/daySimulation.js'

// PRM-33. No default for other properties.
export function gainThreshold(tenant: string, hotel: string) {
  return tenant === 'prod-haimurubushi' && hotel === 'prod-haimurubushi-v68075' ? 60_000 : null
}

interface Day {
  date: string
  recommendationHold: string | null
  currentScStale: boolean
  currentScRankCode: string | null
  currentScCapturedAt: unknown
  recommendedRank: number | null
  predictedAdr: number | null
  predictedOccupancy: number | null
  /** 客室数（予測稼働率の分母） */
  totalRooms: number
  availableRooms: number
  onHandRooms: number | null
  hasActual: boolean
}

export function gainAlert(tenant: string, hotel: string, day: Day,
  ranks: { label: string; rank: number; price1P: number }[], elasticity: number): DesiredAlert | null {
  const threshold = gainThreshold(tenant, hotel)
  const { totalRooms, availableRooms: rooms, onHandRooms: booked, predictedAdr: adr, predictedOccupancy: occ } = day
  if (!threshold || day.hasActual || day.recommendationHold || day.currentScStale || !day.currentScCapturedAt ||
      !day.currentScRankCode || booked == null || booked < 0 || booked >= rooms ||
      adr == null || adr <= 0 || occ == null || occ <= 0 || occ > 1 || elasticity < 0) return null
  const current = ranks.filter(r => r.label === day.currentScRankCode)
  const next = ranks.find(r => r.rank === day.recommendedRank)
  if (!next || current.length !== 1 || current[0].price1P <= 0 || next.price1P <= 0) return null
  // Match the daily simulator's ADR ratio. Existing bookings do not change price.
  const oldAdr = Math.round(adr * current[0].price1P / next.price1P)
  if (oldAdr <= 0) return null
  const oldOcc = simulateOccupancy({ baseOccupancy: occ, basePrice: adr, price: oldAdr,
    elasticity, totalRooms, otbRooms: booked })
  // 予測稼働率は客室数に対する割合。室数に直してから、販売可能室数（故障・休館を除く）で頭打ちにする
  const pickup = (rate: number) => Math.max(0, Math.min(rooms, Math.round(rate * totalRooms)) - booked)
  const gain = Math.round(pickup(occ) * adr - pickup(oldOcc) * oldAdr)
  if (!Number.isSafeInteger(gain) || gain < threshold) return null
  return {
    ruleKey: 'DAILY_GAIN:' + day.date, level: 5, severity: 'RED', linkTab: 'pricing',
    title: '料金変更による増収見込み +' + gain.toLocaleString('ja-JP') + '円',
    message: '現行 ' + current[0].label + ' → 推奨 ' + next.label + '。予約済みの客室を除いた試算です。料金設定でご確認ください。',
    targetDate: new Date(day.date + 'T00:00:00Z'),
  }
}
