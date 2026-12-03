import { Router } from 'express'
import { z } from 'zod'
import { cancelInterview, listInterviews, rescheduleInterview, scheduleInterview } from '../interviews.js'
import { requireApplicationAccess, requireRole } from '../middleware/auth.js'
import { validateBody } from '../middleware/validate.js'

// ISO 8601 with an offset or Z (the browser sends toISOString()); must be in the future.
const scheduledAt = z.iso
  .datetime({ offset: true, error: 'Enter a valid date and time' })
  .refine((s) => new Date(s) > new Date(), 'The interview must be scheduled in the future')

const scheduleSchema = z.strictObject({ scheduled_at: scheduledAt, interviewer_id: z.number().int().positive() })
const rescheduleSchema = z.strictObject({ scheduled_at: scheduledAt })

const isId = (raw) => /^\d{1,15}$/.test(raw)
// 404 for malformed ids. Placed AFTER auth so unauthenticated callers always get 401.
const validIds = (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: 'Application not found', code: 'NOT_FOUND' })
  if (req.params.interviewId !== undefined && !isId(req.params.interviewId)) {
    return res.status(404).json({ error: 'Interview not found', code: 'INTERVIEW_NOT_FOUND' })
  }
  next()
}

// Mounted at /api/applications, so every path is app-scoped: an interview id is only ever
// reachable through the application it belongs to.
export function createInterviewsRouter() {
  const router = Router()

  // Recruiters: any application. Interviewers: only applications they are on the panel for (else 404).
  router.get('/:id/interviews', requireApplicationAccess(), async (req, res) => {
    res.json({ interviews: await listInterviews(req.application.id) })
  })

  router.post('/:id/interviews', requireRole('recruiter'), validIds, validateBody(scheduleSchema), async (req, res) => {
    res.status(201).json({ interview: await scheduleInterview(req.params.id, req.body, req.user.id) })
  })

  router.patch('/:id/interviews/:interviewId', requireRole('recruiter'), validIds, validateBody(rescheduleSchema), async (req, res) => {
    res.json({ interview: await rescheduleInterview(req.params.id, req.params.interviewId, req.body.scheduled_at, req.user.id) })
  })

  // Cancelling is a POST action, not DELETE: the interview row and its history are kept.
  router.post('/:id/interviews/:interviewId/cancel', requireRole('recruiter'), validIds, async (req, res) => {
    res.json({ interview: await cancelInterview(req.params.id, req.params.interviewId, req.user.id) })
  })

  router.delete('/:id/interviews/:interviewId', requireRole('recruiter'), (_req, res) => {
    res.status(405).set('Allow', 'GET, PATCH').json({ error: 'Interviews cannot be deleted. Cancel them instead.', code: 'METHOD_NOT_ALLOWED' })
  })

  return router
}
