import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import { importDailyDataService, importDailyRoomDataService, importOtaChannelDataService } from '../services/importsService.js'
import { importCompetitorPricesService } from '../services/competitorPriceImportService.js'
import { importOtbService, importBookingCurveService, importReservationsService } from '../services/otbImportService.js'
import { importReviewScoresService } from '../services/reviewScoreImportService.js'
import { importReservationsIntegrationService } from '../services/reservationImportBatchService.js'
import type { ImportReservationsInput, ImportBookingCurveInput, ImportCompetitorPricesInput, ImportDailyDataInput, ImportDailyRoomDataInput, ImportOtaChannelDataInput, ImportOtbInput, ImportReviewScoresInput, IntegrationImportReservationsInput } from '../lib/validators.js'

/**
 * 日次実績の取り込み（MANAGER 以上・監査対象 — #82）
 * POST /api/v1/imports/daily-data
 */
export const importDailyData = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportDailyDataInput
  const { tenantId, ...result } = await importDailyDataService(input)

  if (!result.dryRun) {
    // 行の中身は監査ログに残さない（件数と期間だけ。最大1,000行を毎回複製しないため）
    await writeAuditLog({
      tenantId,
      ...auditActor(req),
      action: 'UPDATE',
      entity: 'DailyData',
      entityId: input.hotelId,
      newValue: { import: 'daily-data', ...viaIntegration(req), ...result },
    })
  }

  const message = result.dryRun
    ? `${result.total}行を確認しました（新規 ${result.created} / 更新 ${result.updated}）`
    : `${result.total}行を取り込みました（新規 ${result.created} / 更新 ${result.updated}）`
  sendSuccess(res, result, 200, message)
})


/**
 * チャネル別の日次実績の取り込み（MANAGER 以上・監査対象 — R-4-4）
 * POST /api/v1/imports/ota-channel-data
 */
export const importOtaChannelData = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportOtaChannelDataInput
  const { tenantId, ...result } = await importOtaChannelDataService(input)
  await auditImport(req, tenantId, 'OtaChannelData', 'ota-channel-data', result)

  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(res, result, 200, `チャネル別の実績 ${result.total}行を${verb}（新規 ${result.created} / 更新 ${result.updated}）`)
})

/**
 * 部屋タイプ別の日次実績の取り込み（MANAGER 以上・監査対象 — R-4-4）
 * POST /api/v1/imports/daily-room-data
 */
export const importDailyRoomData = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportDailyRoomDataInput
  const { tenantId, ...result } = await importDailyRoomDataService(input)
  await auditImport(req, tenantId, 'DailyRoomData', 'daily-room-data', result)

  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(res, result, 200, `部屋タイプ別の実績 ${result.total}行（部屋タイプ ${result.roomTypes}種）を${verb}（新規 ${result.created} / 更新 ${result.updated}）`)
})

/**
 * 競合価格の取り込み（MANAGER 以上・監査対象 — #9）
 * POST /api/v1/imports/competitor-prices
 */
export const importCompetitorPrices = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportCompetitorPricesInput
  const { tenantId, ...result } = await importCompetitorPricesService(input)

  if (!result.dryRun) {
    await writeAuditLog({
      tenantId,
      ...auditActor(req),
      action: 'UPDATE',
      entity: 'CompetitorPriceData',
      entityId: input.hotelId,
      newValue: { import: 'competitor-prices', ...viaIntegration(req), ...result },
    })
  }

  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(
    res,
    result,
    200,
    `${result.total}行を${verb}（競合×日付 ${result.aggregated}件: 新規 ${result.created} / 更新 ${result.updated}）`
  )
})

/**
 * OTB（予約積上室数）の取り込み（MANAGER 以上・監査対象 — #24 E2）
 * POST /api/v1/imports/otb
 */
export const importOtb = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportOtbInput
  const { tenantId, ...result } = await importOtbService(input)
  await auditImport(req, tenantId, 'BookingCurveData', 'otb', result)

  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(res, result, 200, `${result.capturedDate}時点の予約数 ${result.total}行を${verb}（新規 ${result.created} / 更新 ${result.updated}）`)
})

