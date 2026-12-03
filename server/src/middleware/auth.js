import { pool } from '../db.js'

// Loads the signed-in user from the database on every request. The session only stores the
// user id, so a changed role or a deleted user takes effect immediately.
export async function requireAuth(req, res, next) {
  const userId = req.session?.userId
  if (!userId) return res.status(401).json({ error: 'Authentication required' })

  const { rows } = await pool.query('SELECT id, email, name, role FROM users WHERE id = $1', [userId])
  if (!rows[0]) {
    await new Promise((resolve) => req.session.destroy(resolve))
    return res.status(401).json({ error: 'Authentication required' })
  }
  req.user = rows[0]
  next()
}

// Usage: router.post('/x', requireRole('recruiter'), handler)
// 401 if not signed in, 403 if signed in with the wrong role.
export function requireRole(...roles) {
  return [
    requireAuth,
    (req, res, next) => {
      if (!roles.includes(req.user.role)) {
        return res.status(403).json({ error: 'You do not have permission to do this' })
      }
      next()
    },
  ]
}

// For routes like /api/applications/:id (used from the next phase on).
// Recruiters may use any application; an interviewer only one they are on the panel for.
// Everything else gets 404, so an interviewer cannot even learn that an id exists.
// Sets req.application = { id, job_opening_id }.
export function requireApplicationAccess(paramName = 'id') {
  return [
    requireAuth,
    async (req, res, next) => {
      const raw = req.params[paramName]
      if (!/^\d{1,15}$/.test(raw)) return res.status(404).json({ error: 'Application not found' })

      const sql =
        req.user.role === 'recruiter'
          ? 'SELECT id, job_opening_id FROM applications WHERE id = $1'
          : `SELECT a.id, a.job_opening_id FROM applications a
             JOIN application_panel p ON p.application_id = a.id AND p.interviewer_id = $2
             WHERE a.id = $1`
      const params = req.user.role === 'recruiter' ? [raw] : [raw, req.user.id]
      const { rows } = await pool.query(sql, params)
      if (!rows[0]) return res.status(404).json({ error: 'Application not found' })
      req.application = rows[0]
      next()
    },
  ]
}
