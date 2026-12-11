import { getPricingCalendarService } from '../services/pricingService.js'
import { it, expect } from 'vitest'
import { PrismaClient } from '@prisma/client'
import ExcelJS from 'exceljs'
import { randomUUID } from 'node:crypto'
import { todayJst, addUtcDays } from '../lib/date.js'
import { getExternalFactorsService } from '../services/externalSignals/factorsService.js'
import { getMonthlyReportService, getPeriodReportService } from '../services/reportsService.js'

it.skipIf(!process.env.DATABASE_URL)('実績なしと売上ゼロを分け、Excel比率と7日間の気象を確認する', async () => {
  const db = new PrismaClient()
  const id = randomUUID()
  const scope = { tenantId: id, hotelId: id }
  await db.tenant.create({ data: { id, name: id, code: id } })
  try {
    await db.hotel.create({ data: { id, tenantId: id, name: '集計テスト', totalRooms: 10 } })
    const date = todayJst()
    const y = date.getUTCFullYear(), m = date.getUTCMonth() + 1
    await db.monthlyBudget.create({ data: { ...scope, year: y, month: m, budgetRooms: 50, budgetRevenue: 50000, lastYearRevenue: 40000 } })
    const csv = async () => (await getMonthlyReportService(id, y, m, 'csv')).buffer.toString().split('\r\n')[2].split(',')
    expect((await csv()).slice(1)).toEqual(['','','','','','','50000','','40000','','0'])
    await db.dailyData.create({ data: { ...scope, date, soldRooms: 5, occupancy: 0.5, totalRevenue: 0, guests: 8 } })
    expect((await csv())[1]).toBe('0')
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load((await getMonthlyReportService(id,y,m,'excel')).buffer as unknown as ArrayBuffer)
    const sheet = workbook.worksheets[0]
    expect(sheet.getCell('B19').value).toBe(-5000)
    expect(Number(sheet.getCell('B18').value) - 5000).toBe(sheet.getCell('B17').value)
    for (const [name, price2P, age] of [['A', 22000, 0], ['B', null, 0], ['C', 45000, 3], ['D', 33000, -1]] as const) {
      const competitor = await db.competitor.create({ data: { ...scope, name } })
      await db.competitorPriceData.create({ data: { tenantId: id, competitorId: competitor.id, date, price1P: 10000, price2P, dataSource: 'manual', observedAt: addUtcDays(new Date(), -age) } })
    }
    await db.hotel.update({ where: { id }, data: { hotelType: 'RESORT' } })
    const target = async () => (await getPricingCalendarService(id, y, m)).calendar[date.getUTCDate()-1]
    expect(await target()).toMatchObject({ competitorMedianPrice: 22000, competitorPeople: 2, competitorSampleCount: 1 })
    await db.pricingStrategyConfig.create({ data: { ...scope, competitorOccupancy: 1 } })
    expect(await target()).toMatchObject({ competitorMedianPrice: 10000, competitorPeople: 1, competitorSampleCount: 2 })
    expect(sheet.getCell('B8').value).toBe(0.5)
    expect(sheet.getCell('B8').numFmt).toBe('0.0%')
    expect(sheet.getCell('B12').value).toBe(0)
    expect(sheet.getCell('B12').numFmt).toBe('0.0%')
    expect(workbook.worksheets[1].getCell(date.getUTCDate()+1,5).value).toBe(0.5)
    for (const format of ['excel','pdf','csv'] as const) {
      const result = await getPeriodReportService(id,y,m,3,format)
      expect(result.buffer.length).toBeGreaterThan(100)
    }
    await db.weatherForecast.createMany({ data: Array.from({ length: 8 }, (_,i) => ({
      ...scope, date: addUtcDays(date,i), areaCode: '474000', weatherCode: '100', reportedAt: new Date(),
    })) })
    const factors = await getExternalFactorsService(id)
    expect(JSON.stringify(factors)).toContain('未取得')
    expect(JSON.stringify(factors)).toContain('今後7日の天気')
    await db.weatherForecast.updateMany({ where: scope, data: { reportedAt: addUtcDays(date,-2) } })
    expect((await getExternalFactorsService(id)).weatherAttribution).toBeNull()
  } finally {
    await db.tenant.delete({ where: { id } })
    await db.$disconnect()
  }
})
