import type { NextRequest } from 'next/server'
import { handle, ok, readJson, TRIAL_COOKIE, clientIp } from '@/lib/demo-trials/server/http'
import { DemoTrialError } from '@/lib/demo-trials/core'
import { rankPeriodSchema, rankApprovalSchema, demoRankApprovals, demoApproveRanks } from '@/lib/demo-trials/server/rank-approvals'
export const dynamic='force-dynamic'
export const runtime='nodejs'
export async function GET(request: NextRequest) {
  return handle(request,{},async kv=>{
    const parsed=rankPeriodSchema.safeParse({hotelId:request.nextUrl.searchParams.get('hotelId'),year:request.nextUrl.searchParams.get('year'),month:request.nextUrl.searchParams.get('month')})
    if(!parsed.success)throw new DemoTrialError(400,'対象のホテル・年月が正しくありません')
    return ok(await demoRankApprovals(kv,request.cookies.get(TRIAL_COOKIE)?.value,parsed.data))
  })
}
export async function POST(request: NextRequest) {
  return handle(request,{},async kv=>{
    const parsed=rankApprovalSchema.safeParse(await readJson(request))
    if(!parsed.success)throw new DemoTrialError(400,'入力内容を確認してください')
    return ok(await demoApproveRanks(kv,request.cookies.get(TRIAL_COOKIE)?.value,parsed.data,clientIp(request)))
  })
}
