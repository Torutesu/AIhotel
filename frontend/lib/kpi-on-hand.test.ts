import { describe, it, expect } from "vitest"
import { monthlyOnHand } from "./kpi-on-hand"
import type { PricingCalendar } from "@/lib/api/types"
const month = (): PricingCalendar => ({hotelId:"test",year:2026,month:2,totalRooms:100,calendar:Array.from({length:28},(_,i)=>({date:`2026-02-${String(i+1).padStart(2,"0")}`,onHandRooms:50,currentRevenue:500000}))} as PricingCalendar)
describe("monthly on-hand completeness",()=>{
 it("予約人数が全日揃えば人数・DOR・客単価を返し、欠けた日は推測しない",()=>{const m=month();m.calendar.forEach(d=>d.onHandGuests=100);expect(monthlyOnHand(m)).toMatchObject({guests:2800,dor:2,guestUnitPrice:5000});m.calendar[0].onHandGuests=null;expect(monthlyOnHand(m).guests).toBeNull()})

 it("uses actual+booked nights with full-month capacity",()=>{expect(monthlyOnHand(month())).toMatchObject({roomRevenue:14000000,soldRooms:1400,adr:10000,occupancyRate:0.5,revPar:5000,guests:null})})
 it("does not treat missing reservation revenue as zero",()=>{const m=month();m.calendar[15].currentRevenue=null;expect(monthlyOnHand(m)).toMatchObject({roomRevenue:null,adr:null,soldRooms:1400,occupancyRate:0.5})})
 it("rejects an incomplete month and preserves genuine zero",()=>{const m=month();m.calendar.pop();expect(monthlyOnHand(m).soldRooms).toBeNull(); const zero=month();zero.calendar.forEach(d=>{d.onHandRooms=0;d.currentRevenue=0});expect(monthlyOnHand(zero)).toMatchObject({soldRooms:0,roomRevenue:0,adr:null,occupancyRate:0})})
 it("室料の分かる予約の室数だけをADRの分母に使う",()=>{const m=month();m.calendar.forEach(d=>{d.onHandRooms=50;d.currentRevenue=500000;d.currentRevenueRooms=40});expect(monthlyOnHand(m).adr).toBe(12500)})
 it("予約の無い日は売上0として月次室料に入れる",()=>{const m=month();m.calendar[0].onHandRooms=0;m.calendar[0].currentRevenue=null;m.calendar[0].currentRevenueRooms=0;expect(monthlyOnHand(m).roomRevenue).toBe(13500000)})
})
