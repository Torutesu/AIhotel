// 予約明細からブッキングカーブを作る（D-13 — 立ち上げで過去の予約の推移を入れる推奨の方法）。
// PMS・サイトコントローラーから「予約日・チェックイン日・泊数・室数・取消日」の明細を出してもらえれば、
// どの残日数の時点で何室入っていたか（OTB）を後から正確に作れる（その時点で予約済みで、まだ取り消されていない室数の合計）。
// 純関数にしてテストで固定する。

const DAY_MS = 86_400_000

/** 作る残日数（ピックアップ型のマイルストーンと典型カーブの残日数、リードタイムの区分の 240・360日前 — P1-7、A-07） */
export const RESERVATION_CURVE_LEADS = [0, 1, 3, 5, 7, 14, 21, 30, 45, 60, 90, 120, 150, 180, 240, 270, 330, 360] as const

/** 予約が宿泊日の範囲（stayFrom〜stayTo）のどれかの泊にかかるか */
export function overlapsStayRange(row: Pick<ReservationRow, 'checkInDate' | 'nights'>, stayFrom: string, stayTo: string): boolean {
  const checkIn = toTime(row.checkInDate)
  const lastNight = checkIn + (row.nights - 1) * DAY_MS
  return checkIn <= toTime(stayTo) && lastNight >= toTime(stayFrom)
}

export interface ReservationRow {
  bookedDate: string
  checkInDate: string
  nights: number
  rooms: number
  cancelledDate?: string | null
  usage?: 'SALE' | 'COMP' | 'HOUSE_USE'
}

/**
 * 予約の推移（販売室数）に数える明細か。ハウスユースは数えない。COMP はホテルの設定（compCountsAsSold — A-01）による
 */
export function countsAsSold(row: Pick<ReservationRow, 'usage'>, compCountsAsSold: boolean): boolean {
  if (row.usage === 'HOUSE_USE') return false
  if (row.usage === 'COMP') return compCountsAsSold
  return true
}

const toTime = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
const toIso = (t: number) => new Date(t).toISOString().slice(0, 10)

/**
 * 宿泊日（stayFrom〜stayTo）× 残日数ごとの予約室数。予約日がその時点より後の予約、その時点までに取り消された予約は数えない。
 * 残日数の時点が予約明細の一番古い予約日より前になる組は作らない（明細の範囲外で 0 と区別できないため）。
 * 時点が asOfLimit（取り込んだ日 = 今日）より後になる組も作らない。先の宿泊日の「0日前・1日前」などはまだ来ておらず、
 * 作ると今の予約数が最終結果として残り、日のタイプ・予測がそれを学習してしまう（はいむるぶし導入計画 P0-3）
 */
export function reservationsToCurve(
  rows: ReservationRow[],
  stayFrom: string,
  stayTo: string,
  asOfLimit: string,
  leads: readonly number[] = RESERVATION_CURVE_LEADS
): Array<{ stayDate: string; daysBefore: number; roomsBooked: number }> {
  const from = toTime(stayFrom)
  const to = toTime(stayTo)
  const limit = toTime(asOfLimit)
  // 明細が0件のときは「この範囲に予約が無い」ことを明示した完全な明細として扱い、
  // すべての時点を0室にする（有限な予約日が無いので、Infinity との比較で全点を捨てない）
  const earliestBooking = rows.length === 0 ? -Infinity : Math.min(...rows.map((r) => toTime(r.bookedDate)))
  // 宿泊日ごとに、その泊にかかる予約（予約日・取消日・室数）
  const byStay = new Map<number, Array<{ booked: number; cancelled: number | null; rooms: number }>>()
  for (const r of rows) {
    const checkIn = toTime(r.checkInDate)
    for (let n = 0; n < r.nights; n++) {
      const stay = checkIn + n * DAY_MS
      if (stay < from || stay > to) continue
      const list = byStay.get(stay) ?? []
      list.push({ booked: toTime(r.bookedDate), cancelled: r.cancelledDate ? toTime(r.cancelledDate) : null, rooms: r.rooms })
      byStay.set(stay, list)
    }
  }
  const points: Array<{ stayDate: string; daysBefore: number; roomsBooked: number }> = []
  for (let stay = from; stay <= to; stay += DAY_MS) {
    const list = byStay.get(stay) ?? []
    // 先の宿泊日は「取り込んだ日の時点」の点も作る。節目の残日数にしか点が無いと、残40日などで今の予約数が分からなくなる
    const todayLead = Math.round((stay - limit) / DAY_MS)
    const allLeads = todayLead >= 0 && !leads.includes(todayLead) ? [...leads, todayLead] : leads
    for (const lead of allLeads) {
      const asOf = stay - lead * DAY_MS
      if (asOf < earliestBooking || asOf > limit) continue
      // asOf の日の終わりの時点: その日までに予約され、その日までに取り消されていない
      const roomsBooked = list.reduce((sum, r) => sum + (r.booked <= asOf && (r.cancelled == null || r.cancelled > asOf) ? r.rooms : 0), 0)
      points.push({ stayDate: toIso(stay), daysBefore: lead, roomsBooked })
    }
  }
  return points
}
