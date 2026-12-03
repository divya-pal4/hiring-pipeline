import { Router } from 'express'
import { z } from 'zod'
import { pool } from '../db.js'
import { requireRole } from '../middleware/auth.js'
import { validateBody } from '../middleware/validate.js'

const title = z.string().trim().min(1, 'Title is required').max(200)
const department = z.string().trim().min(1, 'Department is required').max(100)
const description = z.string().trim().max(5000)
const status = z.enum(['open', 'closed'])

const createSchema = z.strictObject({ title, department, description: description.default(''), status: status.default('open') })
// strict: unknown keys (e.g. archived_at, created_by) are rejected, not silently ignored.
const updateSchema = z
  .strictObject({ title, department, description, status })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one field to change')

const listQuerySchema = z.object({ archived: z.enum(['false', 'true', 'all']).default('false') })

// Fixed SQL fragments chosen from a map: user input never gets concatenated into SQL.
const ARCHIVE_FILTERS = {
  false: 'o.archived_at IS NULL',
  true: 'o.archived_at IS NOT NULL',
  all: 'TRUE',
}

const SELECT_WITH_COUNT = `
  SELECT o.id, o.title, o.department, o.description, o.status, o.archived_at,
         o.created_by, o.created_at, o.updated_at,
         (SELECT count(*) FROM applications a WHERE a.job_opening_id = o.id) AS application_count
  FROM job_openings o`

const COLUMNS = 'id, title, department, description, status, archived_at, created_by, created_at, updated_at'

const notFound = (res) => res.status(404).json({ error: 'Job opening not found' })
const isValidId = (raw) => /^\d{1,15}$/.test(raw)

export function createOpeningsRouter() {
  const router = Router()
  router.use(requireRole('recruiter')) // every route below is recruiter-only (401 / 403 otherwise)

  // Validates :id once for every route; a malformed id is just "not found".
  router.param('id', (req, res, next, id) => (isValidId(id) ? next() : notFound(res)))

  // GET /api/openings?archived=false|true|all   (default: active openings only)
  router.get('/', async (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: [{ field: 'archived', message: 'Must be false, true or all' }] })
    const { rows } = await pool.query(
      `${SELECT_WITH_COUNT} WHERE ${ARCHIVE_FILTERS[parsed.data.archived]} ORDER BY o.created_at DESC, o.id DESC`,
    )
    res.json({ openings: rows })
  })

  router.get('/:id', async (req, res) => {
    const { rows } = await pool.query(`${SELECT_WITH_COUNT} WHERE o.id = $1`, [req.params.id])
    if (!rows[0]) return notFound(res)
    res.json({ opening: rows[0] })
  })

  router.post('/', validateBody(createSchema), async (req, res) => {
    const { title, department, description, status } = req.body
    const { rows } = await pool.query(
      `INSERT INTO job_openings (title, department, description, status, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      [title, department, description, status, req.user.id],
    )
    res.status(201).json({ opening: rows[0] })
  })

  // Archived openings are read-only: restore first, then edit.
  router.patch('/:id', validateBody(updateSchema), async (req, res) => {
    const columns = Object.keys(req.body) // safe: only keys that passed the strict Zod schema
    const sets = columns.map((col, i) => `${col} = $${i + 1}`)
    const { rows } = await pool.query(
      `UPDATE job_openings SET ${sets.join(', ')}
       WHERE id = $${columns.length + 1} AND archived_at IS NULL RETURNING ${COLUMNS}`,
      [...columns.map((c) => req.body[c]), req.params.id],
    )
    if (rows[0]) return res.json({ opening: rows[0] })
    return explainNoRowChanged(req, res, 'Archived openings cannot be edited. Restore it first.')
  })

  router.post('/:id/archive', async (req, res) => {
    const { rows } = await pool.query(
      `UPDATE job_openings SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING ${COLUMNS}`,
      [req.params.id],
    )
    if (rows[0]) return res.json({ opening: rows[0] })
    return explainNoRowChanged(req, res, 'This opening is already archived.')
  })

  router.post('/:id/restore', async (req, res) => {
    const { rows } = await pool.query(
      `UPDATE job_openings SET archived_at = NULL WHERE id = $1 AND archived_at IS NOT NULL RETURNING ${COLUMNS}`,
      [req.params.id],
    )
    if (rows[0]) return res.json({ opening: rows[0] })
    return explainNoRowChanged(req, res, 'This opening is not archived.')
  })

  // Openings are never deleted: they hold applications and history. Archive instead.
  router.delete('/:id', (_req, res) => {
    res.status(405).set('Allow', 'GET, PATCH').json({ error: 'Job openings cannot be deleted. Archive them instead.' })
  })

  return router
}

// The guarded UPDATE changed nothing: either the id does not exist (404) or the opening
// was in the wrong archived state for this action (409).
async function explainNoRowChanged(req, res, conflictMessage) {
  const { rowCount } = await pool.query('SELECT 1 FROM job_openings WHERE id = $1', [req.params.id])
  if (!rowCount) return notFound(res)
  res.status(409).json({ error: conflictMessage })
}
