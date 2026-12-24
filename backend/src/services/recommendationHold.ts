import { watchFormat } from './dgapPolicy.js'
import { config } from '../lib/config.js'
import { prisma } from '../lib/prisma.js'

type Capture = { tenantId: string; format: string; capturedAt: Date; committedAt: Date | null; recomputeStatus: string }

// Only the newest applied snapshot covering each stay date matters. Keep the
// lookup bounded even after years of daily snapshots, using (hotelId, capturedAt).
export async function loadRecommendationHold(hotelId: string, from: Date, to: Date, today: Date) {
  const plan = config.DGAP_SETTINGS.find(s => s.hotelId === hotelId && s.reservationWatchFrom)
  const watchFrom = plan?.reservationWatchFrom ? Date.parse(plan.reservationWatchFrom) : null
  const first = from < today ? today : from
  // timestamp without time zone には UTC の壁時計を入れる約束。JS の Date を raw SQL の date に直接 cast すると、
  // DB のタイムゾーンが UTC 以外のとき前の日にずれるため、日付だけの文字列にしてから比較する
  const firstDate = first.toISOString().slice(0, 10)
  const toDate = to.toISOString().slice(0, 10)
  const rows = first > to ? [] : await prisma.$queryRaw<Array<Capture & { day: Date }>>`
    SELECT d.day::date AS day, latest.*
    FROM generate_series(${firstDate}::date::timestamp, ${toDate}::date::timestamp, interval '1 day') AS d(day)
    CROSS JOIN LATERAL (
      SELECT c."tenantId", c.format, c."capturedAt", c."committedAt", c."recomputeStatus"
      FROM "ReservationCapture" c JOIN "Hotel" h ON h.id = c."hotelId" AND h."tenantId" = c."tenantId"
      WHERE c."hotelId" = ${hotelId} AND c.status = 'APPLIED'
        AND d.day::date BETWEEN c."stayFrom" AND c."stayTo"
      ORDER BY c."capturedAt" DESC LIMIT 1
    ) latest`
  const captures = new Map(rows.map(row => [row.day.getTime(), row]))
  const now = Date.now()
  return (day: Date, computedAt?: Date) => {
    const capture = captures.get(day.getTime())
    if (day >= today && watchFrom !== null && now >= watchFrom &&
        (!capture || capture.tenantId !== plan?.tenantId || capture.format !== watchFormat(capture.tenantId, hotelId) || +capture.capturedAt < watchFrom)) {
      return '対象日のDGAP予約未着'
    }
    if (!capture) return null
    if (now - capture.capturedAt.getTime() > 30 * 3600000) return '予約取得から30時間超'
    if (capture.recomputeStatus === 'FAILED') return '再計算の再試行待ち'
    if (capture.recomputeStatus !== 'SUCCEEDED') return '再計算中'
    if (!capture.committedAt || (computedAt && computedAt < capture.committedAt)) return '最新予約が未反映'
    return null
  }
}
