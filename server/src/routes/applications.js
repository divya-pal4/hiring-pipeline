import { Router } from 'express'
import { z } from 'zod'
import {
  addFeedback, assignInterviewer, createApplication, unassignInterviewer, updateApplication,
} from '../applications.js'
import { exportApplications, EXPORT_ROW_LIMIT, exportQuerySchema, filterOptions, listQuerySchema as searchQuerySchema, searchApplications } from '../applicationQuery.js'
import { runBulkAction, BULK_MAX_IDS } from '../bulk.js'
import { toCsv } from '../csv.js'
import { pool } from '../db.js'
import { requireApplicationAccess, requireAuth, requireRole } from '../middleware/auth.js'
import { validateBody, validateQuery } from '../middleware/validate.js'
import { moveToStage, nextStage, rejectApplication, reinstateApplication, STAGES } from '../pipeline.js'

const candidateName = z.string().trim().min(1, 'Candidate name is required').max(200)
const candidateEmail = z.string().trim().max(254).pipe(z.email('Enter a valid email address'))
const source = z.string().trim().min(1, 'Source is required').max(100)
const notes = z.string().trim().max(5000)

// strict: unknown fields (stage, rejected_at, created_by, ...) are a 400, never silently ignored.
const createSchema = z.strictObject({
  job_opening_id: z.number().int().positive(),
  candidate_name: candidateName,
  candidate_email: candidateEmail,
  source: source.default('other'),
  notes: notes.default(''),
})
const updateSchema = z
  .strictObject({ candidate_name: candidateName, candidate_email: candidateEmail, source, notes })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to change')
const stageSchema = z.strictObject({ stage: z.enum(STAGES) })
const panelSchema = z.strictObject({ interviewer_id: z.number().int().positive() })
const feedbackSchema = z.strictObject({ body: z.string().trim().min(1, 'Feedback cannot be empty').max(5000) })
const bulkSchema = z.strictObject({
  action: z.enum(['advance', 'reject']),
  ids: z.array(z.number().int().positive()).min(1, 'Select at least one application').max(BULK_MAX_IDS, `At most ${BULK_MAX_IDS} applications per request`),
})

const notFound = (res) => res.status(404).json({ error: 'Application not found', code: 'NOT_FOUND' })

// Rejects malformed ids with 404. Placed AFTER auth in each chain so unauthenticated callers always get 401.
const validId = (...names) => (req, res, next) =>
  names.every((n) => /^\d{1,15}$/.test(req.params[n])) ? next() : notFound(res)

// What the API returns for an application. is_rejected and next_stage are derived for convenience.
const present = (a) => ({
  id: a.id,
  job_opening_id: a.job_opening_id,
  opening_title: a.opening_title,
  opening_archived: a.opening_archived_at !== undefined ? a.opening_archived_at !== null : undefined,
  candidate_name: a.candidate_name,
  candidate_email: a.candidate_email,
  source: a.source,
  notes: a.notes,
  stage: a.stage,
  is_rejected: a.rejected_at !== null,
  rejected_at: a.rejected_at,
  stage_entered_at: a.stage_entered_at,
  next_stage: a.rejected_at ? null : nextStage(a.stage),
  created_at: a.created_at, // the "application date"
  updated_at: a.updated_at,
})

// List rows leave out the free-text notes (they can be long and are only needed on the detail page).
const presentListItem = (a) => {
  const { notes, ...rest } = present(a)
  return rest
}

