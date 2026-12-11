// This script is copied to backend/ for workspace dependency resolution.
import { PrismaClient } from '@prisma/client'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { runAgent } from '../pc-agent/src/run.mjs'
import { createApi } from '../pc-agent/src/api.mjs'
import { createOutbox } from '../pc-agent/src/outbox.mjs'
import { getPricingCalendarService } from './dist/services/pricingService.js'
import { app } from './dist/app.js'
import { readFile } from 'node:fs/promises'

assert.equal(process.env.DATABASE_URL,'postgresql://smoke@127.0.0.1:55479/postgres?schema=public')
const workDir = process.env.CODEBUILD_SRC_DIR_CSV
assert.ok(workDir)
const db = new PrismaClient()
const server = app.listen(0,'127.0.0.1')
await once(server,'listening')
try {
  const hotelId = 'staging-synthetic-only', tenantId = 'smoke-only'
  await db.tenant.create({data:{id:tenantId,code:tenantId,name:'合成データ専用'}})
  await db.hotel.create({data:{id:hotelId,tenantId,name:'検証ホテル',totalRooms:50,scRateGroupCode:'BASE'}})
  const key = 'rsk_' + randomBytes(32).toString('base64url')
  await db.integrationKey.create({data:{tenantId,hotelId,name:'smoke',keyHash:createHash('sha256').update(key).digest('hex'),keyPrefix:key.slice(0,12)}})
  const api = createApi({baseUrl:'http://127.0.0.1:'+server.address().port,key,retries:0})
  const fields = ['reservationCode','bookedDate','checkInDate','nights','rooms','guests','revenue']
  const result = await runAgent({expectedHotelId:hotelId,workDir,stateDir:'/tmp/agent-state',businessDate:{type:'none'},
    reservationSnapshots:true,maxSourceAgeHours:24,outboxMaxDays:1,afterSend:'keep',datasets:[
      {kind:'reservations',file:'reservations.csv',columns:Object.fromEntries(fields.map(f=>[f,f])),window:{pastDays:7,futureDays:45}},
      {kind:'site-controller-rates',file:'tl.csv',rateGroupCode:'BASE',columns:{date:'date',rankCode:'rankCode'}}
    ]},{api,logger:console,outbox:createOutbox('/tmp/agent-state/outbox',key)})
  assert.equal(result.code,0)
  const date=(await readFile(workDir+'/tl.csv','utf8')).trim().split('\n')[1].split(',')[0]
  const calendar=await getPricingCalendarService(hotelId,Number(date.slice(0,4)),Number(date.slice(5,7)))
  const day=calendar.calendar.find(d=>d.date===date)
  const values=[day.onHandRooms,day.onHandGuests,day.currentRevenue,day.currentScRankCode]
  assert.deepEqual(values,[4,8,40000,'TL-A17'])
  console.log('STAGING_CSV_VERIFIED',JSON.stringify({hotelId,date,values}))
} finally {
  server.close()
  await db.$disconnect()
}
