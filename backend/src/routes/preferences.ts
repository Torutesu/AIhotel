import { Router, type Router as ExpressRouter } from 'express'
import { authenticate, requireHotelAccess } from '../middlewares/auth.js'
import { validate } from '../middlewares/validate.js'
import { hotelIdQuerySchema, updateAnalysisPreferenceSchema, updatePreferencesSchema } from '../lib/validators.js'
import { getAnalysisPreference, getPreferences, updateAnalysisPreference, updatePreferences } from '../controllers/preferencesController.js'

export const preferencesRouter: ExpressRouter = Router()

// 全エンドポイント認証必須
preferencesRouter.use(authenticate)

// GET /api/v1/preferences?hotelId=
preferencesRouter.get(
  '/',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getPreferences
)

// PUT /api/v1/preferences
//
// 変更系だが requireRole は付けない。書き込み対象が常に「本人の表示設定」だけで、
// 他者・他テナントのデータには一切触れないため（OPERATOR も自分の画面設定は変更できる必要がある）。
// 対象ホテルの所属テナントは requireHotelAccess が検証する。
preferencesRouter.put(
  '/',
  validate(updatePreferencesSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  updatePreferences
)

// GET /api/v1/preferences/analysis?hotelId= / PUT /api/v1/preferences/analysis — セグメント別クロス分析の設定（本人の分）
preferencesRouter.get('/analysis', validate(hotelIdQuerySchema, 'query'), requireHotelAccess((req) => req.query.hotelId), getAnalysisPreference)
preferencesRouter.put('/analysis', validate(updateAnalysisPreferenceSchema), requireHotelAccess((req) => req.body?.hotelId), updateAnalysisPreference)