export function createApplicationsRouter() {
  const router = Router()

  // Search / filter / sort / paginate, all in PostgreSQL (see applicationQuery.js).
  // Recruiters: every application (of non-archived openings, unless one opening is asked for by id).
  // Interviewers: only applications they are on the panel for; no parameter can widen that.
  router.get('/', requireAuth, validateQuery(searchQuerySchema), async (req, res) => {
    const { rows, pagination } = await searchApplications(req.user, req.validatedQuery)
    res.json({ applications: rows.map(presentListItem), pagination })
  })

  // Drop-down values (openings, sources) limited to what the viewer may see.
  router.get('/filter-options', requireAuth, async (req, res) => {
    res.json(await filterOptions(req.user))
  })

  // CSV snapshot of open applications (not rejected, opening not archived). Recruiters only.
  router.get('/export.csv', requireRole('recruiter'), validateQuery(exportQuerySchema), async (req, res) => {
    const rows = await exportApplications(req.user, req.validatedQuery)
    if (rows.length > EXPORT_ROW_LIMIT) {
      return res.status(422).json({ error: `Too many applications to export (more than ${EXPORT_ROW_LIMIT}). Narrow the filters.`, code: 'EXPORT_TOO_LARGE' })
    }
    const iso = (d) => d.toISOString()
    const csv = toCsv(rows, [
      { header: 'Candidate', value: (r) => r.candidate_name },
      { header: 'Email', value: (r) => r.candidate_email },
      { header: 'Job opening', value: (r) => r.opening_title },
      { header: 'Department', value: (r) => r.opening_department },
      { header: 'Source', value: (r) => r.source },
      { header: 'Stage', value: (r) => r.stage },
      { header: 'Applied', value: (r) => iso(r.created_at) },
      { header: 'In stage since', value: (r) => iso(r.stage_entered_at) },
      { header: 'Last updated', value: (r) => iso(r.updated_at) },
    ])
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="pipeline-${new Date().toISOString().slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
    })
    res.send('\uFEFF' + csv) // BOM so Excel reads names with accents as UTF-8
  })

  // Bulk advance / reject. Always 200 with one result per application: succeeded, refused (with reason) or error.
  router.post('/bulk', requireRole('recruiter'), validateBody(bulkSchema), async (req, res) => {
    res.json(await runBulkAction(req.body.action, req.body.ids, req.user.id))
  })

  router.post('/', requireRole('recruiter'), validateBody(createSchema), async (req, res) => {
    const app = await createApplication(req.body, req.user.id)
    res.status(201).json({ application: present(app) })
  })

  // Application + panel + timeline in one response.
  // requireApplicationAccess: recruiters any, interviewers only their own (otherwise 404).
  router.get('/:id', requireApplicationAccess(), async (req, res) => {
    const id = req.params.id
    const [app, panel, events] = await Promise.all([
      pool.query(
        `SELECT a.*, o.title AS opening_title, o.archived_at AS opening_archived_at
         FROM applications a JOIN job_openings o ON o.id = a.job_opening_id WHERE a.id = $1`,
        [id],
      ),
      pool.query(
        `SELECT u.id, u.name, u.email, p.assigned_at
         FROM application_panel p JOIN users u ON u.id = p.interviewer_id
         WHERE p.application_id = $1 ORDER BY p.assigned_at, u.id`,
        [id],
      ),
      pool.query(
        `SELECT e.id, e.event_type, e.from_stage, e.to_stage, e.body, e.created_at,
                e.actor_id, actor.name AS actor_name, actor.role AS actor_role,
                e.subject_user_id, subject.name AS subject_name
         FROM application_events e
         JOIN users actor ON actor.id = e.actor_id
         LEFT JOIN users subject ON subject.id = e.subject_user_id
         WHERE e.application_id = $1
         ORDER BY e.created_at, e.id`,
        [id],
      ),
    ])
    res.json({ application: present(app.rows[0]), panel: panel.rows, events: events.rows })
  })

  router.patch('/:id', requireRole('recruiter'), validId('id'), validateBody(updateSchema), async (req, res) => {
    const app = await updateApplication(req.params.id, req.body, req.user.id)
    res.json({ application: present(app) })
  })

  // Applications are never removed; reject them instead.
  router.delete('/:id', requireAuth, (_req, res) => {
    res
      .status(405)
      .set('Allow', 'GET, PATCH')
      .json({ error: 'Applications cannot be deleted. Reject them instead.', code: 'METHOD_NOT_ALLOWED' })
  })

  // --- pipeline (recruiters) ---
  router.post('/:id/stage', requireRole('recruiter'), validId('id'), validateBody(stageSchema), async (req, res) => {
    res.json({ application: present(await moveToStage(req.params.id, req.body.stage, req.user.id)) })
  })
  router.post('/:id/reject', requireRole('recruiter'), validId('id'), async (req, res) => {
    res.json({ application: present(await rejectApplication(req.params.id, req.user.id)) })
  })
  router.post('/:id/reinstate', requireRole('recruiter'), validId('id'), async (req, res) => {
    res.json({ application: present(await reinstateApplication(req.params.id, req.user.id)) })
  })

  // --- interview panel (recruiters) ---
  router.get('/:id/available-interviewers', requireRole('recruiter'), validId('id'), async (req, res) => {
    const app = await pool.query('SELECT 1 FROM applications WHERE id = $1', [req.params.id])
    if (!app.rowCount) return notFound(res)
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email FROM users u
       WHERE u.role = 'interviewer'
         AND NOT EXISTS (SELECT 1 FROM application_panel p WHERE p.application_id = $1 AND p.interviewer_id = u.id)
       ORDER BY u.name, u.id`,
      [req.params.id],
    )
    res.json({ interviewers: rows })
  })
  router.post('/:id/panel', requireRole('recruiter'), validId('id'), validateBody(panelSchema), async (req, res) => {
    await assignInterviewer(req.params.id, req.body.interviewer_id, req.user.id)
    res.status(201).json({ ok: true })
  })
  router.delete('/:id/panel/:interviewerId', requireRole('recruiter'), validId('id', 'interviewerId'), async (req, res) => {
    await unassignInterviewer(req.params.id, req.params.interviewerId, req.user.id)
    res.json({ ok: true })
  })

  // --- feedback (interviewers on the panel) ---
  router.post(
    '/:id/feedback',
    requireRole('interviewer'),
    requireApplicationAccess(),
    validateBody(feedbackSchema),
    async (req, res) => {
      res.status(201).json({ event: await addFeedback(req.application.id, req.user.id, req.body.body) })
    },
  )

  // There are deliberately NO routes for editing or deleting timeline events.
  return router
}
