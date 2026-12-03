import { Router } from 'express'
import { z } from 'zod'
import { countAlerts, dismissAlert, listAlerts } from '../alerts.js'
import { getDashboard } from '../dashboard.js'
import { requireRole } from '../middleware/auth.js'
import { validateQuery } from '../middleware/validate.js'

const alertsQuery = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).optional() })

// Dashboard and alerts are recruiter-only: every route below starts with requireRole('recruiter')
// (401 when signed out, 403 for an interviewer). There is no other endpoint that returns these numbers.
// The guard is on each route, not router.use(): this router is mounted at /api and a router-wide guard
// would also catch every other /api path registered after it.
export function createDashboardRouter() {
  const router = Router()
  const recruiterOnly = requireRole('recruiter')

  router.get('/dashboard', recruiterOnly, async (_req, res) => {
    res.json(await getDashboard(new Date()))
  })

  // { count, alerts } sorted longest stalled first. ?limit=5 shortens the list but `count` stays the full number.
  router.get('/alerts', recruiterOnly, validateQuery(alertsQuery), async (req, res) => {
    res.json(await listAlerts(new Date(), req.validatedQuery.limit ?? null))
  })

  // Cheap number for the navigation badge.
  router.get('/alerts/count', recruiterOnly, async (_req, res) => {
    res.json({ count: await countAlerts(new Date()) })
  })

  router.post('/alerts/:applicationId/dismiss', recruiterOnly, async (req, res) => {
    if (!/^\d{1,15}$/.test(req.params.applicationId)) {
      return res.status(404).json({ error: 'Application not found', code: 'NOT_FOUND' })
    }
    res.json(await dismissAlert(req.params.applicationId, req.user.id, new Date()))
  })

  return router
}
