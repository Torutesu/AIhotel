// Cache only public two-adult rates, never an AI recommendation or an imported TL rank.
import {readFile,writeFile,rename,appendFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {jtb} from './other-rates.mjs'
import {offsets} from './rate-range.mjs'

async function run(){
  const cfg=JSON.parse(await readFile(process.argv[2],'utf8'))
  const {hotelId,tenantId,own}=cfg
  assert(hotelId && tenantId && /^[a-z0-9_-]+$/i.test(hotelId) && /^\d{7}$/.test(own.code) && own.title)
  const lib=f=>import(pathToFileURL(resolve('dist',f+'.js')).href)
  const {prisma:db}=await lib('lib/prisma')
  const {todayJst,addUtcDays}=await lib('lib/date')
  const base='services/competitorRates/'
  const {PoliteFetcher,RobotsDisallowedError}=await lib(base+'crawler/politeFetcher')
  const {SiteBlockedError}=await lib(base+'crawler/pageSignals')
  const {isCoolingDown}=await lib(base+'fetchService')
  const fetcher=new PoliteFetcher({userAgent:'Revest-RevenueBot/1.0 (+https://revenewstream.com/)',minIntervalMs:35000,jitterRatio:.15})
  const date=d=>d.toISOString().slice(0,10)
  const path='/var/lib/revest-public/'+hotelId+'.json'
  const today=todayJst()
  const title='自館の公開料金取得を確認してください'
  const where={hotelId,tenantId,title,ruleKey:null,status:{in:['OPEN','ACKNOWLEDGED']}}
  const scope={id:hotelId,tenantId,name:own.title,isActive:true,tenant:{isActive:true}}
  let missing=0
  try{
    await db.hotel.findFirstOrThrow({where:scope,select:{id:true}})
    let state={hotelId,tenantId,source:'jtb',code:own.code,rates:{}}
    try{state=JSON.parse(await readFile(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
    assert(state.hotelId===hotelId && state.tenantId===tenantId && state.code===own.code && state.source==='jtb')
    const notify=async message=>{
      const old=await db.alert.findFirst({where})
      if(!message){
        if(old)await db.alert.update({where:{id:old.id},data:{status:'RESOLVED',resolvedAt:new Date()}})
        return
      }
      const data={message,detectedAt:new Date(),level:4,severity:'YELLOW',linkTab:'analysis'}
      if(old)await db.alert.update({where:{id:old.id},data})
      else await db.alert.create({data:{tenantId,hotelId,title,...data}})
    }
    const days=offsets(process.argv.includes('--full') || (new Date().getUTCHours()+9)%24===1)
    for(const n of days){
      if(await isCoolingDown('jtb') || Date.parse(state.pauseUntil)>Date.now()){await notify('JTBの取得休止中');return}
      await db.hotel.findFirstOrThrow({where:scope,select:{id:true}})
      const day=date(addUtcDays(today,n)),start=day.replaceAll('-','')
      const u=new URL('https://www.jtb.co.jp/kokunai-hotel/htl/'+own.code+'/plan/')
      u.search=new URLSearchParams({backdate:date(addUtcDays(today,n+1)).replaceAll('-',''),checkindate:start,godate:start,dateunspecified:'0',staynight:'1',room:'1',roomassign:'m2'})
      let price=null
      try{price=jtb(await fetcher.getText(u.href,{signal:AbortSignal.timeout(45000)}),own,day)}
      catch(e){
        if(e instanceof SiteBlockedError||e instanceof RobotsDisallowedError){
          state.pauseUntil=new Date(Date.now()+86400000).toISOString()
          await db.competitorFetchRun.create({data:{tenantId,hotelId,source:'jtb',status:'failed',finishedAt:new Date(),errorMessage:'BLOCKED: 自館公開価格'}})
        }
      }
      if(!price)missing++
      const entry={price,observedAt:new Date().toISOString()}
      state.rates[day]=entry
      for(const k of Object.keys(state.rates))if(k<date(today))delete state.rates[k]
      await appendFile(path+'.jsonl',JSON.stringify({tenantId,hotelId,day,source:'jtb',...entry})+'\n',{mode:0o600})
      await writeFile(path+'.tmp',JSON.stringify(state),{mode:0o600})
      await rename(path+'.tmp',path)
      if(missing===1&&!price)await notify(day+' のJTB素泊まり料金を確認できません。')
    }
    if(days.length===90 || missing)await notify(missing?days.length+'日中'+missing+'日でJTBの素泊まり料金が未取得です。':null)
  }finally{await db.$disconnect()}
}
run().catch(()=>{console.error('公開料金の取得に失敗しました');process.exitCode=1})
