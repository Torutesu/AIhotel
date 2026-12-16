import { describe, it, expect } from 'vitest'
import { bookingBalance, type BookingLedgerRow } from '@hotel-revenue-system/shared/pricing'
import { bookingComparisonQuerySchema, updateHotelSettingsSchema } from '../lib/validators.js'
const row: BookingLedgerRow = {bookedDate:'2026-09-01',checkInDate:'2026-11-30',nights:3,rooms:2,revenue:60000,guests:4,cancelledDate:'2026-10-15'}
describe('reservation balances at a past booking date',()=>{
 it('includes bookings before cancellation and prorates across months',()=>{
  const b=bookingBalance([row],2026,12,'2026-10-01',100)
  expect(b.roomNights).toBe(4);expect(b.revenue).toBe(40000);expect(b.adr).toBe(10000);expect(b.guests).toBe(8)
  expect(bookingBalance([row],2026,12,'2026-10-15',100).roomNights).toBe(0)
  expect(bookingBalance([row],2026,12,'2026-08-31',100).roomNights).toBe(0)
 })
 it('does not invent missing prices or guests',()=>{
  const b=bookingBalance([{...row,revenue:null,guests:null}],2026,12,'2026-10-01',100)
  expect(b.revenue).toBeNull();expect(b.adr).toBeNull();expect(b.guests).toBeNull();expect(b.roomNights).toBe(4)
 })
 it('uses priced room nights only for ADR when some reservations lack prices',()=>{
  const missing={...row,revenue:null,rooms:1}
  const b=bookingBalance([row,missing],2026,12,'2026-10-01',100)
  expect(b.roomNights).toBe(6)
  expect(b.revenue).toBe(40000)
  expect(b.adr).toBe(10000)
  expect(b.revPar).toBeNull()
 })
 it('divides occupancy and RevPAR by sellable room nights when given (P1-10)',()=>{
  const all=bookingBalance([row],2026,12,'2026-10-01',100)
  const sellable=bookingBalance([row],2026,12,'2026-10-01',100,2000)
  expect(sellable.occupancy!).toBeGreaterThan(all.occupancy!)
  expect(sellable.revPar).toBe(20)
 })
 it('rejects future and impossible comparison dates',()=>{
  for(const baseDate of ['2099-01-01','2026-02-30','2000-01-01'])expect(bookingComparisonQuerySchema.safeParse({hotelId:'h',year:2026,month:12,baseDate}).success).toBe(false)
 })
 it('validates every fiscal starting month',()=>{
  for(let m=1;m<=12;m++)expect(updateHotelSettingsSchema.safeParse({fiscalYearStartMonth:m}).success).toBe(true)
  for(const m of [0,13,1.5])expect(updateHotelSettingsSchema.safeParse({fiscalYearStartMonth:m}).success).toBe(false)
 })
})
