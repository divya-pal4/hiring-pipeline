import { lockApplication } from './applications.js'
import { pool } from './db.js'
import { HttpError, withTransaction } from './tx.js'

// An application is stalled when it has been in its current stage for MORE than 10 days,
// i.e. strictly longer than 240 hours (exactly 240 hours is not stalled).
export const STALL_DAYS = 10
const STALL_HOURS = STALL_DAYS * 24

// Who can trigger an alert: not rejected, opening not archived, and not Hired. Hired is the end of the pipeline:
// nobody is waiting for a next step, so a candidate sitting in Hired is not a "stalled" candidate.
// ($1 = "now", $2 = the threshold in hours; everything else about an alert hangs off stage_entered_at.)
const STALLED = `a.rejected_at IS NULL AND o.archived_at IS NULL AND a.stage <> 'hired'
                 AND a.stage_entered_at < $1::timestamptz - make_interval(hours => $2)`

// A dismissal only counts while it was made for the CURRENT stage entry. Advancing or reinstating changes
// stage_entered_at, so an old dismissal stops matching and the next stall raises a fresh alert.
const NOT_DISMISSED = `NOT EXISTS (SELECT 1 FROM alert_dismissals d
                                    WHERE d.application_id = a.id AND d.stage_entered_at = a.stage_entered_at)`

const FROM = 'FROM applications a JOIN job_openings o ON o.id = a.job_opening_id'

// Longest stalled first. `limit` is only for previews. `count` is always the full number of open alerts.
export async function listAlerts(now = new Date(), limit = null) {
  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT a.id AS application_id, a.candidate_name, o.id AS opening_id, o.title AS opening_title,
              a.stage, a.stage_entered_at,
              floor(extract(epoch FROM ($1::timestamptz - a.stage_entered_at)) / 86400)::int AS days_stalled
       ${FROM} WHERE ${STALLED} AND ${NOT_DISMISSED}
       ORDER BY a.stage_entered_at ASC, a.id ASC
       LIMIT $3`,
      [now, STALL_HOURS, limit],
    ),
    countAlerts(now),
  ])
  return { count, alerts: rows.rows }
}

export async function countAlerts(now = new Date()) {
  const { rows } = await pool.query(`SELECT count(*) AS n ${FROM} WHERE ${STALLED} AND ${NOT_DISMISSED}`, [now, STALL_HOURS])
  return rows[0].n
}

// Dismisses the alert for this application's CURRENT stage entry. Safe to repeat and to run concurrently:
// the application row is locked (so it cannot change stage underneath us) and the insert ignores a duplicate.
// Dismissals are never deleted: they stay as history.
export function dismissAlert(applicationId, userId, now = new Date()) {
  return withTransaction(async (client) => {
    await lockApplication(client, applicationId) // 404 if it does not exist

    const stalled = await client.query(`SELECT 1 ${FROM} WHERE a.id = $3 AND ${STALLED}`, [now, STALL_HOURS, applicationId])
    if (!stalled.rowCount) {
      throw new HttpError(409, 'NO_ACTIVE_ALERT', 'This application has no stalled alert (it is not stalled, is Hired, is rejected, or its opening is archived).')
    }

    // The dismissal copies stage_entered_at INSIDE the database. It must not travel through JavaScript:
    // a JS Date keeps milliseconds, the column keeps microseconds, and a rounded copy would never match
    // the application's real timestamp (the dismissal would silently do nothing).
    const inserted = await client.query(
      `INSERT INTO alert_dismissals (application_id, stage_entered_at, stage, dismissed_by)
       SELECT a.id, a.stage_entered_at, a.stage, $2 FROM applications a WHERE a.id = $1
       ON CONFLICT (application_id, stage_entered_at) DO NOTHING`,
      [applicationId, userId],
    )
    return { dismissed: true, already_dismissed: inserted.rowCount === 0 }
  })
}
