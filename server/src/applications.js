import { pool } from './db.js'
import { HttpError, withTransaction } from './tx.js'

// Every timeline row is written through this one function, always inside the caller's transaction.
export async function insertEvent(client, { applicationId, actorId, type, fromStage = null, toStage = null, body = null, subjectUserId = null, createdAt = null }) {
  const { rows } = await client.query(
    `INSERT INTO application_events
       (application_id, actor_id, event_type, from_stage, to_stage, body, subject_user_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, clock_timestamp())) RETURNING *`,
    [applicationId, actorId, type, fromStage, toStage, body, subjectUserId, createdAt],
  )
  return rows[0]
}

// Locks the application row for the rest of the transaction (concurrent requests on the same
// application queue up behind it) and read-locks its opening so it cannot be archived mid-change.
export async function lockApplication(client, id) {
  const { rows } = await client.query(
    `SELECT a.*, o.archived_at AS opening_archived_at
     FROM applications a JOIN job_openings o ON o.id = a.job_opening_id
     WHERE a.id = $1
     FOR UPDATE OF a FOR SHARE OF o`,
    [id],
  )
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Application not found')
  return rows[0]
}

const DUPLICATE = () =>
  new HttpError(409, 'DUPLICATE_APPLICATION', 'This candidate (same email) has already applied to this job opening.')
const isDuplicate = (err) => err.code === '23505' && err.constraint === 'applications_opening_email_key'

export function createApplication(data, actorId) {
  return withTransaction(async (client) => {
    const opening = await client.query('SELECT archived_at FROM job_openings WHERE id = $1 FOR SHARE', [data.job_opening_id])
    if (!opening.rows[0]) throw new HttpError(404, 'OPENING_NOT_FOUND', 'Job opening not found')
    if (opening.rows[0].archived_at) {
      throw new HttpError(409, 'OPENING_ARCHIVED', 'Cannot add applications to an archived job opening. Restore it first.')
    }

    let app
    try {
      const { rows } = await client.query(
        `INSERT INTO applications (job_opening_id, candidate_name, candidate_email, source, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [data.job_opening_id, data.candidate_name, data.candidate_email, data.source, data.notes, actorId],
      )
      app = rows[0]
    } catch (err) {
      if (isDuplicate(err)) throw DUPLICATE()
      throw err
    }
    await insertEvent(client, { applicationId: app.id, actorId, type: 'created', toStage: 'applied', createdAt: app.created_at })
    return app
  })
}

// Only candidate details change here. stage / stage_entered_at are never touched by an edit.
// If nothing actually changed, nothing is written and no event is recorded.
export function updateApplication(id, changes, actorId) {
  return withTransaction(async (client) => {
    const current = await lockApplication(client, id)
    const changed = Object.keys(changes).filter((col) => current[col] !== changes[col]) // keys come from a strict Zod schema
    if (changed.length === 0) return current

    let updated
    try {
      const sets = changed.map((col, i) => `${col} = $${i + 2}`)
      const { rows } = await client.query(`UPDATE applications SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, [
        id,
        ...changed.map((c) => changes[c]),
      ])
      updated = rows[0]
    } catch (err) {
      if (isDuplicate(err)) throw DUPLICATE()
      throw err
    }
    await insertEvent(client, { applicationId: id, actorId, type: 'details_updated', body: `Updated: ${changed.join(', ')}` })
    return updated
  })
}

export function assignInterviewer(applicationId, interviewerId, actorId) {
  return withTransaction(async (client) => {
    await lockApplication(client, applicationId)
    const user = await client.query('SELECT id, role FROM users WHERE id = $1', [interviewerId])
    if (!user.rows[0]) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found')
    // Friendly message; the composite foreign key in the database enforces the same rule regardless.
    if (user.rows[0].role !== 'interviewer') {
      throw new HttpError(422, 'NOT_AN_INTERVIEWER', 'Only users with the interviewer role can be assigned to a panel.')
    }
    const { rowCount } = await client.query(
      `INSERT INTO application_panel (application_id, interviewer_id, assigned_by) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [applicationId, interviewerId, actorId],
    )
    if (!rowCount) throw new HttpError(409, 'ALREADY_ASSIGNED', 'This interviewer is already on the panel.')
    await insertEvent(client, { applicationId, actorId, type: 'panel_assigned', subjectUserId: interviewerId })
  })
}

export function unassignInterviewer(applicationId, interviewerId, actorId) {
  return withTransaction(async (client) => {
    await lockApplication(client, applicationId)
    // Do not strand an upcoming interview with an interviewer who is no longer on the panel.
    const upcoming = await client.query(
      `SELECT 1 FROM interviews
       WHERE application_id = $1 AND interviewer_id = $2 AND cancelled_at IS NULL AND scheduled_at > now()`,
      [applicationId, interviewerId],
    )
    if (upcoming.rowCount) {
      throw new HttpError(409, 'HAS_UPCOMING_INTERVIEW', 'This interviewer has an upcoming interview for this application. Cancel it before removing them from the panel.')
    }
    const { rowCount } = await client.query(
      'DELETE FROM application_panel WHERE application_id = $1 AND interviewer_id = $2',
      [applicationId, interviewerId],
    )
    if (!rowCount) throw new HttpError(404, 'NOT_ON_PANEL', 'This interviewer is not on the panel.')
    await insertEvent(client, { applicationId, actorId, type: 'panel_unassigned', subjectUserId: interviewerId })
  })
}

export async function addFeedback(applicationId, actorId, body) {
  const { rows } = await pool.query(
    `INSERT INTO application_events (application_id, actor_id, event_type, body) VALUES ($1, $2, 'feedback', $3) RETURNING *`,
    [applicationId, actorId, body],
  )
  return rows[0]
}
