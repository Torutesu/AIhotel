import type { Prisma } from '@prisma/client'
import { addUtcDays, todayJst } from '../../lib/date.js'
import { prisma } from '../../lib/prisma.js'

/** 生成開始の順番をアプリの時計ではなく DB の時計でそろえる（複数コンテナでずれないように） */
export async function currentDatabaseTime(): Promise<Date> {
  const rows = await prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`
  return rows[0].now
}

export interface AiCommentRowForSave {
  section: string
  content: string
  modelVersion: string
}

/** 古い AI 解説を消すまでの日数 */
export const AI_COMMENT_RETENTION_DAYS = 30

/** 保持期間を過ぎた AI コメントを消す。生成処理がどちらかだけ成功した日も実行できるよう、セクションで絞らない */
export async function deleteExpiredAiComments(tx: Prisma.TransactionClient, hotelId: string, now: Date): Promise<void> {
  await tx.aiComment.deleteMany({
    where: { hotelId, generatedAt: { lt: new Date(now.getTime() - AI_COMMENT_RETENTION_DAYS * 86_400_000) } },
  })
}

/**
 * 同じ日・同じセクションの AI コメントを置き換える。
 * 日次バッチが同じ日に再実行されても行が増えないようにするためのもので、
 * 削除→作成はホテル単位の advisory lock で直列化する。
 */
export async function replaceSameDayAiComments(
  tx: Prisma.TransactionClient,
  params: { hotelId: string; tenantId: string; rows: AiCommentRowForSave[]; now: Date }
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ai-comment-save'), hashtext(${params.hotelId}))`
  // generatedAt は実際の時刻なので、date-only 表現（JST の暦日を UTC 0時で表す値）ではなく、
  // JST の日の境界（UTC では前日15時〜当日15時）で同じ日かを比べる
  const businessDay = todayJst(params.now)
  const dayStart = new Date(businessDay.getTime() - 9 * 3_600_000)
  const dayEnd = addUtcDays(dayStart, 1)
  const sections = params.rows.map((row) => row.section)
  // 生成はロックの外で時間がかかる。先に始まった生成があとから終わったとき、
  // すでに保存された新しい生成を消さない。開始時刻が同じなら先に保存できた方を残す
  const newer = await tx.aiComment.findFirst({
    where: {
      hotelId: params.hotelId,
      section: { in: sections },
      generatedAt: { lt: dayEnd, gte: params.now },
    },
    select: { id: true },
  })
  if (newer) return
  await tx.aiComment.deleteMany({
    where: {
      hotelId: params.hotelId,
      section: { in: sections },
      generatedAt: { gte: dayStart, lt: dayEnd },
    },
  })
  await tx.aiComment.createMany({
    data: params.rows.map((row) => ({
      ...row,
      tenantId: params.tenantId,
      hotelId: params.hotelId,
      generatedAt: params.now,
    })),
  })
}
