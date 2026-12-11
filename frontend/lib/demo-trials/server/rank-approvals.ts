import { z } from 'zod'
import { MAX_PRICE_RANKS } from '@shared/validation'
import type { RankApprovalState } from '@shared/types'
import { applyRankApproval, keepRankError, rankChangesError, withPreviousDayRanks } from '@shared/pricing'
import { MOCK_HOTEL_ID } from '@/lib/api/demo-identity'
import { mockRoomTypes, getMockPriceRanks } from '@/lib/api/demo-data'
import { DemoTrialError } from '../core'
import type { DemoKv } from './kv'
import { trialSession, verifyTrialApprovalPassword } from './service'
import { rankApprovalIndexKey, rankApprovalKey } from './rank-approval-keys'

export const rankPeriodSchema = z.object({ hotelId: z.literal(MOCK_HOTEL_ID), year: z.coerce.number().int().min(2020).max(2100), month: z.coerce.number().int().min(1).max(12) }).strict()
export const rankApprovalSchema = rankPeriodSchema.extend({ expectedVersion: z.number().int().min(0), password: z.string().min(1).max(256), changes: z.array(z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),roomTypeId:z.string().min(1).max(64),rank:z.number().int().min(1).max(MAX_PRICE_RANKS),keep:z.boolean().optional()}).strict()).min(1).max(1000) }).strict()
type Stored = { state: RankApprovalState; history: Array<{ version: number; actor: string; at: string; changes: z.infer<typeof rankApprovalSchema>['changes']; before?: RankApprovalState; after?: RankApprovalState }> }
async function identity(kv: DemoKv, cookie: string | undefined) {
  const session = await trialSession(kv, cookie)
  if (!session.active || !cookie) throw new DemoTrialError(401,'トライアルとしてログインし直してください')
  return {id:cookie.split('.')[0], name:session.name}
}
export async function demoRankApprovals(kv: DemoKv, cookie: string | undefined, period: z.infer<typeof rankPeriodSchema>) {
  const actor = await identity(kv,cookie)
  const raw = await kv.get(rankApprovalKey(actor.id, period.year, period.month))
  return previousDay(raw ? JSON.parse(raw) as Stored : { state: {...period,version:0,entries:[]}, history:[] })
}
export async function demoApproveRanks(kv: DemoKv, cookie: string | undefined, input: z.infer<typeof rankApprovalSchema>, ip: string | null) {
  const actor = await verifyTrialApprovalPassword(kv,cookie,input.password,ip)
  const {hotelId,year,month,expectedVersion,changes} = input
  const types=mockRoomTypes(hotelId).filter(t=>t.isActive), ranks=getMockPriceRanks(hotelId).filter(r=>r.isActive)
  const today = new Date(Date.now()+9*60*60*1000).toISOString().slice(0,10)
  const invalid=rankChangesError(changes,year,month,today,types.map(t=>t.id),ranks.map(r=>r.rank))
  if(invalid)throw new DemoTrialError(400,invalid)
  const key=rankApprovalKey(actor.id,year,month)
  const raw=await kv.get(key)
  const stored:Stored=raw?JSON.parse(raw):{state:{hotelId,year,month,version:0,entries:[]},history:[]}
  if(stored.state.version!==expectedVersion)throw new DemoTrialError(409,'他の操作で承認内容が更新されました。最新の内容を確認してから承認してください')
  const at=new Date().toISOString()
  const keepError=keepRankError(stored.state,changes)
  if(keepError) throw new DemoTrialError(400,keepError)
  const state=applyRankApproval(stored.state,changes,Object.fromEntries(ranks.map(r=>[r.rank,r.label])),actor.name,at)
  const next=JSON.stringify({state,history:[...stored.history,{version:state.version,actor:actor.id,at,changes,before:stored.state,after:state}]})
  await kv.hset(rankApprovalIndexKey(actor.id),`${year}-${month}`,key)
  const saved=raw?await kv.compareAndSet(key,raw,next):await kv.setIfAbsent(key,next)
  if(!saved)throw new DemoTrialError(409,'他の操作で承認内容が更新されました。再確認してください')
  return previousDay(JSON.parse(next) as Stored)
}

function previousDay(stored: Stored): RankApprovalState {
  const labels = Object.fromEntries(getMockPriceRanks(stored.state.hotelId).map(r => [r.rank, r.label]))
  let previous: RankApprovalState | undefined = { ...stored.state, version: 0, entries: [] }
  const history: Array<{at:string; before?:RankApprovalState; after:RankApprovalState}> = []
  for (const h of [...stored.history].sort((a,b) => a.version - b.version)) {
    const before: RankApprovalState | undefined = h.before ?? (previous?.version === h.version - 1 ? previous : undefined)
    const after: RankApprovalState | undefined = h.after ?? (before ? applyRankApproval(before, h.changes,
      Object.fromEntries(h.changes.map(c => [c.rank, labels[c.rank] ?? `ランク ${c.rank}（名称履歴なし）`])), h.actor, h.at) : undefined)
    previous = after ? { ...after, version: h.version } : undefined
    if (previous) history.push({at:h.at,before,after:previous})
  }
  return withPreviousDayRanks(stored.state, history)
}
