// Run once per hotel under systemd. Only approved public hosts and exact configured identifiers.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { readOffers } from './jalan-room-only.mjs'
import { jtb, breakfast } from './other-rates.mjs'

import {rakutenRoom,rakutenUrl,officialRoom} from './public-room.mjs'

// Report the individual provider separately from the result after fallback.
export function sourceResult(r,summary,fatal=false) {
  const issues=[...r.issues]
  const status=r.blocked||fatal||(issues.length&&!r.count)?'failed':
    !r.attempts?'skipped':!r.count?'unconfirmed':
    issues.length||r.count<r.attempts||r.deferred?'partial':'succeeded'
  const detail='このサイトで'+r.attempts+'日確認、'+r.count+'日保存。'+
    (r.deferred?'確認見送り'+r.deferred+'日。':'')+
    (r.kept?'既存の公式料金を優先'+r.kept+'日。':'')+(issues.length?issues.join('、')+'。':'')+(fatal?'処理中断。':'')
  return {status,errorMessage:(r.blocked?'BLOCKED: ':'')+detail+'全サイト合計（'+summary+'）'}
}

export function schedule(targets,referencesOnly=false) {
  const refs=targets.flatMap(t=>[
    ...(t.jtbBreakfast?[{...t,reference:'jtb'}]:[]),
    ...(t.official?[{...t,reference:'official'}]:[])
  ])
  return referencesOnly?refs:[...targets,...refs]
}
function standardBreakfast(t) {
  return t.jtbBreakfast && t.code==='8728005' && t.rakuten==='178403'
}
export function sources(t) {
  if(t.reference==='jtb' && standardBreakfast(t))return t.number===331004?['jtb','rakuten','jalan']:['jtb','rakuten']
  if(t.reference)return t.reference==='official' && t.jtbFallback ? ['official','jtb'] : [t.reference]
  if(t.first==='jtb' && t.rakuten && !t.official)return ['jtb','rakuten','jalan']
  return [...(t.official?['official']:[]),...(t.rakuten?['rakuten']:[]),...(t.first==='jtb'?['jtb','jalan']:['jalan','jtb'])]
}
export function keepDirect(row,now) {
  const age=now-row.observedAt
  return age>=0 && age<=48*3600000 && (row.source==='official-full-breakfast' ||
    (row.source==='official-breakfast' && row.price2P>0))
}
// Latest observation per stay date, including null markers. No OTA result implies neither closure nor sell-out.
export function coverage(dates,rows,now) {
  const latest=new Map()
  for(const row of rows){
    const day=iso(row.stayDate)
    if(!latest.has(day)||latest.get(day).observedAt<row.observedAt)latest.set(day,row)
  }
  const report={prices:0,closed:0,full:0,missing:[]}
  for(const day of dates){
    const row=latest.get(day)
    if(!row||row.observedAt>now){report.missing.push(day);continue}
    if(row.source==='official-closed-breakfast')report.closed++
    else if(row.source==='official-full-breakfast'&&keepDirect(row,now))report.full++
    else if(['official-breakfast','jtb-breakfast','rakuten-breakfast','jalan-breakfast'].includes(row.source)&&
        row.price2P>0 && now-row.observedAt<=48*3600000)report.prices++
    else report.missing.push(day)
  }
  return report
}
// An OTA-only refresh cannot disprove an independent official observation.
// The normal 48-hour freshness limit still applies; never renew its timestamp.
export function invalidatableSources(order) {
  return ['jalan','jtb','jalan+jtb','rakuten',...(order.includes('official')?['official']:[])]
}
export function preferDirect(row,price,at) {
  return row?.source==='official-breakfast' && keepDirect(row,at) && row.price2P<price
}
export function offsets(full) {
  return Array.from({length:full?90:7},(_,i)=>i+1)
}
// Keep the weekly window and bound extra traffic if a whole provider is unavailable.
// Three short passes between full scans. Keep the same six extra slots, but
// rotate them so persistent gaps do not monopolize the front of the queue.
export function expiringDirect(rows,now) {
  return rows.filter(r=>{
    const age=now-r.observedAt
    return r.observedAt && age>=36*3600000 && age<=48*3600000 &&
      (r.source ? keepDirect(r,now) :
        r.dataSource==='official' && r.reliability!=='low' && r.price2P>0 && !r.soldOut)
  }).map(r=>iso(r.stayDate??r.date))
}
export function refreshDays(calendar,missing,onlyGaps=false,expiring=[],pass=0) {
  const gaps=new Set(missing)
  const candidates=calendar.flatMap((day,i)=>gaps.has(day)?[i+1]:[])
  if(onlyGaps)return candidates
  const due=new Set(expiring)
  const extra=[...candidates.filter(n=>n>7),...calendar.flatMap((day,i)=>
    i>=7 && due.has(day) && !gaps.has(day)?[i+1]:[])]
  const start=extra.length>6?(pass*6)%extra.length:0
  return offsets(false).concat(extra.slice(start).concat(extra.slice(0,start)).slice(0,6))
}
export function jtbNoRoom(html,t,day) {
  const page=html.split('<script id="__NEXT_DATA__"')[0]
  return page.includes('/htl/'+t.code+'/') && page.includes('value="'+day.replaceAll('-','/')+' - 1泊"') &&
    page.includes('roomassign=m2') && page.includes('checkindate='+day.replaceAll('-','')) &&
    page.includes('食事なし<span class="f-list-narrowdown-field__num">0</span>') &&
    !page.includes('f-list-card-special__text">食事なし</span>')
}
export function links(t) {
  assert(t.id && t.title && /^\d{7}$/.test(t.code) && Number.isSafeInteger(t.number))
  if(t.rakuten)assert(/^\d{1,8}$/.test(t.rakuten))
  if(t.official) assert(/^[a-f0-9-]{36}$/.test(t.official))
  return {
    rakuten:t.rakuten && 'https://travel.rakuten.co.jp/HOTEL/'+t.rakuten+'/',
    jalan:'https://www.jalan.net/yad'+t.number+'/',
    jtb:'https://www.jtb.co.jp/kokunai-hotel/htl/'+t.code+'/plan/',
    official:t.official && 'https://rsv.shigira.com/booking/result?code='+t.official
  }
}
export function busy(html) {
  return /<title[^>]*>[^<]*(アクセスしにくい|混み合|メンテナンス)/i.test(html)
}
// Called inside the per-origin queue. Do not keep hitting a busy provider.
export function congestion(limit=3) {
  const counts=new Map()
  return (key, isBusy)=>{
    const n=isBusy?(counts.get(key)??0)+1:0
    counts.set(key,n)
    return n>=limit
  }
}
export function serial() {
  let tail=Promise.resolve()
  return task=>{const job=tail.then(task);tail=job.catch(()=>{});return job}
}
const iso=d=>d.toISOString().slice(0,10)
const compact=d=>iso(d).replaceAll('-','')

