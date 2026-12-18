import { readFile } from 'node:fs/promises'
import { todayJst } from '../../lib/date.js'

type Rate = { date: Date; observedAt?: Date | null; updatedAt?: Date; reliability?: string | null; soldOut?: boolean }
export function rateStatus(p: Rate, now = new Date()) {
  if (p.reliability === 'low') return 'unverified'
  const when = p.observedAt ?? p.updatedAt
  if (when) {
    const age = now.getTime() - when.getTime()
    if (!Number.isFinite(age) || age < 0 || (p.date >= todayJst(now) && age > 48*3600000)) return 'stale'
  }
  return p.soldOut ? 'soldOut' : 'ok'
}

type Own = Record<string,{price: number | null; observedAt: string}>
export function parseOwnRates(text: string, hotelId: string, tenantId: string): Own {
  const s = JSON.parse(text)
  if (s.hotelId !== hotelId || s.tenantId !== tenantId || s.source !== 'jtb' || !/^\d{7}$/.test(s.code)) return {}
  const out: Own = {}
  for (const [day, r] of Object.entries(s.rates as Own)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(r.observedAt)) &&
        (r.price === null || (Number.isSafeInteger(r.price) && r.price > 0))) out[day] = r
  }
  return out
}
export async function readOwnRates(hotelId: string, tenantId: string): Promise<Own | null> {
  if (!/^[a-z0-9_-]+$/i.test(hotelId)) return null
  try {
    return parseOwnRates(await readFile('/var/lib/revest-public/'+hotelId+'.json','utf8'),hotelId,tenantId)
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : {}
  }
}
