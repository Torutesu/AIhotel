// Run from the backend directory with an operator-owned, facility-specific JSON file.
// Breakfast is stored as reference only, never passed into representative prices.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'


const strip = s => s.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
const compact = s => s.replace(/<[^>]*>|&nbsp;|\s/g,'').normalize('NFKC')
const slash = s => s.replaceAll('-','/')
const next = s => new Date(Date.parse(s)+86400000).toISOString().slice(0,10)
function amount(text) {
  const n = Number(text?.replaceAll(',',''))
  return Number.isSafeInteger(n) && n>0 && n<2147483648 ? n : null
}
const lowest = prices => prices.length ? Math.min(...prices) : null

export function jtb(html, target, date, meal = '食事なし') {
  assert(meal === '食事なし' || meal === '朝食のみ')
  const s = strip(html)
  if (!s.includes('value="'+slash(date)+' - 1泊"') || !s.includes('/htl/'+target.code+'/') ||
      !s.includes('checkindate='+date.replaceAll('-','')) || !s.includes('roomassign=m2') ||
      !compact(s.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').includes(target.title)) return null
  const prices = []
  for (const card of s.split('<h2 class="f-list-card-name">').slice(1)) {
    if (!card.includes('f-list-card-special__text">'+meal+'</span>')) continue
    // This property lists early-bird and seasonal discounts alongside the regular plan.
    if (meal === '朝食のみ' && target.code === '8728005' &&
        !['スタンダード(朝食付)', '【カジュアルステイ】朝食付き'].includes(compact(card.split('</h2>')[0]))) continue
    const total = card.match(/<p class="f-list-card-price-total-text">([\s\S]*?)<p class="f-list-card-price-person-text">/)?.[1]
    const value = amount(compact(total || '').match(/^おとな2名1泊1部屋合計税込([\d,]+)円$/)?.[1])
    if (value) prices.push(value)
  }
  return lowest(prices)
}

export function breakfast(html, target, date) {
  const s = strip(html)
  const text = compact(s)
  // The official hotel logo identifies the property even when no plan description names it.
  const logo = s.match(/<img\b[^>]*\balt="([^"]+)"/i)?.[1]
  if ((logo ? compact(logo) !== target.title : !text.includes(target.title)) || !text.includes(slash(date)+'-'+slash(next(date))) ||
      !text.includes('一部屋あたりのご利用人数大人2名')) return null
  const prices = []
  for (const plan of s.split(/<h2 [^>]*data-testid="plan-card"[^>]*>/).slice(1)) {
    if (!/^【ベストレート】.*朝食付$/.test(compact(plan.split('</h2>')[0]))) continue
    const details = compact(plan)
    if (!details.includes('食事:朝食') || !details.includes('合計金額大人×2名1泊の料金')) continue
    const price = amount(details.match(/通常価格([\d,]+)円1泊の料金消費税・サービス料込/)?.[1])
    if (price) prices.push(price)
  }
  return lowest(prices)
}

async function run() {
  const { hotelId, tenantId, days, targets } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  assert(hotelId && tenantId && days.length && days.length <= 12 && new Set(days).size===days.length)
  assert(days.every(n => Number.isInteger(n) && n>=0 && n<90))
  const lib = file => import(pathToFileURL(resolve('dist',file+'.js')).href)
  const { prisma } = await lib('lib/prisma')
  const { todayJst, addUtcDays } = await lib('lib/date')
  const base = 'services/competitorRates/'
  const { fetchCompetitorRatesForHotel, isCoolingDown } = await lib(base+'fetchService')
  const { PoliteFetcher, RobotsDisallowedError } = await lib(base+'crawler/politeFetcher')
  const { SiteBlockedError } = await lib(base+'crawler/pageSignals')
  const agent = new PoliteFetcher({userAgent:'Revest-RevenueBot/1.0 (+https://revenewstream.com/)',minIntervalMs:6000,jitterRatio:0.25})
  const live = async (db,target,key) => {
    const c = await db.competitor.findFirst({where:{id:target.id,hotelId,tenantId,isActive:true,
      hotel:{isActive:true,tenantId,tenant:{isActive:true}}},select:{otaUrls:true}})
    return c?.otaUrls?.[key] === target.url
  }
  try {
    const a = targets.jtb, b = targets.official
    assert(a.id && b.id && a.id!==b.id && a.title && b.title && /^\d{7}$/.test(a.code) && /^[a-f0-9-]{36}$/.test(b.code))
    assert(a.url==='https://www.jtb.co.jp/kokunai-hotel/htl/'+a.code+'/plan/')
    assert(b.url==='https://rsv.shigira.com/booking/result?code='+b.code)
    if (await live(prisma,b,'official') && !await isCoolingDown('official')) {
      const now = new Date()
      const run = await prisma.competitorFetchRun.create({data:{tenantId,hotelId,source:'official',startedAt:now}})
      try {
        const data = []
        for (const n of days) {
          assert(await live(prisma,b,'official'))
          const stayDate = addUtcDays(todayJst(now),n)
          const date = stayDate.toISOString().slice(0,10)
          const u = new URL('https://rsv.shigira.com/booking/result?adults=2&checkin=20260123&checkout=20260124&code=property&is_day_use=false&is_including_occupied=false&kids_tiers=%5B%5D&mcp_currency=JPY&order=price_low_to_high&room_count=1&type=plan')
          u.searchParams.set('code',b.code)
          u.searchParams.set('checkin',date.replaceAll('-',''))
          u.searchParams.set('checkout',next(date).replaceAll('-',''))
          const price2P = breakfast(await agent.getText(u.href),b,date)
          if (price2P) data.push({tenantId,competitorId:b.id,stayDate,observedAt:now,runId:run.id,price2P,source:'official-breakfast'})
        }
        assert(data.length)
        await prisma.$transaction(async tx=>{
          assert(await live(tx,b,'official'))
          await tx.competitorRateObservation.createMany({data})
          await tx.competitorFetchRun.update({where:{id:run.id},data:{status:'succeeded',finishedAt:new Date(),observations:data.length}})
        })
      } catch(e) {
        const blocked = e instanceof SiteBlockedError || e instanceof RobotsDisallowedError
        const errorMessage = blocked ? 'BLOCKED: 公式サイトの取得休止' : '公式の朝食付き通常価格を確認・保存できません'
        await prisma.competitorFetchRun.update({where:{id:run.id},data:{status:'failed',finishedAt:new Date(),errorMessage}})
        process.exitCode=1
      }
    }
    if (await live(prisma,a,'jtb')) {
      const result = await fetchCompetitorRatesForHotel(hotelId,[{key:'jtb',async fetch({competitorId,url},dates){
        assert(competitorId===a.id && url===a.url,'対象外の設定')
        const rows = []
        for (const n of days) {
          const stayDate = dates[n]
          const u = new URL(a.url)
          const day = stayDate.replaceAll('-','')
          u.search = new URLSearchParams({backdate:next(stayDate).replaceAll('-',''),checkindate:day,godate:day,
            dateunspecified:'0',staynight:'1',room:'1',roomassign:'m2'})
          const prices = []
          for (let page=1;page<=3;page++) {
            assert(await live(prisma,a,'jtb'),'設定変更')
            if (page>1) u.searchParams.set('page',String(page))
            const html = await agent.getText(u.href)
            const price = jtb(html,a,stayDate)
            if (price) prices.push(price)
            if (!html.includes('&amp;page='+(page+1)+'"')) break
          }
          if (prices.length) rows.push({stayDate,price2P:lowest(prices),price1P:null,price3P:null,soldOut:false})
        }
        assert(rows.length && await live(prisma,a,'jtb'),'対象の素泊まり料金を確認できません')
        return rows
      }}])
      if (result.some(r=>r.status==='failed')) process.exitCode=1
    }
  } finally { await prisma.$disconnect() }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  run().catch(()=>{console.error('競合料金の取得に失敗。取得履歴を確認してください');process.exitCode=1})
}
