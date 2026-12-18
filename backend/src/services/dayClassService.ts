import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { addUtcDays, todayJst } from '../lib/date.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import type { DayClassesQuery, SetDayClassInput } from '../lib/validators.js'
import type { DayClassOverrides, DayClassValue } from './forecast/specialDays.js'
import { toDate } from './imports/importKit.js'

// 日の区分の手動指定（休前日・休日・平日）。
// 既定は曜日（Hotel.weekendDays）と祝日・特日から自動で決める（services/forecast/specialDays.ts）。
// 地域の行事・飛び石連休・学校の休みなど自動では分からない日だけ、設定タブのカレンダーで日付ごとに上書きする。
// 日のタイプの区分・連休の並び（dayTypeService）・予測の週末補正（ruleBasedForecaster）・料金カレンダーの表示に効く。
// 予測は次の日次バッチ（または予測の再計算）から変わる。

const iso = (d: Date) => d.toISOString().slice(0, 10)

/** 予測・カレンダー用: 期間（両端を含む）の指定を読む */
export async function loadDayClassOverrides(
  hotelId: string,
  from: Date,
  to: Date,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<DayClassOverrides> {
  const rows = await db.dayClassOverride.findMany({
    where: { hotelId, date: { gte: from, lte: to } },
    select: { date: true, dayClass: true },
  })
  return new Map(rows.map((r) => [r.date.getTime(), r.dayClass as DayClassValue]))
}

/**
 * 週末補正に使う「需要の高い泊」の判定。泊の需要は翌日が休みかどうかで決まるので、翌日の指定も見る。
 * - その泊が平日の指定 → 週末扱いしない
 * - その泊が休前日の指定、または翌日が休日の指定 → 週末扱い（料金カレンダーの「祝前日」と揃える）
 * - それ以外（その泊が休日の指定を含む）→ 週末の曜日（Hotel.weekendDays）。土曜を休日にしても土曜泊の補正は残る
 * overrides は判定する期間の翌日まで読んでおくこと
 */
export function weekendPredicate(weekendDays: readonly number[], overrides: DayClassOverrides): (date: Date) => boolean {
  return (date) => {
    const own = overrides.get(date.getTime())
    if (own === 'WEEKDAY') return false
    if (own === 'HOLIDAY_EVE') return true
    if (overrides.get(addUtcDays(date, 1).getTime()) === 'HOLIDAY') return true
    return weekendDays.includes(date.getUTCDay())
  }
}

function toView(r: { id: string; hotelId: string; date: Date; dayClass: string; note: string | null; updatedAt: Date }) {
  return { id: r.id, hotelId: r.hotelId, date: iso(r.date), dayClass: r.dayClass as DayClassValue, note: r.note, updatedAt: r.updatedAt }
}

/** 一覧（既定は今日の30日前から1年先まで） */
export async function listDayClassesService(q: DayClassesQuery) {
  const from = q.from ? toDate(q.from) : addUtcDays(todayJst(), -30)
  const to = q.to ? toDate(q.to) : addUtcDays(todayJst(), 400)
  const rows = await prisma.dayClassOverride.findMany({
    where: { hotelId: q.hotelId, date: { gte: from, lte: to } },
    orderBy: { date: 'asc' },
  })
  return rows.map(toView)
}

async function lockDayClass(tx: Prisma.TransactionClient, hotelId: string, date: Date): Promise<void> {
  const key = `${hotelId}:${iso(date)}`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('day-class-write'), hashtext(${key}))`
}

/**
 * 1日の区分を指定する。dayClass が null なら指定を外して自動の判定に戻す。
 * 戻り値の before / after は監査ログ用（無ければ null）
 */
export async function setDayClassService(input: SetDayClassInput) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true }, select: { tenantId: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const date = toDate(input.date)
  const where = { hotelId_date: { hotelId: input.hotelId, date } }
  return prisma.$transaction(async (tx) => {
    // 同じ日の指定・解除を直列化し、監査ログの種別（作成/更新/解除）と更新前の値を実際の書き込みに合わせる
    await lockDayClass(tx, input.hotelId, date)
    const existing = await tx.dayClassOverride.findUnique({ where })
    const before = existing ? toView(existing) : null
    if (input.dayClass == null) {
      // 同時に外されていても 500 にしない（deleteMany は無くてもよい）
      if (existing) await tx.dayClassOverride.deleteMany({ where: { hotelId: input.hotelId, date } })
      return { tenantId: hotel.tenantId, before, after: null }
    }
    const saved = await tx.dayClassOverride.upsert({
      where,
      create: { tenantId: hotel.tenantId, hotelId: input.hotelId, date, dayClass: input.dayClass, note: input.note ?? null },
      update: { dayClass: input.dayClass, note: input.note ?? null },
    })
    return { tenantId: hotel.tenantId, before, after: toView(saved) }
  })
}
