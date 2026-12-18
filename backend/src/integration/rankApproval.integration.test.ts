import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import type { Express } from 'express'
import { hashPassword, generateAccessToken } from '../lib/auth.js'
import { todayJst, addUtcDays } from '../lib/date.js'
const suite=process.env.DATABASE_URL?describe:describe.skip
const prefix=`rank-approval-test-${Date.now()}-`, password='local-rank-approval-password'
suite('rank approval: real DB persistence, authorization and atomicity',()=>{
 let db:PrismaClient,app:Express,admin:string,operator:string,lockAdmin:string
 const date=addUtcDays(todayJst(),2).toISOString().slice(0,10)
 const year=Number(date.slice(0,4)),month=Number(date.slice(5,7)),hotelId=prefix+'hotel-a'
 const changes=[{date,roomTypeId:prefix+'room-a1',rank:1},{date,roomTypeId:prefix+'room-a2',rank:2}]
 beforeAll(async()=>{
  app=(await import('../app.js')).app;db=new PrismaClient()
  const hashed=await hashPassword(password)
  for(const code of ['a','b']){
   await db.tenant.create({data:{id:prefix+code,code:prefix+code,name:'Rank QA '+code}})
   await db.hotel.create({data:{id:prefix+'hotel-'+code,tenantId:prefix+code,name:'Rank QA',totalRooms:20}})
   for(const n of [1,2])await db.roomType.create({data:{id:prefix+'room-'+code+n,tenantId:prefix+code,hotelId:prefix+'hotel-'+code,name:'Type '+n,code:'T'+n,capacity:2,count:10}})
  }
  for(const role of ['ADMIN','OPERATOR'] as const){
   const user=await db.user.create({data:{id:prefix+role,email:prefix+role+'@example.test',name:role,password:hashed,role,tenantId:prefix+'a',hotelId}})
   const token=generateAccessToken(user)
   if(role==='ADMIN')admin=token;else operator=token
  }
  const lockTarget=await db.user.create({data:{id:prefix+'ADMINLOCK',email:prefix+'lock@example.test',name:'ADMINLOCK',password:hashed,role:'ADMIN',tenantId:prefix+'a',hotelId}})
  lockAdmin=generateAccessToken(lockTarget)
  for(const rank of [1,2,3])await db.priceRank.create({data:{hotelId,tenantId:prefix+'a',rank,label:'R'+rank,price1P:10000*rank,price2P:15000*rank,isActive:rank!==3}})
 })
 afterAll(async()=>{if(!db)return;await db.auditLog.deleteMany({where:{tenantId:{startsWith:prefix}}});await db.user.deleteMany({where:{id:{startsWith:prefix}}});await db.tenant.deleteMany({where:{id:{startsWith:prefix}}});await db.$disconnect()})
 const post=(extra:Record<string,unknown>={},token=admin)=>request(app).post('/api/v1/pricing/rank-approvals').set('Authorization',`Bearer ${token}`).send({hotelId,year,month,expectedVersion:0,password,changes,...extra})
 const get=(id=hotelId,token=admin)=>request(app).get('/api/v1/pricing/rank-approvals').query({hotelId:id,year,month}).set('Authorization',`Bearer ${token}`)
 it('rejects unauthorized users and cross-tenant room IDs without any partial writes',async()=>{
  expect((await request(app).get('/api/v1/pricing/rank-approvals').query({hotelId,year,month})).status).toBe(401)
  expect((await post({},operator)).status).toBe(403)
  expect((await get(prefix+'hotel-b')).status).toBe(403)
  expect((await post({hotelId:prefix+'hotel-b'})).status).toBe(403)
  expect((await post({password:'incorrect'})).status).toBe(400)
  expect((await post({changes:[changes[0],{...changes[1],roomTypeId:prefix+'room-b1'}]})).status).toBe(400)
  expect((await post({changes:[changes[0],changes[0]]})).status).toBe(400)
  expect((await post({changes:[{...changes[0],rank:3}]})).status).toBe(400)
  expect((await get()).body.data.version).toBe(0)
 })
 it('saves separate room-type ranks as one approval and keeps a password-free audit record',async()=>{
  const res=await post()
  expect(res.status,JSON.stringify(res.body)).toBe(200)
  expect(res.body.data.entries).toHaveLength(2)
  expect(res.body.data.version).toBe(1)
  expect((await get(undefined,operator)).body.data.entries.map((e:{rank:number})=>e.rank)).toEqual([1,2])
  const audit=await db.auditLog.findMany({where:{entity:'RankApprovalMonth',tenantId:prefix+'a'}})
  expect(audit).toHaveLength(1)
  expect(JSON.stringify(audit)).not.toContain(password)
  expect((await post()).status).toBe(409)
 })
 it('allows exactly one concurrent approval and preserves the other room type',async()=>{
  const results=await Promise.all([post({expectedVersion:1,changes:[{...changes[0],rank:2}]}),post({expectedVersion:1,changes:[{...changes[1],rank:1}]})])
  expect(results.map(r=>r.status).sort()).toEqual([200,409])
  const state=(await get()).body.data
  expect(state.version).toBe(2);expect(state.entries).toHaveLength(2)
  expect(await db.auditLog.count({where:{entity:'RankApprovalMonth',tenantId:prefix+'a'}})).toBe(2)
 })
 it('persists rank 80 and reads it back without changing the other room type',async()=>{
  await db.priceRank.create({data:{hotelId,tenantId:prefix+'a',rank:80,label:'R80',price1P:80000,price2P:100000,isActive:true}})
  const before=(await get()).body.data
  const res=await post({expectedVersion:before.version,changes:[{...changes[0],rank:80}]})
  expect(res.status,JSON.stringify(res.body)).toBe(200)
  const state=(await get()).body.data
  expect(state.entries.find((e:{roomTypeId:string})=>e.roomTypeId===changes[0].roomTypeId).rank).toBe(80)
  expect(state.entries.find((e:{roomTypeId:string})=>e.roomTypeId===changes[1].roomTypeId)).toEqual(before.entries.find((e:{roomTypeId:string})=>e.roomTypeId===changes[1].roomTypeId))
 })

 it('reads the previous JST day from persisted approval audit snapshots',async()=>{
  const logs=await db.auditLog.findMany({where:{tenantId:prefix+'a',entity:'RankApprovalMonth'},orderBy:{createdAt:'asc'}})
  const yesterday=new Date(`${todayJst().toISOString().slice(0,10)}T00:00:00+09:00`)
  yesterday.setMilliseconds(-1)
  await db.auditLog.update({where:{id:logs[0].id},data:{createdAt:yesterday}})
  const state=(await get()).body.data
  expect(state.previousDay.entries.map((e:{rank:number})=>e.rank)).toEqual([1,2])
  expect(state.entries.find((e:{roomTypeId:string})=>e.roomTypeId===changes[0].roomTypeId).rank).toBe(80)
 })

 it('locks the account after five wrong confirmation passwords',async()=>{
  for(let i=0;i<5;i++)expect((await post({password:'incorrect'},lockAdmin)).status).toBe(400)
  const locked=await db.user.findUniqueOrThrow({where:{id:prefix+'ADMINLOCK'},select:{lockedUntil:true}})
  expect(locked.lockedUntil).not.toBeNull()
  expect((await post({password:'incorrect'},lockAdmin)).status).toBe(429)
 })

 it('validates KEEP and preserves rank while recording the new actor and decision',async()=>{
  const before=(await get()).body.data
  expect((await post({expectedVersion:before.version,changes:[{...changes[0],keep:true,rank:1}]})).status).toBe(400)
  expect((await get()).body.data.version).toBe(before.version)
  const kept=await post({expectedVersion:before.version,changes:[{...changes[0],keep:true,rank:80}]})
  expect(kept.status).toBe(200)
  expect(kept.body.data.entries.find((e:{roomTypeId:string})=>e.roomTypeId===changes[0].roomTypeId)).toMatchObject({rank:80,previousRank:80,decision:'KEEP',approvedBy:'ADMIN'})
 })

})
