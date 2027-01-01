import { config } from '../lib/config.js'
import { ApiError, ConflictError } from '../middlewares/errorHandler.js'
import type { DgapNight, ImportReservationsInput } from '../lib/validators.js'

export function dgapPlan(tenantId: string, hotelId: string) {
  return config.DGAP_SETTINGS.find(s => s.tenantId === tenantId && s.hotelId === hotelId)
}

// Keep the original watch format unless a facility explicitly opts into FULL.
export function watchFormat(tenantId: string, hotelId: string) {
  return dgapPlan(tenantId, hotelId)?.reservationFormat ?? 'DGAP_V12'
}

// Check before storing a chunk and again before committing an older staged payload.
export function checkCapturePolicy(tenantId: string, hotelId: string, format: string, rows: unknown[]) {
  const plan = dgapPlan(tenantId, hotelId)
  if (plan?.reservationFormat && plan.reservationFormat !== format) {
    throw new ConflictError('施設に設定された予約形式と一致しません')
  }
  if (format === 'FULL' && plan?.nightlyRoutes) throw new ConflictError('日別差分専用施設です')
  if (format === 'DGAP_V12' && !plan?.nightlyRoutes) throw new ConflictError('施設のDGAP日別連携が未設定です')
  // In explicit mode an empty master permits only an omitted channel.
  if (!plan?.channelCodes && !plan?.reservationFormat) {
    if (format === 'DGAP_V12' && rows.some(row => (row as DgapNight).channelCode?.includes('/'))) {
      throw new ApiError(400, '階層経路が未設定です')
    }
    return
  }
  const allowed = new Set(plan.channelCodes ?? [])
  for (const row of rows) {
    if (plan.reservationFormat === 'DGAP_V12' || plan.reservationFormat === 'DGAP_V20') {
      const route = (row as DgapNight).reservationRoute
      if (route && !Object.hasOwn(plan.nightlyRoutes ?? {}, route)) {
        throw new ApiError(400, '未登録の個人団体区分は空文字で送信してください')
      }
    }
    const code = format === 'FULL' ? (row as ImportReservationsInput['rows'][number]).channel : (row as DgapNight).channelCode
    if (plan.channelMode === 'TAP_V14' && !code) throw new ApiError(400, '経路コードが必要です')
    if (code != null && !allowed.has(code)) throw new ApiError(400, '施設に登録した経路コードのみ送信できます')
    if (code && plan.channelSegments) {
      const route = (row as DgapNight).reservationRoute
      if (route && plan.nightlyRoutes?.[route] !== plan.channelSegments[code.split('/')[0]]) {
        throw new ApiError(400, '経路と個人団体区分が一致しません')
      }
    }
  }
}
