import { prisma } from '../lib/prisma.js'
import { todayJst } from '../lib/date.js'
import { getPricingCalendarService } from './pricingService.js'
import { loadSiteControllerDays } from './siteControllerCaptureService.js'
import { resolveChatFocus } from './aiComments/chatFacts.js'

const localTime = (d: Date) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ')

// Two explicitly named dates. Read both days together so the two answers share one DB snapshot.
async function twoTlRanks(hotelId: string, q: string, today: Date) {
  const pair = q.match(/^(?:TL(?:リンカーン)?の?)?((?:\d{4}年)?\d{1,2}月)(\d{1,2})日(?:と|・|、)(\d{1,2})日の(?:TL(?:リンカーン)?の?)?(?:現在の?)?(?:料金|販売)?ランク(?:は|を教えて)?[?。]?$/i)
  if (!pair) return null
  const dates = [pair[2], pair[3]].map(day => resolveChatFocus(pair[1] + day + '日', undefined, today))
  if (dates.some(item => item.to.getTime() - item.from.getTime() !== 6 * 86400000)) return null
  const [first, second] = dates.map(item => new Date(item.from.getTime() + 3 * 86400000))
  if (first < today || second <= first) return null
  const observed = await loadSiteControllerDays(hotelId, first, second)
  return [first, second].map(date => {
    const key = date.toISOString().slice(0, 10)
    const row = observed.get(key)
    if (!row) return key + '　TL現在ランク 未取得'
    return key + '　TL現在ランク ' + (row.rankCode ?? '未設定') + '（' + row.rateGroupCode + '、' +
      localTime(new Date(row.capturedAt)) + ' 日本時間取得）' + (row.stale ? '（取得が古い）' : '')
  }).join('\n')
}

/** Explicit, single-day lookups only. Never synthesize a recommendation while the import is pending. */
export async function dailyChat(hotelId: string, question: string, today = todayJst()) {
  const q = question.normalize('NFKC').trim()
  const pair = await twoTlRanks(hotelId, q.replace(/\s+/g, ''), today)
  if (pair) return pair
  if (/(?:月|日)\s*(?:と|・|、|から|〜|~)\s*\d{1,2}日/.test(q)) return null
  const dates = q.match(/(?:\d{4}[年/])?\d{1,2}(?:月\d{1,2}日|\/\d{1,2})|明後日|今日|明日/g)
  if (dates?.length !== 1 || !/予約|残室|売上|ランク|稼働率|推奨|人数/.test(q) ||
      /変更して|送信して|比較|から.*まで|理由|なぜ|何故|前年|先週|キャンセル|取消|団体|部屋タイプ|[〜~]/.test(q)) return null
  const focus = resolveChatFocus(dates[0], undefined, today)
  const date = dates[0] === '今日' ? today : focus.from.getTime() === focus.to.getTime() ? focus.from :
    focus.to.getTime() - focus.from.getTime() === 6 * 86400000 ? new Date(focus.from.getTime() + 3 * 86400000) : null
  if (!date || date < today) return null
  const iso = date.toISOString().slice(0, 10)
  const hotel = await prisma.hotel.findFirstOrThrow({ where: { id: hotelId, isActive: true }, select: { tenantId: true } })
  const scope = { hotelId, tenantId: hotel.tenantId }
  const latest = () => prisma.reservationCapture.findFirst({
    where: { ...scope, status: 'APPLIED', stayFrom: { lte: date }, stayTo: { gte: date } },
    orderBy: { capturedAt: 'desc' }, select: { id: true, capturedAt: true, recomputeStatus: true },
  })
  const capture = await latest()
  const calendar = await getPricingCalendarService(hotelId, date.getUTCFullYear(), date.getUTCMonth() + 1)
  const day = calendar.calendar.find(d => d.date === iso)
  if (!day) return null
  const rank = await prisma.aiPriceRecommendation.findFirst({ where: { ...scope, date, roomTypeId: null }, select: { computedAt: true, recommendedRank: true } })
  const check = await latest()
  if (capture?.id !== check?.id || capture?.recomputeStatus !== check?.recomputeStatus) return 'データの更新中です。少し待ってからもう一度確認してください。'
  const value = (n: number | null, unit: string) => n == null ? '未取得' : n.toLocaleString('ja-JP') + unit
  const remaining = day.onHandRooms == null ? null : Math.max(0, day.availableRooms - day.onHandRooms)
  const proposal = day.recommendationHold ? '保留（' + day.recommendationHold + '）' :
    rank && rank.recommendedRank != null && rank.recommendedRank === day.recommendedRank ?
      (day.rankLabel ?? String(rank.recommendedRank)) + '（' + value(day.recommendedPrice, '円') + '、' + localTime(rank.computedAt) + ' 計算）' : '未計算'
  return [
    iso + '（データベース照会・日本時間）',
    '・予約 ' + value(day.onHandRooms, '室') + '、残室 ' + value(remaining, '室') + '、人数 ' + value(day.onHandGuests, '人'),
    '・予約売上 ' + value(day.currentRevenue, '円') + '、稼働率 ' + (day.currentOccupancy == null ? '未取得' : (day.currentOccupancy * 100).toFixed(1) + '%'),
    '・TL現在ランク ' + (day.currentScCapturedAt ? (day.currentScRankCode ?? '未設定') + '（' + day.currentScRateGroupCode + '、' + localTime(new Date(day.currentScCapturedAt)) + ' 取得）' + (day.currentScStale ? '（取得が古い）' : '') : '未取得'),
    '・推奨ランク ' + proposal,
    capture ? '予約取得 ' + localTime(capture.capturedAt) : '予約取得日時は未確認です。',
  ].join('\n')
}
