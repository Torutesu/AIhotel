import { z } from 'zod'

const legacy = /^[A-Za-z0-9_-]{1,64}$/
const tap = /^[A-Za-z0-9]{3}(?:\/[A-Za-z0-9]{2,3}){0,2}$/

export const channelCodeSchema = z.string().refine(code => legacy.test(code) || tap.test(code))

// A channel is identified by its entire path, including leading zeroes.
export function validChannelMaster(plan: {
  routeMap?: {path:string[], channelCode:string, segmentKey:string}[]
  nightlyRoutes?: Record<string,string>
  channelMode?: 'TAP_V14'
  reservationFormat?: string
  channelCodes?: string[]
  channelUsage?: Record<string, string>
  channelSegments?: Record<string, string>
}) {
  const codes = plan.channelCodes ?? []
  if (plan.reservationFormat === 'DGAP_V20') {
    if (!plan.channelMode || !plan.routeMap?.length || !plan.channelSegments) return false
    const seen = new Set<string>()
    for (const entry of plan.routeMap) {
      const path = JSON.stringify(entry.path)
      if (seen.has(path) || !codes.includes(entry.channelCode) ||
          !Object.hasOwn(plan.nightlyRoutes ?? {},entry.segmentKey) ||
          plan.nightlyRoutes?.[entry.segmentKey] !== plan.channelSegments[entry.channelCode.split('/')[0]]) return false
      seen.add(path)
    }
  } else if (plan.routeMap) return false
  if (!plan.channelMode) return !plan.channelUsage && !plan.channelSegments && codes.every(code => legacy.test(code))
  const paths = new Set(codes)
  if (plan.channelUsage && Object.keys(plan.channelUsage).some(code => code.includes('/') || !paths.has(code))) return false
  if (plan.channelSegments) {
    const roots = codes.filter(code => !code.includes('/'))
    if (roots.length !== Object.keys(plan.channelSegments).length ||
        roots.some(code => !Object.hasOwn(plan.channelSegments!, code))) return false
  }
  return (plan.reservationFormat === 'DGAP_V12' || plan.reservationFormat === 'DGAP_V20') && paths.size > 0 && paths.size === codes.length &&
    codes.every(code => tap.test(code) && (!code.includes('/') || paths.has(code.slice(0, code.lastIndexOf('/')))))
}
