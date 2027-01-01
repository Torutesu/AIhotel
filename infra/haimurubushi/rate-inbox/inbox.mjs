import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'

const tenantId='prod-haimurubushi', hotelId='prod-haimurubushi-v68075'
const iso=d=>d.toISOString().slice(0,10)
const jst=d=>iso(new Date(+d+9*3600000))
const hour=3600000
const allowed=new Map([
  ['8723019','room'],['8724004','room'],['8724007','room'],
  ['8728005','breakfast'],['8723009','breakfast']
])
const exact=(r,keys)=>assert.deepEqual(Object.keys(r).sort(),keys.split(' ').sort())
export function check(req,result,now){
  exact(result,'request rows missing')
  assert(req.request===result.request && req.day===jst(now))
  assert(Array.isArray(result.rows)&&Array.isArray(result.missing)&&req.tasks.length<=12)
  const pending=new Map(req.tasks.map(t=>[t.code+'/'+t.date,t]))
  assert.equal(pending.size,req.tasks.length)
  const rows=result.rows.map(r=>{
    exact(r,'code date source price2P observedAt plan basis adults rooms nights taxIncluded')
    const k=r.code+'/'+r.date, t=pending.get(k)
    assert(t && t.code===r.code && t.date===r.date && t.basis===r.basis && allowed.get(r.code)===r.basis)
    pending.delete(k)
    assert(t.sources.includes(r.source)&&['jtb','rakuten','jalan'].includes(r.source))
    assert(r.adults===2&&r.rooms===1&&r.nights===1&&r.taxIncluded===true)
    assert(Number.isSafeInteger(r.price2P)&&r.price2P>=5000&&r.price2P<=1000000)
    assert(typeof r.observedAt==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(r.observedAt))
    const when=Date.parse(r.observedAt)
    assert(when>=Date.parse(req.issuedAt)&&when<=+now&&+now-when<=6*hour)
    assert(typeof r.plan==='string'&&r.plan.length<=200)
    const plan=r.plan.normalize('NFKC')
    assert(!/会員|割引|早割|早期|連泊|限定|優待|セール|OFF|SALE|%|クーポン|夕食付|2食|二食|日帰り|航空券|[\x00-\x1f]/i.test(plan))
    if(r.basis==='room')assert(/素泊|食事な|食事無|Room Only/i.test(plan)&&!/朝食付|朝食あり/.test(plan))
    else assert(/朝食/.test(plan)&&/スタンダード|通常|ベーシック|カジュアルステイ/.test(plan))
    return r
  })
  const missing=[...pending.keys()].sort()
  const supplied=result.missing.map(k=>req.request.endsWith('-seawood')?'8723019/'+k:k).sort()
  assert.deepEqual(supplied,missing)
  return rows
}
const lib=p=>import(pathToFileURL(resolve('dist',p+'.js')).href)
async function main(){
  const {prisma:db}=await lib('lib/prisma')
  const {todayJst,addUtcDays}=await lib('lib/date')
  const {rateStatus}=await lib('services/competitorRates/freshness')
  const {lockCompetitorRatesForHotel}=await lib('services/competitorRates/representative')
  const {importCompetitorPricesSchema}=await lib('lib/validators')
  const {links,coverage}=await import('/usr/local/lib/revest/rate-range.mjs')
  const cfg=JSON.parse(readFileSync('/etc/revest/hm-range.json','utf8'))
  assert(cfg.tenantId===tenantId&&cfg.hotelId===hotelId)
  const now=new Date(),today=todayJst(now)
  const dates=Array.from({length:90},(_,i)=>iso(addUtcDays(today,i+1)))
  const range={gte:addUtcDays(today,1),lte:addUtcDays(today,90)}
  async function gaps(tx){
    const out=[]
    for(const t of cfg.targets){
      const basis=allowed.get(t.code)
      if(!basis)continue
      const c=await tx.competitor.findFirst({where:{tenantId,hotelId,id:t.id,isActive:true,hotel:{isActive:true,tenantId,tenant:{isActive:true}}}})
      if(!c||!c.name.normalize('NFKC').replace(/\s/g,'').includes(t.title))continue
      const urls=links(t)
      const sources=['jtb','rakuten','jalan'].filter(k=>urls[k]&&c.otaUrls?.[k]===urls[k])
      if(!sources.length)continue
      const where={tenantId,competitorId:t.id}
      const obs=await tx.competitorRateObservation.findMany({where:{...where,stayDate:range,source:{endsWith:'-breakfast'}},orderBy:{observedAt:'desc'},distinct:['stayDate']})
      const missing=new Set(coverage(dates,obs,now).missing)
      const prices=await tx.competitorPriceData.findMany({where:{...where,date:range}})
      for(const date of dates){
        const p=prices.find(v=>iso(v.date)===date)
        if(basis==='breakfast'?!missing.has(date):p&&(p.soldOut||p.price1P!=null||p.price3P!=null||
          !/^(jalan|jtb|rakuten|official)(\+(jalan|jtb|rakuten|official))*$/.test(p.dataSource)||
          (rateStatus(p,now)==='ok'&&p.price2P>0)))continue
        out.push({date,code:t.code,basis,sources,name:c.name,urls:Object.fromEntries(sources.map(k=>[k,urls[k]])),id:t.id})
      }
    }
    return out.sort((a,b)=>a.date.localeCompare(b.date))
  }
  try{
    if(process.argv[2]==='plan'){
      const tasks=(await gaps(db)).slice(0,12).map(({id,...r})=>r)
      console.log(JSON.stringify({request:jst(now).replaceAll('-',''),day:jst(now),issuedAt:now.toISOString(),tasks}))
      return
    }
    assert(process.argv[2]==='receive')
    const {req,result}=JSON.parse(readFileSync(0,'utf8'))
    const rows=check(req,result,now)
    const saved=await db.$transaction(async tx=>{
      await lockCompetitorRatesForHotel(tx,hotelId)
      const open=await gaps(tx), accepted=[]
      for(const r of rows){
        const t=open.find(v=>v.code===r.code&&v.date===r.date&&v.basis===r.basis&&v.sources.includes(r.source))
        if(!t)continue
        const source=r.source+(t.basis==='breakfast'?'-breakfast':'')
        // JTB room rates are a crawler-only source. Validate the common fields
        // and keep the allowlisted crawler source for the observation.
        const row={competitorName:t.name,source:source==='jtb'?undefined:source,date:r.date,observedAt:r.observedAt,price2P:r.price2P}
        importCompetitorPricesSchema.parse({hotelId,rows:[row]})
        const stayDate=new Date(r.date),observedAt=new Date(r.observedAt),competitorId=t.id
        const where={tenantId,competitorId,stayDate}
        if(await tx.competitorRateObservation.findFirst({where:{...where,source:t.basis==='room'?{not:{endsWith:'-breakfast'}}:{endsWith:'-breakfast'},observedAt:{gte:observedAt}}}))continue
        await tx.competitorRateObservation.create({data:{...where,source,observedAt,price2P:r.price2P}})
        if(t.basis==='room'){
          const data={price2P:r.price2P,dataSource:source,observedAt,reliability:'high',soldOut:false}
          const existing=await tx.competitorPriceData.findFirst({where:{tenantId,competitorId,date:stayDate}})
          if(existing)await tx.competitorPriceData.update({where:{id:existing.id,tenantId,competitorId},data})
          else await tx.competitorPriceData.create({data:{tenantId,competitorId,date:stayDate,...data}})
        }
        accepted.push({code:t.code,date:t.date,source})
      }
      if(accepted.length)await tx.competitorFetchRun.create({data:{tenantId,hotelId,source:'cloud-review',observations:accepted.length,status:'succeeded',finishedAt:new Date()}})
      return accepted
    },{isolationLevel:'Serializable',timeout:20000})
    console.log(JSON.stringify({request:req.request,saved,missing:result.missing.length}))
  }finally{await db.$disconnect()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(()=>{console.error('rate inbox validation or transaction failed');process.exitCode=1})
