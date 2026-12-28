// Run from the backend directory with an operator-owned, facility-specific JSON file.
// Only explicitly identified, no-meal plans. Missing prices never imply sellout.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function readOffers(html, number, title, date, adults, parse, meal = "食事なし") {
  assert(meal==="食事なし"||meal==="朝のみ")
  const heading = html.match(/<title>([^<]+)/i)?.[1] ?? ''
  assert(heading.includes(title), '施設名不一致')
  assert((meal==="朝のみ"?/<option value="1" selected[^>]*>朝のみ/:/<option value="0" selected[^>]*>食事なし/).test(html), '食事条件不一致')
  const offers = []
  for (const block of html.split('p-planCassette__header p-searchResultItem__header').slice(1)) {
    if (!block.includes('p-mealType__value">'+meal+'</dd>')) continue
    if (meal==="朝のみ") {
      const label=block.match(/<p class="p-searchResultItem__catchPhrase">([^<]+)<\/p>/)?.[1]
      if (label?.normalize('NFKC').replace(/\s/g,'')!=='スタンダード(朝食付)') continue
    }
    for (const part of block.split('<tr class="js-searchYadoRoomPlanCd').slice(1)) {
      const row = '<tr class="js-searchYadoRoomPlanCd' + part.split('</tbody>')[0] + '</tbody>'
      const href = row.match(/class="p-searchResultItem__planName jsc-planDetailLink"[^>]*href="([^"]+)"/)?.[1]
      if (!href || !row.includes('p-searchResultItem__totalCell')) continue
      const q = new URL(href.replaceAll('&amp;', '&'), 'https://www.jalan.net').searchParams
      const stay = ['stayYear','stayMonth','stayDay'].map(k => q.get(k)).join('-')
      if (stay !== date || q.get('yadNo') !== String(number) || q.get('adultNum') !== String(adults)
        || q.get('roomCount') !== '1' || q.get('stayCount') !== '1') continue
      for (const p of parse(row)) if (Number.isSafeInteger(p.total) && p.total > 0) offers.push(p.total)
    }
  }
  return offers.length ? Math.min(...offers) : null
}

async function run() {
  const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  const { hotelId, tenantId, targets } = cfg
  assert(hotelId && tenantId && Object.keys(targets).length <= 5)
  const lib = file => import(pathToFileURL(resolve('dist',file+'.js')).href)
  const { prisma } = await lib('lib/prisma')
  const base = 'services/competitorRates/'
  const { fetchCompetitorRatesForHotel } = await lib(base+'fetchService')
  const { PoliteFetcher } = await lib(base+'crawler/politeFetcher')
  const { jalanPlanUrl, parseJalanPlans } = await lib(base+'crawler/sites/jalan')
  const agent = new PoliteFetcher({ userAgent: 'Revest-RevenueBot/1.0 (+https://revenewstream.com/)', minIntervalMs: 6000, jitterRatio: 0.25 })
  const scope = {hotelId,tenantId,isActive:true,hotel:{isActive:true,tenantId,tenant:{isActive:true}}}
  try {
    await prisma.hotel.findFirstOrThrow({where:{id:hotelId,tenantId,isActive:true,tenant:{isActive:true}},select:{id:true}})
    const live = async (id,url) => {
      const c = await prisma.competitor.findFirst({where:{...scope,id},select:{otaUrls:true}})
      return c?.otaUrls?.jalan === url
    }
    const source = {
      key:'jalan',
      async fetch({competitorId:id,url},dates) {
        const target = Object.hasOwn(targets,id) && targets[id]
        assert(target && target.title && Number.isSafeInteger(target.number) && url === 'https://www.jalan.net/yad'+target.number+'/', '取得先要確認')
        const rows = []
        for (const index of cfg.days) {
          assert(Number.isInteger(index) && index >= 0 && index < dates.length)
          const stayDate = dates[index]
          if (!await live(id,url)) throw new Error('設定変更')
          const html = await agent.getText(jalanPlanUrl(String(target.number), stayDate, 2)+'&mealType=0')
          const price2P = readOffers(html, target.number, target.title, stayDate, 2, parseJalanPlans)
          if (price2P !== null) rows.push({stayDate,price1P:null,price2P,price3P:null,soldOut:false})
        }
        if (!rows.length) throw new Error('条件に合う素泊まり料金を確認できません')
        if (!await live(id,url)) throw new Error('設定変更')
        return rows
      },
    }
    assert(Array.isArray(cfg.days) && cfg.days.length <= 12 && new Set(cfg.days).size === cfg.days.length)
    const result = await fetchCompetitorRatesForHotel(hotelId,[source])
    console.log(JSON.stringify(result.map(({status,observations})=>({status,observations}))))
    if (result.some(r=>r.status==='failed')) process.exitCode=1
  } finally { await prisma.$disconnect() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(()=>{console.error('競合料金の取得に失敗。取得履歴を確認してください');process.exitCode=1})
}
