import { Prisma } from '@prisma/client'
import { prisma } from '../../../lib/prisma.js'
import { compareNewHotelOpeningKeys } from '../../newHotelsService.js'
import type { AgentFindings } from './findings.js'

// 外部要因エージェントの結果を保存する（D-13）。
// - 人が登録した行（source = manual）には触れない。同じ名前・同じ日の行が人の登録にあれば、エージェントの結果は捨てる
// - エージェントが前に登録した行は上書きする（日付・影響度・根拠の更新）
// - 前回あって今回見つからなかった行は消さない（検索の当たり外れで消えたり戻ったりしないように。不要なら画面で消す）

const date = (s: string) => new Date(`${s}T00:00:00Z`)

/** 同じイベントかを比べる名前（回数・年・空白・括弧の中・全角半角の違いを除く） */
export function eventNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/第\s*\d+\s*回/g, '')
    .replace(/(19|20)\d{2}\s*年?/g, '')
    .replace(/[\s・\-ー_]/g, '')
}

export interface SaveResult {
  events: number
  openings: number
  signals: number
  /** 人の登録と重なって捨てた件数 */
  skippedManual: number
}

export async function saveAgentFindings(
  hotel: { id: string; tenantId: string },
  findings: AgentFindings,
  existingTx?: Prisma.TransactionClient
): Promise<SaveResult> {
  const write = async (tx: Prisma.TransactionClient) => {
    // イベントを書く処理と同じ鍵で直列化する。直列化しないと、
    // 「同じイベントを探す→無ければ作る」が同時に走り、一意制約を持たない Event だけ重複して作られる
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('event-write'), hashtext(${hotel.id}))`
    // 新規ホテルの画面登録・CSV取り込みとも同じ鍵で直列化する。ロックは必ず event-write のあとに取る
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('new-hotel-write'), hashtext(${hotel.id}))`
    const result: SaveResult = { events: 0, openings: 0, signals: 0, skippedManual: 0 }

    // 期間の重なるイベントを一度に読み、表記ゆれ（「第45回」「2026」・空白・全角半角）を除いた名前で同じものを探す
    const spans = findings.events.map((e) => [date(e.startDate), date(e.endDate)] as const)
    const known =
      spans.length === 0
        ? []
        : await tx.event.findMany({
            where: {
              hotelId: hotel.id,
              startDate: { lte: new Date(Math.max(...spans.map(([, end]) => end.getTime()))) },
              endDate: { gte: new Date(Math.min(...spans.map(([start]) => start.getTime()))) },
            },
            select: { id: true, source: true, name: true, startDate: true, endDate: true },
          })
    for (const e of findings.events) {
      const startDate = date(e.startDate)
      const endDate = date(e.endDate)
      const key = eventNameKey(e.name)
      const existing =
        known.find((k) => k.name === e.name && k.startDate.getTime() === startDate.getTime()) ??
        known.find((k) => eventNameKey(k.name) === key && k.startDate <= endDate && k.endDate >= startDate)
      if (existing && existing.source !== 'agent') {
        result.skippedManual++
        continue
      }
      const data = {
        name: e.name,
        type: e.type,
        startDate,
        endDate: date(e.endDate),
        location: e.location,
        expectedImpact: e.expectedImpact,
        description: e.description,
        excludeFromHistory: e.excludeFromHistory,
        sourceUrl: e.sourceUrl,
      }
      if (existing) {
        // 人の編集と update が行ロックで前後したとき、PostgreSQL は待ったあとで WHERE をもう一度評価する。
        // source が manual に変わっていたら、この保存では触らない（読んだ時点の source=agent を信用して上書きしない）
        const updated = await tx.event.updateMany({ where: { id: existing.id, source: 'agent' }, data })
        if (updated.count === 0) {
          existing.source = 'manual'
          result.skippedManual++
          continue
        }
      } else {
        const created = await tx.event.create({ data: { ...data, tenantId: hotel.tenantId, hotelId: hotel.id, source: 'agent' }, select: { id: true } })
        known.push({ id: created.id, source: 'agent', name: e.name, startDate, endDate })
      }
      result.events++
    }

    // CSV取り込みと同じ固定順で複数行を書く。逆順の入力同士が行ロックを逆の順番で取って
    // デッドロックしないようにする
    for (const o of [...findings.newHotelOpenings].sort(compareNewHotelOpeningKeys)) {
      const openingDate = date(o.openingDate)
      const key = { hotelId: hotel.id, name: o.name, openingDate }
      const data = {
        rooms: o.rooms,
        category: o.category,
        location: o.location,
        distanceKm: o.distanceKm,
        expectedImpact: o.expectedImpact,
        notes: o.notes,
        sourceUrl: o.sourceUrl,
      }
      // 既存のエージェント行は条件つきで更新する。最初に行が無くても upsert は使わず、
      // 作成の一意制約に負けたら source を確かめ直す（間に入った人の登録を update で上書きしない）
      const updated = await tx.newHotelOpening.updateMany({
        where: { ...key, source: 'agent' },
        data,
      })
      if (updated.count === 1) {
        result.openings++
        continue
      }
      const existing = await tx.newHotelOpening.findUnique({
        where: { hotelId_name_openingDate: key },
        select: { source: true },
      })
      if (existing) {
        result.skippedManual++
        continue
      }
      // PostgreSQL は一意制約の違反でトランザクションを中断状態にする。savepoint へ戻してから、
      // 間に入った行が人の登録かを確かめる
      await tx.$executeRaw`SAVEPOINT agent_opening_create`
      try {
        await tx.newHotelOpening.create({
          data: { ...data, tenantId: hotel.tenantId, hotelId: hotel.id, name: o.name, openingDate, source: 'agent' },
        })
        await tx.$executeRaw`RELEASE SAVEPOINT agent_opening_create`
        result.openings++
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT agent_opening_create`
        await tx.$executeRaw`RELEASE SAVEPOINT agent_opening_create`
        const concurrent = await tx.newHotelOpening.findUnique({
          where: { hotelId_name_openingDate: key },
          select: { source: true },
        })
        if (concurrent?.source !== 'agent') {
          result.skippedManual++
          continue
        }
        const retried = await tx.newHotelOpening.updateMany({
          where: { ...key, source: 'agent' },
          data,
        })
        if (retried.count === 1) result.openings++
        else result.skippedManual++
      }
    }

    for (const s of findings.marketSignals) {
      const periodStart = date(s.periodStart)
      const data = {
        summary: s.summary,
        periodEnd: date(s.periodEnd),
        direction: s.direction,
        magnitude: s.magnitude,
        sourceUrl: s.sourceUrl,
      }
      await tx.marketSignal.upsert({
        where: { hotelId_kind_title_periodStart: { hotelId: hotel.id, kind: s.kind, title: s.title, periodStart } },
        create: { ...data, tenantId: hotel.tenantId, hotelId: hotel.id, kind: s.kind, title: s.title, periodStart },
        update: data,
      })
      result.signals++
    }
    return result
  }
  if (existingTx) return write(existingTx)
  return prisma.$transaction(write)
}
