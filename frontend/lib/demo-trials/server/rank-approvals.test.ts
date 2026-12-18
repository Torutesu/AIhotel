import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { memoryKv } from './kv'
import { adminLogin, createTrial, deleteTrial, trialLogin, updateTrial } from './service'
import { demoApproveRanks, demoRankApprovals, rankApprovalSchema } from './rank-approvals'
const period={hotelId:'demo-hotel-001' as const,year:2030,month:2}
const changes=[{date:'2030-02-02',roomTypeId:'mock-room-type-1',rank:1},{date:'2030-02-02',roomTypeId:'mock-room-type-2',rank:2}]
beforeEach(()=>{vi.stubEnv('DEMO_TRIAL_CREDENTIALS_KEY','a'.repeat(64));vi.stubEnv('DEMO_PUBLIC_URL','https://public.example.test')})
afterEach(()=>vi.unstubAllEnvs())
async function setup(){const kv=memoryKv();await adminLogin(kv,'local-test-admin-pass',null);const a=await createTrial(kv,{name:'A',kind:'PROSPECT_HOTEL'}),b=await createTrial(kv,{name:'B',kind:'PROSPECT_HOTEL'});const login=async(t:typeof a)=>(await trialLogin(kv,t.trial.loginEmail!,t.password,null))!.cookie;return{kv,a,b,ca:await login(a),cb:await login(b)}}
describe('demo rank approval storage',()=>{
 it('persists per trial and room type, requires password, and isolates another trial',async()=>{
  const {kv,a,ca,cb}=await setup()
  await expect(demoRankApprovals(kv,undefined,period)).rejects.toMatchObject({status:401})
  await expect(demoApproveRanks(kv,ca,{...period,expectedVersion:0,password:'wrong',changes},null)).rejects.toMatchObject({status:400})
  const state=await demoApproveRanks(kv,ca,{...period,expectedVersion:0,password:a.password,changes},null)
  expect(state.version).toBe(1);expect((await demoRankApprovals(kv,ca,period)).entries).toHaveLength(2)
  expect((await demoRankApprovals(kv,cb,period)).entries).toHaveLength(0)
  const raw=await kv.get(`pricing:approved:${a.trial.id}:2030-2`)
  expect(raw).not.toContain(a.password);expect(JSON.parse(raw!).history).toHaveLength(1)
  await updateTrial(kv,a.trial.id,{isActive:false})
  await expect(demoRankApprovals(kv,ca,period)).rejects.toMatchObject({status:401})
  await deleteTrial(kv,a.trial.id)
  expect(await kv.get(`pricing:approved:${a.trial.id}:2030-2`)).toBeNull()
  expect(await kv.hgetall(`pricing:approved:index:${a.trial.id}`)).toEqual({})
 })
 it('rejects invalid or duplicated cells and concurrent overwrites atomically',async()=>{
  const {kv,a,ca}=await setup(),input={...period,expectedVersion:0,password:a.password,changes}
  for(const bad of [[changes[0],changes[0]],[{...changes[0],roomTypeId:'other-room'}],[{...changes[0],date:'2030-02-30'}],[{...changes[0],date:'2020-02-02'}]])await expect(demoApproveRanks(kv,ca,{...input,changes:bad},null)).rejects.toMatchObject({status:400})
  expect((await demoRankApprovals(kv,ca,period)).version).toBe(0)
  const results=await Promise.allSettled([demoApproveRanks(kv,ca,input,null),demoApproveRanks(kv,ca,input,null)])
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1)
  expect((await demoRankApprovals(kv,ca,period)).version).toBe(1)
 })
})


it('80・100段階の承認入力を許可し上限外を拒否する',()=>{
 const input={...period,expectedVersion:0,password:'test-only',changes:[{...changes[0],rank:80}]}
 expect(rankApprovalSchema.safeParse(input).success).toBe(true)
 expect(rankApprovalSchema.safeParse({...input,changes:[{...changes[0],rank:100}]}).success).toBe(true)
 expect(rankApprovalSchema.safeParse({...input,changes:[{...changes[0],rank:101}]}).success).toBe(false)
})

it('旧形式の連続履歴を復元し、履歴が欠けている場合は不明にする',async()=>{
 const {kv,a,ca}=await setup()
 const state=await demoApproveRanks(kv,ca,{...period,expectedVersion:0,password:a.password,changes},null)
 const key=`pricing:approved:${a.trial.id}:2030-2`
 const stored=JSON.parse((await kv.get(key))!)
 // 既存のchanges形式だけでも当日の初回承認前は未設定。
 delete stored.history[0].before;delete stored.history[0].after
 await kv.compareAndSet(key,(await kv.get(key))!,JSON.stringify(stored))
 expect((await demoRankApprovals(kv,ca,period)).previousDay?.entries).toEqual([])
 stored.history[0].version=5;stored.state={...state,version:5}
 await kv.compareAndSet(key,(await kv.get(key))!,JSON.stringify(stored))
 expect((await demoRankApprovals(kv,ca,period)).previousDay?.entries).toBeNull()
})
