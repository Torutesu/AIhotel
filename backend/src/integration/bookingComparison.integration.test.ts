import {beforeAll,afterAll,describe,it,expect} from 'vitest'
import request from 'supertest'
import {PrismaClient} from '@prisma/client'
import type {Express} from 'express'
import {hashPassword,generateAccessToken} from '../lib/auth.js'
import {todayJst,addUtcDays} from '../lib/date.js'
const suite=process.env.DATABASE_URL?describe:describe.skip
suite('past booking comparison and hotel fiscal year',()=>{
 const prefix=`booking-qa-${Date.now()}-`,hotelId=prefix+'hotel',today=todayJst(),year=today.getUTCFullYear(),month=today.getUTCMonth()+1
 let db:PrismaClient,app:Express,token:string
 beforeAll(async()=>{
  app=(await import('../app.js')).app;db=new PrismaClient()
  await db.tenant.create({data:{id:prefix,code:prefix,name:'QA'}})
  await db.hotel.create({data:{id:hotelId,tenantId:prefix,name:'QA',totalRooms:10}})
  await db.hotel.create({data:{id:prefix+'empty',tenantId:prefix,name:'Empty',totalRooms:10}})
  await db.tenant.create({data:{id:prefix+'other',code:prefix+'other',name:'Other'}})
  await db.hotel.create({data:{id:prefix+'other-hotel',tenantId:prefix+'other',name:'Other',totalRooms:10}})
  const user=await db.user.create({data:{email:prefix+'@example.test',name:'QA',password:await hashPassword('qa-local-only'),role:'ADMIN',tenantId:prefix,hotelId:null}});token=generateAccessToken(user)
  await db.reservation.create({data:{tenantId:prefix,hotelId,bookedDate:addUtcDays(today,-100),checkInDate:today,nights:1,rooms:2,guests:4,revenue:40000,cancelledDate:addUtcDays(today,-5)}})
 })
 afterAll(async()=>{if(!db)return;await db.auditLog.deleteMany({where:{tenantId:{startsWith:prefix}}});await db.user.deleteMany({where:{tenantId:prefix}});await db.tenant.deleteMany({where:{id:{startsWith:prefix}}});await db.$disconnect()})
 const get=(id=hotelId)=>request(app).get('/api/v1/dashboard/bookings/comparison').set('Authorization',`Bearer ${token}`).query({hotelId:id,year,month,baseDate:addUtcDays(today,-30).toISOString().slice(0,10)})
 it('reconstructs cancellations, rejects cross-tenant reads and returns missing rather than zero',async()=>{
  const r=await get();expect(r.status,JSON.stringify(r.body)).toBe(200);expect(r.body.data.before.roomNights).toBe(2);expect(r.body.data.current.roomNights).toBe(0)
  expect((await get(prefix+'other-hotel')).status).toBe(403)
  expect((await get(prefix+'empty')).body.data.before).toBeNull()
  expect((await request(app).get('/api/v1/dashboard/bookings/comparison')).status).toBe(401)
 })
 it('persists fiscal start and rejects invalid months',async()=>{
  for (const [m,revenue] of [[1,10000],[4,30000]]) await db.dailyData.create({data:{hotelId,tenantId:prefix,date:new Date(Date.UTC(year,m-1,1)),totalRevenue:revenue,soldRooms:1,adr:revenue,occupancy:0.1}})
  const url='/api/v1/settings/hotel/'+hotelId
  const r=await request(app).put(url).set('Authorization',`Bearer ${token}`).send({fiscalYearStartMonth:1});expect(r.status,JSON.stringify(r.body)).toBe(200)
  expect((await db.hotel.findUniqueOrThrow({where:{id:hotelId}})).fiscalYearStartMonth).toBe(1)
  const k=await request(app).get('/api/v1/dashboard/kpi').set('Authorization',`Bearer ${token}`).query({hotelId,year,month});expect(k.status,JSON.stringify(k.body)).toBe(200);expect(k.body.data.comparison.fiscalYearLabel).toContain('1月〜');expect(k.body.data.comparison.actualSummary.fiscalYear.roomRevenue).toBe(month>=4?40000:10000)
  expect((await request(app).put(url).set('Authorization',`Bearer ${token}`).send({fiscalYearStartMonth:13})).status).toBe(400)
 })
})
