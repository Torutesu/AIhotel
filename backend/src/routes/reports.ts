import { Router, type Router as ExpressRouter } from 'express'
import { authenticate, requireHotelAccess } from '../middlewares/auth.js'
import { validate } from '../middlewares/validate.js'
import { monthlyReportQuerySchema, periodReportQuerySchema } from '../lib/validators.js'
import { getMonthlyReport, getPeriodReport } from '../controllers/reportsController.js'

export const reportsRouter: ExpressRouter = Router()

// 全エンドポイント認証必須（C-2）
reportsRouter.use(authenticate)

// GET /api/v1/reports/monthly?hotelId=&year=&month=&format=pdf|excel
reportsRouter.get(
  '/monthly',
  validate(monthlyReportQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getMonthlyReport
)

// GET /api/v1/reports/period?hotelId=&fromYear=&fromMonth=&months=&format=pdf|excel&kind=quarterly|annual|custom
reportsRouter.get(
  '/period',
  validate(periodReportQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getPeriodReport
)
