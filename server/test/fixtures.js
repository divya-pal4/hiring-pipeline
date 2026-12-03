import { pool } from '../src/db.js'

// SQL-level fixtures with EXPLICIT timestamps, so dashboard and alert tests never depend on the real date.
// (Tests that use these call the services with a fixed "now" in 2020, years before any row the other test
// files create, so those rows can never fall inside a 2020 week, month or 10-day window.)
export const NOW = new Date('2020-03-18T12:00:00Z') // a Wednesday; its week starts Monday 2020-03-16

export const hoursBefore = (date, hours) => new Date(date.getTime() - hours * 3_600_000)
export const daysBefore = (date, days) => hoursBefore(date, days * 24)

let seq = 0

export async function sqlOpening(createdBy, title = 'Fixture opening') {
  const { rows } = await pool.query(
    `INSERT INTO job_openings (title, department, created_by) VALUES ($1, 'Fixtures', $2) RETURNING *`,
    [title, createdBy],
  )
  return rows[0]
}

// Archive after adding applications (the database refuses new applications on an archived opening).
export const sqlArchive = (openingId) => pool.query('UPDATE job_openings SET archived_at = now() WHERE id = $1', [openingId])

export async function sqlApplication(openingId, createdBy, o = {}) {
  const { rows } = await pool.query(
    `INSERT INTO applications
       (job_opening_id, candidate_name, candidate_email, stage, rejected_at, stage_entered_at, created_at, created_by)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()), COALESCE($7, now()), $8) RETURNING *`,
    [
      openingId, o.name ?? `Fixture ${++seq}`, `fx${seq}-${Date.now()}@fixture.test`, o.stage ?? 'applied',
      o.rejected ? (o.rejectedAt ?? new Date()) : null, o.stageEnteredAt ?? null, o.createdAt ?? null, createdBy,
    ],
  )
  return rows[0]
}

// "This application moved to Hired at <at>": the event the hires KPI looks for.
export const sqlHireEvent = (applicationId, actorId, at) =>
  pool.query(
    `INSERT INTO application_events (application_id, actor_id, event_type, from_stage, to_stage, created_at)
     VALUES ($1, $2, 'stage_changed', 'offer', 'hired', $3)`,
    [applicationId, actorId, at],
  )

export async function sqlInterview(applicationId, interviewerId, createdBy, scheduledAt, { cancelled = false } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO interviews (application_id, scheduled_at, interviewer_id, created_by, cancelled_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [applicationId, scheduledAt, interviewerId, createdBy, cancelled ? new Date() : null],
  )
  return rows[0]
}
