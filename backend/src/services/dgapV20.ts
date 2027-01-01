import { createHash } from 'node:crypto'
import { dgapNight, type DgapV20 } from '../lib/validators.js'
import { ApiError, ConflictError } from '../middlewares/errorHandler.js'
import { dgapPlan } from './dgapPolicy.js'

// Freeze the interpretation across all chunks, including empty ones.
export function mappingVersion(tenantId: string, hotelId: string) {
  const plan = dgapPlan(tenantId, hotelId)
  return createHash('sha256').update(JSON.stringify([plan?.routeMap, plan?.nightlyRoutes,
    plan?.channelUsage, plan?.channelSegments, plan?.channelCodes])).digest('hex')
}

export function normalizeV20(tenantId: string, hotelId: string, rows: DgapV20[]) {
  const plan = dgapPlan(tenantId,hotelId)
  if (plan?.reservationFormat !== 'DGAP_V20' || !plan.routeMap?.length) {
    throw new ConflictError('施設のDGAP v2.0経路対応表が未確定です')
  }
  const routes = new Map(plan.routeMap.map(r => [JSON.stringify(r.path),r]))
  if (routes.size !== plan.routeMap.length) throw new ConflictError('経路対応表が重複しています')
  return rows.map(({charges, reservationRoute, checkInDate, stayNightNo, ...night}) => {
    const path = reservationRoute.split('-').map(part => part.trim())
    const route = routes.get(JSON.stringify(path))
    if (!route || path.length > 3 || path.some(p=>!p)) throw new ApiError(400,'未登録の予約経路です。施設の対応表を確認してください')
    const sign = night.operation === 'CANCEL' ? -1 : 1
    const parsed = dgapNight.safeParse({
      ...night, reservationRoute:route.segmentKey, channelCode:route.channelCode,
      rooms: sign * night.rooms,
      guests: sign * charges.reduce((sum,c)=>sum+(c.unitPrice >= 1 ? c.guests : 0),0) || 0,
      roomRevenueNet: sign * charges.reduce((sum,c)=>sum+c.roomGross-c.roomTax,0) || 0,
      mealRevenueNet: sign * charges.reduce((sum,c)=>sum+c.mealGross-c.mealTax,0) || 0,
    })
    if (!parsed.success || Date.parse(night.stayDate) !== Date.parse(checkInDate)+(stayNightNo-1)*86400000) {
      throw new ApiError(400,'宿泊日別の明細合計または予約日が不正です')
    }
    return parsed.data
  })
}
