import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'

// アラートの自動生成（#83）の統合テスト。サービスを実DBに対して直接呼ぶ。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス atest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'atest-tenant'
const HOTEL = 'atest-hotel'
const HOTEL_RACE = 'atest-hotel-race'

describeIntegration('アラートの自動生成（#83）', () => {
  let prisma: PrismaClient
  let evaluateAlertsService: typeof import('../services/alertRulesService.js').evaluateAlertsService
  const today = todayJst()
  const year = today.getUTCFullYear()
  const month = today.getUTCMonth() + 1
  const months = [{ year, month }]

  beforeAll(async () => {
    ;({ evaluateAlertsService } = await import('../services/alertRulesService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: 'アラートテストテナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: 'アラートテストホテル', totalRooms: 100 },
    })
    // 手動（ruleKey なし）のアラートは自動判定の対象外であることも確かめる
    await prisma.alert.create({
      data: { tenantId: TENANT, hotelId: HOTEL, severity: 'YELLOW', level: 3, title: '手動のアラート', message: '手動' },
    })
    await prisma.monthlyBudget.create({
      data: { tenantId: TENANT, hotelId: HOTEL, year, month, budgetRevenue: 10_000_000 },
    })
    await prisma.monthlyLandingSimulation.create({
      data: { tenantId: TENANT, hotelId: HOTEL, year, month, projectedRevenue: 8_000_000 },
    })
    await prisma.aiPriceRecommendation.create({
      data: { tenantId: TENANT, hotelId: HOTEL, date: addUtcDays(today, 3), demandLevel: 'A' },
    })
    await prisma.hotel.create({
      data: { id: HOTEL_RACE, tenantId: TENANT, name: 'アラート同時実行ホテル', totalRooms: 100 },
    })
    await prisma.monthlyBudget.create({
      data: { tenantId: TENANT, hotelId: HOTEL_RACE, year, month, budgetRevenue: 10_000_000 },
    })
    await prisma.monthlyLandingSimulation.create({
      data: { tenantId: TENANT, hotelId: HOTEL_RACE, year, month, projectedRevenue: 8_000_000 },
    })
    await prisma.aiPriceRecommendation.create({
      data: { tenantId: TENANT, hotelId: HOTEL_RACE, date: addUtcDays(today, 3), demandLevel: 'A' },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  const activeSystemAlerts = (hotelId = HOTEL) =>
    prisma.alert.findMany({
      where: { hotelId, ruleKey: { not: null }, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      orderBy: { ruleKey: 'asc' },
    })

  it('同時実行しても同じ自動アラートを重複して作らない', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => evaluateAlertsService(HOTEL_RACE, months, today)))
    expect(results.reduce((sum, result) => sum + result.created, 0)).toBe(2)
    const alerts = await activeSystemAlerts(HOTEL_RACE)
    expect(alerts).toHaveLength(2)
    expect(new Set(alerts.map((a) => a.ruleKey)).size).toBe(2)
  })

  it('条件を満たすとアラートを作り、2回実行しても重複しない', async () => {
    expect(await evaluateAlertsService(HOTEL, months, today)).toEqual({ created: 2, updated: 0, resolved: 0 })
    expect(await evaluateAlertsService(HOTEL, months, today)).toEqual({ created: 0, updated: 0, resolved: 0 })

    const alerts = await activeSystemAlerts()
    expect(alerts.map((a) => [a.ruleKey?.split(':')[0], a.level])).toEqual([
      ['HIGH_DEMAND', 4],
      ['LANDING_BELOW_BUDGET', 5],
    ])
  })

  it('確認済みにしたアラートは、内容が変わっても OPEN に戻さない', async () => {
    const landing = (await activeSystemAlerts()).find((a) => a.ruleKey?.startsWith('LANDING'))!
    await prisma.alert.update({ where: { id: landing.id }, data: { status: 'ACKNOWLEDGED' } })
    // 予算比 92% に改善 → Level 4 に下がる
    await prisma.monthlyLandingSimulation.updateMany({
      where: { hotelId: HOTEL },
      data: { projectedRevenue: 9_200_000 },
    })

    expect(await evaluateAlertsService(HOTEL, months, today)).toEqual({ created: 0, updated: 1, resolved: 0 })
    const after = await prisma.alert.findUniqueOrThrow({ where: { id: landing.id } })
    expect(after.status).toBe('ACKNOWLEDGED')
    expect(after.level).toBe(4)
  })

  it('条件が消えたら自動で解決し、手動のアラートには触れない', async () => {
    await prisma.monthlyLandingSimulation.updateMany({
      where: { hotelId: HOTEL },
      data: { projectedRevenue: 10_500_000 },
    })
    await prisma.aiPriceRecommendation.updateMany({ where: { hotelId: HOTEL }, data: { demandLevel: 'C' } })

    expect(await evaluateAlertsService(HOTEL, months, today)).toEqual({ created: 0, updated: 0, resolved: 2 })
    expect(await activeSystemAlerts()).toHaveLength(0)

    const manual = await prisma.alert.findFirstOrThrow({ where: { hotelId: HOTEL, ruleKey: null } })
    expect(manual.status).toBe('OPEN')
  })

  it('終わった月（今月より前）の着地アラートは解決する。評価の対象外の先の月と、ほかの ruleKey には触れない', async () => {
    const monthKey = (offset: number) => {
      const d = new Date(Date.UTC(year, month - 1 + offset, 1))
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    }
    const base = { tenantId: TENANT, hotelId: HOTEL, severity: 'YELLOW' as const, level: 4, message: 'm', linkTab: 'pricing' }
    const lastMonth = await prisma.alert.create({ data: { ...base, title: '前月', ruleKey: `LANDING_BELOW_BUDGET:${monthKey(-1)}` } })
    const farMonth = await prisma.alert.create({ data: { ...base, title: '半年先', ruleKey: `LANDING_BELOW_BUDGET:${monthKey(6)}` } })
    const demo = await prisma.alert.create({ data: { ...base, title: 'デモ', ruleKey: `DEMO_WEEKDAY_PACE:${monthKey(-1)}` } })

    expect(await evaluateAlertsService(HOTEL, months, today)).toEqual({ created: 0, updated: 0, resolved: 1 })
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: lastMonth.id } })).status).toBe('RESOLVED')
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: farMonth.id } })).status).toBe('OPEN')
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: demo.id } })).status).toBe('OPEN')
  })
  it('タイプ別の需要アラートを保存し、再計算でも確認済みを維持する', async () => {
    for (const n of [1,2]) await prisma.roomType.create({data:{id:`${HOTEL}-r${n}`,tenantId:TENANT,hotelId:HOTEL,name:`Type ${n}`,code:`T${n}`,capacity:2,count:50}})
    const daily=await prisma.dailyData.create({data:{tenantId:TENANT,hotelId:HOTEL,date:addUtcDays(today,-1)}})
    for (const n of [1,2]) await prisma.dailyRoomData.create({data:{tenantId:TENANT,dailyDataId:daily.id,roomTypeId:`${HOTEL}-r${n}`,soldRooms:n===1?40:10,revenue:n===1?400000:100000}})
    // 室料が分からない日の販売室数まで ADR の分母に入れると、r1 だけ単価が低く見える
    const revenueMissingDaily=await prisma.dailyData.create({data:{tenantId:TENANT,hotelId:HOTEL,date:addUtcDays(today,-2)}})
    await prisma.dailyRoomData.create({data:{tenantId:TENANT,dailyDataId:revenueMissingDaily.id,roomTypeId:`${HOTEL}-r1`,soldRooms:40,revenue:null}})
    await prisma.aiPriceRecommendation.updateMany({where:{hotelId:HOTEL},data:{predictedOccupancy:0.7,predictedAdr:10000,demandLevel:'C'}})
    await evaluateAlertsService(HOTEL,months,today)
    const scoped=await prisma.alert.findMany({where:{hotelId:HOTEL,roomTypeId:{not:null},status:{not:'RESOLVED'}}})
    expect(scoped.map(a=>a.roomTypeId)).toEqual([`${HOTEL}-r1`])
    const { getPricingCalendarService } = await import('../services/pricingService.js')
    const target=addUtcDays(today,3), y=target.getUTCFullYear(), m=target.getUTCMonth()+1
    const date=target.toISOString().slice(0,10)
    const calendars=await Promise.all([undefined,`${HOTEL}-r1`,`${HOTEL}-r2`].map(type=>getPricingCalendarService(HOTEL,y,m,type)))
    expect(calendars.map(c=>c.calendar.find(d=>d.date===date)?.demandLevel)).toEqual(['A','A','E'])
    // どちらのタイプも室料の分かる行では ADR 10,000 なので、予測 ADR は全体と同じまま
    expect(calendars.map(c=>c.calendar.find(d=>d.date===date)?.predictedAdr)).toEqual([10_000,10_000,10_000])
    await expect(getPricingCalendarService(HOTEL,y,m,'foreign-type')).rejects.toThrow('部屋タイプ')
    await prisma.alert.update({where:{id:scoped[0].id},data:{status:'ACKNOWLEDGED'}})
    await evaluateAlertsService(HOTEL,months,today)
    expect((await prisma.alert.findUniqueOrThrow({where:{id:scoped[0].id}})).status).toBe('ACKNOWLEDGED')
    await prisma.aiPriceRecommendation.updateMany({where:{hotelId:HOTEL},data:{predictedOccupancy:0.2}})
    await evaluateAlertsService(HOTEL,months,today)
    expect((await prisma.alert.findUniqueOrThrow({where:{id:scoped[0].id}})).status).toBe('RESOLVED')
  })

  it('タイプ別の需要アラートはカレンダーと同じく販売停止後の室数で頭打ちにする', async () => {
    // r1 は50室・構成比80%なので、ホテル全体の予測70%では56室の配分になる。
    // 10室停止なら販売可能な40室で頭打ちになり、稼働率は80%（需要Aではない）
    const target = addUtcDays(today, 3)
    await prisma.roomClosure.create({
      data: { tenantId: TENANT, hotelId: HOTEL, roomTypeId: `${HOTEL}-r1`, startDate: target, endDate: target, rooms: 10 },
    })
    await prisma.aiPriceRecommendation.updateMany({ where: { hotelId: HOTEL }, data: { predictedOccupancy: 0.7, predictedAdr: 10_000 } })

    await evaluateAlertsService(HOTEL, months, today)
    const activeScoped = await prisma.alert.findMany({
      where: { hotelId: HOTEL, roomTypeId: `${HOTEL}-r1`, status: { not: 'RESOLVED' } },
    })
    expect(activeScoped).toHaveLength(0)

    const { getPricingCalendarService } = await import('../services/pricingService.js')
    const calendar = await getPricingCalendarService(HOTEL, target.getUTCFullYear(), target.getUTCMonth() + 1, `${HOTEL}-r1`)
    const day = calendar.calendar.find((d) => d.date === target.toISOString().slice(0, 10))
    expect(day).toMatchObject({ predictedOccupancy: 0.8, demandLevel: 'C' })
  })

})
