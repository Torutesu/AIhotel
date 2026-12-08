import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import { listDayClassesService, setDayClassService } from '../services/dayClassService.js'
import type { DayClassesQuery, SetDayClassInput } from '../lib/validators.js'

// 日の区分の手動指定（休前日・休日・平日）

/** GET /api/v1/settings/day-classes?hotelId=&from=&to= */
export const getDayClasses = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listDayClassesService(req.query as unknown as DayClassesQuery))
})

/** PUT /api/v1/settings/day-classes（MANAGER 以上・監査対象）。dayClass: null で自動に戻す */
export const setDayClass = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as SetDayClassInput
  const { tenantId, before, after } = await setDayClassService(input)
  if (before || after) {
    await writeAuditLog({
      tenantId,
      userId: req.user!.userId,
      action: after == null ? 'DELETE' : before == null ? 'CREATE' : 'UPDATE',
      entity: 'DayClassOverride',
      entityId: after?.id ?? before?.id ?? null,
      oldValue: before,
      newValue: after,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    })
  }
  sendSuccess(res, after ?? { hotelId: input.hotelId, date: input.date, dayClass: null }, 200, after ? '日の区分を指定しました' : '日の区分を自動に戻しました')
})
