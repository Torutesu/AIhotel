import { Router, type Router as ExpressRouter } from 'express'
import rateLimit from 'express-rate-limit'
import { config } from '../lib/config.js'
import { authenticate, requireHotelAccess } from '../middlewares/auth.js'
import { validate } from '../middlewares/validate.js'
import { usageEventSchema } from '../lib/validators.js'
import { recordUsage } from '../controllers/usageController.js'

export const usageRouter: ExpressRouter = Router()

// Telemetry writes one audit row per event. Keep a user-level ceiling even though
// the global API limiter is intentionally loose.
const usageLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: config.USAGE_RATE_LIMIT_MAX,
  keyGenerator: (req) => `usage:${req.user?.userId ?? req.ip ?? 'unknown'}`,
  message: { success: false, error: '利用状況の送信回数が上限に達しました。しばらくしてから再度お試しください。' },
  standardHeaders: true,
  legacyHeaders: false,
})

usageRouter.use(authenticate)

// Personal activity telemetry, available to every hotel role; no business data mutation.
usageRouter.post('/', usageLimiter, validate(usageEventSchema), requireHotelAccess((req) => req.body?.hotelId), recordUsage)