// Keep the room-only search, but show the reference separately when it is the only available basis.
export function coverageNotice(name,result) {
  const {prices,closed,full,missing}=result
  return name+'：素泊まりの比較料金は未確認です。朝食付き参考料金は90日中'+prices+'日、公式休館'+closed+'日、公式満室'+full+'日。'+
    (missing.length?'朝食付き未確認'+missing.length+'日（'+missing.slice(0,6).join('、')+'）。':'')+
    '朝食付きは推奨料金の計算には使いません。'
}
export function useCoverageSummary(args) {
  return !args.includes('--rooms-only') && !args.includes('--reference-only') &&
    (!args.includes('--repair') || args.includes('--gaps-only'))
}
async function run() {
  const planOnly=process.argv.includes('--plan-only')
  assert(!planOnly || !process.argv.some(a=>['--apply-alert','--coverage-only','--review-only'].includes(a)))
  const {hotelId,tenantId,targets}=JSON.parse(readFileSync(process.argv[2],'utf8'))
  assert(hotelId && tenantId && targets.length && targets.length<=5 && new Set(targets.map(t=>t.id)).size===targets.length)
  targets.forEach(links)
  const lib=f=>import(pathToFileURL(resolve('dist',f+'.js')).href)
  const {prisma:db}=await lib('lib/prisma')
  const {todayJst,addUtcDays}=await lib('lib/date')
  const base='services/competitorRates/'
  const {PoliteFetcher,RobotsDisallowedError}=await lib(base+'crawler/politeFetcher')
  const {SiteBlockedError}=await lib(base+'crawler/pageSignals')
  const {jalanPlanUrl,parseJalanPlans}=await lib(base+'crawler/sites/jalan')
  const {isCoolingDown}=await lib(base+'fetchService')
  const now=new Date(), today=todayJst(now)
  const gapsOnly=process.argv.includes('--gaps-only')
  const repair=process.argv.includes('--repair') || gapsOnly
  const summarize=useCoverageSummary(process.argv)
  const {rateStatus}=await lib(base+'freshness')
  const fullDays=offsets(repair || process.argv.includes('--full') || (now.getUTCHours()+9)%24===3)
  const scope={tenantId,hotelId,isActive:true,hotel:{tenantId,isActive:true,tenant:{isActive:true}}}
  const officialRates=new Map()
  const queues={rakuten:serial(),jalan:serial(),jtb:serial(),official:serial()}
  const rakutenRates=new Map()
  const jtbRates = new Map()
  const stopBusy=congestion()
  const paused=new Set(), until=new Map()
  const agent=new PoliteFetcher({userAgent:'Revest-RevenueBot/1.0 (+https://revenewstream.com/)',minIntervalMs:9000,jitterRatio:.2})
  const live=async(tx,t,key)=>{
    const row=await tx.competitor.findFirst({where:{...scope,id:t.id},select:{name:true,otaUrls:true}})
    return row && row.otaUrls?.[key]===links(t)[key] ? row : null
  }
  async function notify(tx,t,name,issue) {
    const title=(t.reference?'競合の朝食付き参考料金を確認：':'競合料金の取得確認：')+name
    const where={tenantId,hotelId,title,ruleKey:null,status:{in:['OPEN','ACKNOWLEDGED']}}
    const old=await tx.alert.findFirst({where})
    if(!issue) {
      if(repair && !gapsOnly)return
      if(old) await tx.alert.update({where:{id:old.id},data:{status:'RESOLVED',resolvedAt:new Date()}})
      return
    }
    const data={message:issue,detectedAt:new Date(),linkTab:'analysis',severity:'YELLOW',level:4}
    if(old) await tx.alert.update({where:{id:old.id},data})
    else await tx.alert.create({data:{tenantId,hotelId,title,...data}})
  }
  async function reconcile(tx,t,write) {
    const c=await live(tx,t,'jtb')
    assert(c && c.name.normalize('NFKC').replace(/\s/g,'').includes(t.title))
    const at=new Date(),base=todayJst(at),dates=offsets(true).map(n=>iso(addUtcDays(base,n)))
    const where={tenantId,competitorId:t.id}
    const range={gte:addUtcDays(base,1),lte:addUtcDays(base,90)}
    const rates=await tx.competitorPriceData.findMany({where:{...where,date:range}})
    const valid=new Set(rates.filter(r=>rateStatus(r,at)==='soldOut'||(rateStatus(r,at)==='ok'&&r.price2P>0)).map(r=>iso(r.date)))
    const gaps=dates.filter(d=>!valid.has(d))
    const ref=t.jtbBreakfast||t.official
    const rows=ref?await tx.competitorRateObservation.findMany({where:{...where,stayDate:range,source:{endsWith:'-breakfast'}},
      orderBy:{observedAt:'desc'},distinct:['stayDate'],select:{stayDate:true,observedAt:true,source:true,price2P:true}}):[]
    const result=coverage(dates,rows,at)
    if(write){
      const notice=ref&&!valid.size?coverageNotice(c.name,result):gaps.length?
        c.name+'：素泊まり90日中'+valid.size+'日確認。未確認'+gaps.length+'日（'+gaps.slice(0,6).join('、')+'）。条件に合う料金がない日も含みます。':null
      await notify(tx,t,c.name,notice)
      if(ref)await notify(tx,{...t,reference:'summary'},c.name,valid.size&&result.missing.length?
        c.name+'：朝食付き未確認'+result.missing.length+'日（'+result.missing.slice(0,6).join('、')+'）。':null)
    }
    return {name:c.name,confirmed:valid.size,missing:gaps.length,reference:ref?result:null}
  }
  async function review(tx,t,at,write) {
    assert(t.reference==='jtb'&&standardBreakfast(t))
    const c=await live(tx,t,'jtb')
    assert(c && await live(tx,t,'rakuten') && c.name.normalize('NFKC').replace(/\s/g,'').includes(t.title))
    const baseDate=todayJst(at)
    const dates=offsets(true).map(n=>iso(addUtcDays(baseDate,n)))
    const rows=await tx.competitorRateObservation.findMany({
      where:{tenantId,competitorId:t.id,source:{endsWith:'-breakfast'},
        stayDate:{gte:addUtcDays(baseDate,1),lte:addUtcDays(baseDate,90)}},
      orderBy:{observedAt:'desc'},distinct:['stayDate'],select:{source:true,stayDate:true,observedAt:true,price2P:true}
    })
    const result=coverage(dates,rows,at)
    const {prices,full,closed,missing}=result
    if(write)await notify(tx,t,c.name,missing.length?
      '朝食付き90日中、料金'+prices+'日、公式休館'+closed+'日、公式満室'+full+'日。未確認'+missing.length+'日（'+missing.slice(0,6).join('、')+'）。公式予約画面で再確認してください。':null)
    return result
  }
  async function retrieve(t,key,date) {
    const url=links(t)[key]
    const day=iso(date)
    const get=async u=>{
      if(paused.has(key) || !await live(db,t,key)) throw new Error('pause')
      const html=await agent.getText(u,{signal:AbortSignal.timeout(45000)})
      const congested=busy(html)
      if(stopBusy(key,congested))paused.add(key)
      if(congested) {until.set(key,Date.now()+90000);throw new Error('busy')}
      return html
    }
    if(key==='rakuten'){
      const cache=t.id+'|'+day
      if(!rakutenRates.has(cache)){
        const html=await get(rakutenUrl(t.rakuten,day))
        rakutenRates.set(cache,{room:rakutenRoom(html,t,day),
          breakfast:standardBreakfast(t)?rakutenRoom(html,t,day,'breakfast'):null})
      }
      return rakutenRates.get(cache)[t.reference?'breakfast':'room']
    }
    if(key==='jalan')return readOffers(await get(jalanPlanUrl(String(t.number),day,2)+'&mealType='+(t.reference?'1':'0')),t.number,t.title,day,2,parseJalanPlans,t.reference?'朝のみ':'食事なし')
    const u=new URL(url)
    const start=compact(date),end=compact(addUtcDays(date,1))
    if(key==='official'){
      u.search=new URLSearchParams({adults:'2',checkin:start,checkout:end,code:t.official,is_day_use:'false',is_including_occupied:'false',kids_tiers:'[]',mcp_currency:'JPY',order:'price_low_to_high',room_count:'1',type:'plan'})
      const cache=t.id+'|'+day
      if(!officialRates.has(cache)){
        const html=await get(u.href)
        officialRates.set(cache,{room:officialRoom(html,t,day),breakfast:breakfast(html,t,day)})
      }
      return officialRates.get(cache)[t.reference?'breakfast':'room']
    }
    u.search=new URLSearchParams({backdate:end,checkindate:start,godate:start,dateunspecified:'0',staynight:'1',room:'1',roomassign:'m2'})
    // Both meal conditions are read from one response, without sharing data across properties.
    const cacheKey=t.id+'|'+day
    const field=t.reference?'breakfast':'room'
    if(jtbRates.has(cacheKey))return jtbRates.get(cacheKey)[field]
    const prices=[], breakfastPrices=[]
    for(let p=1;p<=3;p++){
      if(p>1)u.searchParams.set('page',String(p))
      const html=await get(u.href)
      const n=jtb(html,t,day)
      if(n)prices.push(n)
      if(t.jtbBreakfast||t.jtbFallback){
        const ref=jtb(html,t,day,'朝食のみ')
        if(ref)breakfastPrices.push(ref)
      }
      if(!t.jtbBreakfast && !t.jtbFallback && !n && jtbNoRoom(html,t,day))break
      if(!html.includes('&amp;page='+(p+1)+'"'))break
    }
    const rates={room:prices.length?Math.min(...prices):null,breakfast:breakfastPrices.length?Math.min(...breakfastPrices):null}
    jtbRates.set(cacheKey,rates)
    return rates[field]
  }
  async function collect(t) {
    const order=sources(t)
    const c=await db.competitor.findFirst({where:{...scope,id:t.id},select:{name:true}})
    if(!c)return
    assert(c.name.normalize('NFKC').replace(/\s/g,'').includes(t.title))
    const days=[...fullDays]
    // A negative OTA search is not evidence against a direct booking or an official closure.
    const direct=new Set(),closed=new Set(),directPrices=new Map()
    if(standardBreakfast(t)){
      const rows=await db.competitorRateObservation.findMany({
        where:{tenantId,competitorId:t.id,stayDate:{gte:today,lte:addUtcDays(today,90)},source:{endsWith:'-breakfast'}},
        orderBy:{observedAt:'desc'},distinct:['stayDate'],select:{source:true,stayDate:true,observedAt:true,price2P:true}
      })
      for(const row of rows){
        if(row.source==='official-closed-breakfast')closed.add(iso(row.stayDate))
        else if(t.reference && keepDirect(row,now)){
          direct.add(iso(row.stayDate))
          if(row.source==='official-breakfast')directPrices.set(iso(row.stayDate),row)
        }
      }
    }
    const verified=new Set()
    // Only retry the configured comparison basis. A breakfast-only hotel would
    // otherwise appear to be missing every single room-only price.
    const primary=t.reference || !(t.jtbBreakfast||t.official)
    if(gapsOnly && !primary)return
    if(primary && (gapsOnly || fullDays.length===7)){
      const calendar=offsets(true).map(n=>iso(addUtcDays(today,n)))
      const range={gte:addUtcDays(today,1),lte:addUtcDays(today,90)}
      const where={tenantId,competitorId:t.id}
      let missing,due
      if(t.reference){
        const rows=await db.competitorRateObservation.findMany({where:{...where,stayDate:range,source:{endsWith:'-breakfast'}},
          orderBy:{observedAt:'desc'},distinct:['stayDate'],select:{stayDate:true,source:true,price2P:true,observedAt:true}})
        missing=coverage(calendar,rows,now).missing
        due=expiringDirect(rows,now)
      }else{
        const rows=await db.competitorPriceData.findMany({where:{...where,date:range}})
        const known=new Set(rows.filter(p=>rateStatus(p,now)==='soldOut' ||
          (p.price2P>0 && rateStatus(p,now)==='ok')).map(p=>iso(p.date)))
        missing=calendar.filter(day=>!known.has(day))
        due=expiringDirect(rows,now)
      }
      const pass=Math.max(0,Math.floor(((now.getUTCHours()+9)%24-9)/6))
      days.splice(0,days.length,...refreshDays(calendar,missing,gapsOnly,due,pass))
      if(!days.length)return
    }else if(repair){
      const where={tenantId,competitorId:t.id,observedAt:{gte:new Date(now.getTime()-24*3600000)}}
      const confirmed=t.reference
        ? (await db.competitorRateObservation.findMany({where:{...where,source:{in:order.map(key=>key+'-breakfast')}},orderBy:{observedAt:'desc'},distinct:['stayDate'],select:{stayDate:true,price2P:true}})).filter(r=>r.price2P>0).map(r=>iso(r.stayDate))
        : (await db.competitorPriceData.findMany({where:{...where,price2P:{gt:0},soldOut:false,reliability:'high'},select:{date:true}})).map(r=>iso(r.date))
      const remaining=days.filter(n=>!confirmed.includes(iso(addUtcDays(today,n))))
      if(!remaining.length)return
      days.splice(0,days.length,...remaining)
    }
    if(planOnly){
      console.log(JSON.stringify({name:c.name,basis:t.reference?'breakfast':'room',days:days.filter(n=>!closed.has(iso(addUtcDays(today,n))))}))
      return
    }
    const runs=new Map(), missing=[], problems=new Set()
    let saved=0,skipped=0
    const finish=async(fatal=false)=>{
      const msg=c.name+'：'+days.length+'日中'+saved+'日取得。'+(skipped?'公式休館'+skipped+'日。':'')+(missing.length?'未取得 '+missing.slice(0,6).join('、')+'。':'')+[...problems].join('、')
      await db.$transaction(async tx=>{
        for(const r of runs.values()){
          const basis=t.reference?'朝食付き':'素泊まり'
          const summary=basis+'・'+c.name+'：'+days.length+'日中'+saved+'日保存。'+
            (skipped?'公式休館'+skipped+'日。':'')+
            (missing.length?'未確認'+missing.length+'日 '+missing.join('、')+'。':'')
          await tx.competitorFetchRun.update({where:{id:r.id},data:{finishedAt:new Date(),...sourceResult(r,summary,fatal)}})
        }
        if(summarize&&!fatal)return
        if(standardBreakfast(t)&&t.reference&&(!repair||gapsOnly)&&!fatal){
          if(!await tx.competitor.findFirst({where:{...scope,id:t.id}}))return
          if(problems.size||[...runs.values()].some(r=>r.blocked))await notify(tx,t,c.name,msg)
          else await review(tx,t,new Date(),true)
          return
        }
        if((fatal||missing.length||fullDays.length===90) && await tx.competitor.findFirst({where:{...scope,id:t.id}}))await notify(tx,t,c.name,fatal||missing.length||[...runs.values()].some(r=>r.blocked)?msg:null)
      })
    }
    try {
      for(const n of days){
        const date=addUtcDays(today,n)
        if(closed.has(iso(date))){skipped++;continue}
        let found=false
        for(const key of order){
          if(paused.has(key)||!await live(db,t,key)) {problems.add(key+' 休止・設定確認');continue}
          if(!runs.has(key)){
            const r=await db.competitorFetchRun.create({data:{tenantId,hotelId,source:key}})
            runs.set(key,{id:r.id,count:0,attempts:0,deferred:0,issues:new Set()})
          }
          const r=runs.get(key)
          const price=await queues[key](async()=>{
            if(paused.has(key)){r.deferred++;return null}
            if(until.get(key)>Date.now()){
              if(!repair && !t.waitOnBusy && order.length>1 && key===order[0] && !paused.has(order[1])){r.deferred++;return null}
              await sleep(until.get(key)-Date.now())
            }
            try{
              if(await isCoolingDown(key)){paused.add(key);problems.add(key+' 休止中');r.deferred++;return null}
              r.attempts++
              const price=await retrieve(t,key,date)
              if(t.reference)verified.add(key+'|'+iso(date))
              return price
            }
            catch(e){
              if(e instanceof SiteBlockedError||e instanceof RobotsDisallowedError){
                paused.add(key);r.blocked=true;r.issues.add('アクセス制限');problems.add(key+' アクセス制限')
              }else{
                const reason=e.message==='busy'?'混雑':e.message==='施設名不一致'?'施設名照合不可':'取得・条件照合不可'
                r.issues.add(reason)
                problems.add(key+' '+reason)
              }
              return null
            }
          })
          if(!price)continue
          const observedAt=new Date(), competitorId=t.id
          const directPrice=directPrices.get(iso(date))
          // Keep the cheaper direct offer for its original lifetime. Never extend its observation time.
          if(preferDirect(directPrice,price,observedAt)){
            r.kept=(r.kept??0)+1
            found=true
            break
          }
          await db.$transaction(async tx=>{
            assert(await live(tx,t,key))
            const reference=!!t.reference
            await tx.competitorRateObservation.create({data:{tenantId,competitorId,stayDate:date,observedAt,price2P:price,
              source:reference?key+'-breakfast':key,runId:r.id}})
            if(!reference){
              const values={price2P:price,observedAt,soldOut:false,dataSource:key,reliability:'high'}
              const where={tenantId,competitorId,date}
              const old=await tx.competitorPriceData.findFirst({where})
              if(!old)await tx.competitorPriceData.create({data:{...where,...values}})
              else if(old.price1P==null && old.price3P==null && /^(jalan|jtb|rakuten|official)(\+(jalan|jtb|rakuten|official))*$/.test(old.dataSource) && (!old.observedAt||old.observedAt<observedAt))
                await tx.competitorPriceData.update({where:{id:old.id},data:values})
            }
            await tx.competitorFetchRun.update({where:{id:r.id},data:{observations:{increment:1}}})
          },{isolationLevel:'Serializable'})
          saved++;r.count++;found=true;break
        }
        if(!found && !direct.has(iso(date))){
          if(!await db.competitor.findFirst({where:{...scope,id:t.id},select:{id:true}}))break
          missing.push(iso(date))
          if(t.reference){
            // Tombstone supersedes an older reference without entering recommendation prices.
            const refKey=t.reference
            const r=runs.get(refKey)
            if(order.every(key=>verified.has(key+'|'+iso(date))) && r && await live(db,t,refKey))await db.competitorRateObservation.create({data:{tenantId,competitorId:t.id,stayDate:date,
              source:refKey+'-breakfast',observedAt:new Date(),runId:r.id,price2P:null}})
          }else if(!gapsOnly)await db.competitorPriceData.updateMany({where:{tenantId,competitorId:t.id,date,competitor:scope,
            price1P:null,price3P:null,observedAt:{lte:now},dataSource:{in:invalidatableSources(order)}},data:{reliability:'low'}})
          if(!summarize&&missing.length===1)await notify(db,t,c.name,'取得中：'+iso(date)+' の条件一致を確認できません。'+[...problems].join('、'))
        }
      }
      await finish()
    } catch(e){problems.add('処理中断');await finish(true);throw e}
  }
  try{
    if(process.argv.includes('--coverage-only')){
      for(const t of targets)console.log(JSON.stringify(await db.$transaction(tx=>reconcile(tx,t,process.argv.includes('--apply-alert')),{isolationLevel:'Serializable'})))
      return
    }
    if(process.argv.includes('--review-only')){
      const selected=schedule(targets,true).filter(t=>standardBreakfast(t)&&t.reference==='jtb')
      assert.equal(selected.length,1)
      const result=await db.$transaction(tx=>review(tx,selected[0],new Date(),process.argv.includes('--apply-alert')),
        {isolationLevel:'Serializable'})
      console.log(JSON.stringify(result))
      return
    }
    for(const k of Object.keys(queues))if(await isCoolingDown(k))paused.add(k)
    const selected=process.argv.includes('--additional-only')?targets.filter(t=>t.rakuten):targets
    const tasks=process.argv.includes('--rooms-only')?selected:schedule(selected,process.argv.includes('--reference-only'))
    assert(tasks.length)
    const results=await Promise.allSettled(tasks.map(collect))
    if(results.some(x=>x.status==='rejected'))throw new Error('incomplete')
    if(summarize&&!planOnly){
      for(const t of selected)await db.$transaction(tx=>reconcile(tx,t,true),{isolationLevel:'Serializable'})
    }
  }finally{await db.$disconnect()}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  run().catch(()=>{console.error('競合収集が中断されました。取得履歴を確認してください');process.exitCode=1})