/**
 * 取り込みをしたのはだれか。人の取り込み（/api/v1/imports）はユーザー、
 * 連携キーの受け口（/api/v1/integrations — #141）はユーザーなし（どの鍵かは newValue に残す）
 */
function auditActor(req: Request) {
  return {
    userId: req.user?.userId ?? null,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  }
}

/** 連携キーで取り込んだときに、監査ログに鍵を残す（#141） */
function viaIntegration(req: Request) {
  return req.integration ? { via: 'integration-key', integrationKeyId: req.integration.keyId } : {}
}

/** 取り込みの監査ログ（D-13 — 取り込みの共通部品）。試行（dryRun）は残さない */
async function auditImport(req: Request, tenantId: string, entity: string, kind: string, result: { dryRun: boolean }) {
  if (result.dryRun) return
  await writeAuditLog({
    tenantId,
    ...auditActor(req),
    action: 'UPDATE',
    entity,
    entityId: (req.body as { hotelId: string }).hotelId,
    newValue: { import: kind, ...viaIntegration(req), ...result },
  })
}

/**
 * 過去の予約積上（ブッキングカーブ）の一括取り込み（D-13 — 立ち上げ）
 * POST /api/v1/imports/booking-curve
 */
export const importBookingCurve = asyncHandler(async (req: Request, res: Response) => {
  const { tenantId, ...result } = await importBookingCurveService(req.body as ImportBookingCurveInput)
  await auditImport(req, tenantId, 'BookingCurveData', 'booking-curve', result)
  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(
    res,
    result,
    200,
    `過去の予約積上 ${result.total}行（宿泊日 ${result.startDate}〜${result.endDate}）を${verb}（新規 ${result.created} / 更新 ${result.updated}）`
  )
})

/**
 * 予約明細から過去の予約の推移を作る（D-13）
 * POST /api/v1/imports/reservations
 */
export const importReservations = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportReservationsInput
  const { tenantId, ...result } = await importReservationsService(input)
  await auditImport(req, tenantId, 'BookingCurveData', 'reservations', result)
  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(
    res,
    result,
    200,
    `予約明細 ${result.reservations}件から、宿泊日 ${input.stayFrom}〜${input.stayTo} の予約の推移 ${result.total}点を${verb}（新規 ${result.created} / 更新 ${result.updated}）`
  )
})

/**
 * 口コミ評価点の取り込み（MANAGER 以上・監査対象 — F-ANA-04 / R-4-4）
 * POST /api/v1/imports/review-scores
 */
export const importReviewScores = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportReviewScoresInput
  const { tenantId, ...result } = await importReviewScoresService(input)
  await auditImport(req, tenantId, 'ReviewScore', 'review-scores', result)

  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(res, result, 200, `口コミ評価点 ${result.total}行を${verb}（新規 ${result.created} / 更新 ${result.updated}）`)
})

/**
 * 連携キー経由の予約明細の取り込み（transactional import — P0-5）。
 * batch つきなら全部そろうまで 202 を返し、最後の分で1回の論理取り込みとして検証・保存する
 * POST /api/v1/integrations/imports/reservations
 */
export const importReservationsIntegration = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as IntegrationImportReservationsInput
  const outcome = await importReservationsIntegrationService(input)

  if (outcome.status === 'PENDING') {
    sendSuccess(
      res,
      { batch: outcome.batch, receivedChunks: outcome.receivedChunks },
      202,
      `分割取り込み ${outcome.receivedChunks}/${outcome.batch.chunkCount} を受け付けました`
    )
    return
  }

  const { tenantId, status: _status, batch, deduplicated, ...result } = outcome
  if (!deduplicated) await auditImport(req, tenantId, 'BookingCurveData', 'reservations', result)
  const verb = result.dryRun ? '確認しました' : '取り込みました'
  const stayFrom = input.batch?.stayFrom ?? input.stayFrom
  const stayTo = input.batch?.stayTo ?? input.stayTo
  sendSuccess(
    res,
    { ...result, batch, deduplicated },
    200,
    `予約明細 ${result.reservations}件から、宿泊日 ${stayFrom}〜${stayTo} の予約の推移 ${result.total}点を${verb}（新規 ${result.created} / 更新 ${result.updated}）`
  )
})
