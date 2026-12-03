import { insertEvent, lockApplication } from './applications.js'
import { pool } from './db.js'
import { HttpError, withTransaction } from './tx.js'

// status is derived so it can never disagree with the data:
// cancelled_at set -> cancelled; otherwise in the future -> upcoming; otherwise past.
const SELECT_INTERVIEWS = `
  SELECT i.id, i.application_id, i.scheduled_at, i.cancelled_at, i.created_at, i.updated_at,
         CASE WHEN i.cancelled_at IS NOT NULL THEN 'cancelled'
              WHEN i.scheduled_at > now() THEN 'upcoming'
              ELSE 'past' END AS status,
         i.interviewer_id, u.name AS interviewer_name,
         i.created_by, c.name AS created_by_name
  FROM interviews i
  JOIN users u ON u.id = i.interviewer_id
  JOIN users c ON c.id = i.created_by`

export async function listInterviews(applicationId) {
  const { rows } = await pool.query(`${SELECT_INTERVIEWS} WHERE i.application_id = $1 ORDER BY i.scheduled_at, i.id`, [applicationId])
  return rows
}

const getInterview = async (client, id) =>
  (await client.query(`${SELECT_INTERVIEWS} WHERE i.id = $1`, [id])).rows[0]

// Locks the interview row and checks it belongs to this application.
async function lockInterview(client, applicationId, interviewId) {
  const { rows } = await client.query(
    'SELECT * FROM interviews WHERE id = $1 AND application_id = $2 FOR UPDATE',
    [interviewId, applicationId],
  )
  if (!rows[0]) throw new HttpError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found')
  return rows[0]
}

const assertOpeningActive = (app) => {
  if (app.opening_archived_at) {
    throw new HttpError(409, 'OPENING_ARCHIVED', 'This job opening is archived. Restore the opening before scheduling or rescheduling interviews.')
  }
}
const assertNotRejected = (app) => {
  if (app.rejected_at) {
    throw new HttpError(409, 'REJECTED', 'This application is rejected. Reinstate it before scheduling interviews.')
  }
}
// Only an upcoming, non-cancelled interview can still be changed.
function assertUpcoming(interview) {
  if (interview.cancelled_at) throw new HttpError(409, 'INTERVIEW_CANCELLED', 'This interview is already cancelled.')
  if (interview.scheduled_at <= new Date()) {
    throw new HttpError(409, 'INTERVIEW_PAST', 'This interview has already taken place and can no longer be changed.')
  }
}
const iso = (d) => d.toISOString()

// The exact wording of the interview timeline entries, shared with the demo-data seed so both write identical text.
export const scheduledText = (when) => `Interview scheduled for ${iso(new Date(when))}`
export const rescheduledText = (from, to) => `Interview rescheduled from ${iso(new Date(from))} to ${iso(new Date(to))}`
export const cancelledText = (when) => `Interview cancelled (was scheduled for ${iso(new Date(when))})`

export function scheduleInterview(applicationId, { scheduled_at, interviewer_id }, actorId) {
  return withTransaction(async (client) => {
    const app = await lockApplication(client, applicationId) // also serialises with panel changes
    assertOpeningActive(app)
    assertNotRejected(app)

    const onPanel = await client.query(
      'SELECT 1 FROM application_panel WHERE application_id = $1 AND interviewer_id = $2',
      [applicationId, interviewer_id],
    )
    if (!onPanel.rowCount) {
      throw new HttpError(422, 'INTERVIEWER_NOT_ON_PANEL', "The interviewer must be assigned to this application's panel first.")
    }

    const { rows } = await client.query(
      `INSERT INTO interviews (application_id, scheduled_at, interviewer_id, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [applicationId, scheduled_at, interviewer_id, actorId],
    )
    await insertEvent(client, {
      applicationId, actorId, type: 'interview_scheduled', subjectUserId: interviewer_id,
      body: scheduledText(scheduled_at),
    })
    return getInterview(client, rows[0].id)
  })
}

export function rescheduleInterview(applicationId, interviewId, scheduledAt, actorId) {
  return withTransaction(async (client) => {
    const app = await lockApplication(client, applicationId)
    assertOpeningActive(app)
    assertNotRejected(app)
    const interview = await lockInterview(client, applicationId, interviewId)
    assertUpcoming(interview)

    if (interview.scheduled_at.getTime() === new Date(scheduledAt).getTime()) return getInterview(client, interviewId) // nothing to change

    await client.query('UPDATE interviews SET scheduled_at = $2 WHERE id = $1', [interviewId, scheduledAt])
    await insertEvent(client, {
      applicationId, actorId, type: 'interview_rescheduled', subjectUserId: interview.interviewer_id,
      body: rescheduledText(interview.scheduled_at, scheduledAt),
    })
    return getInterview(client, interviewId)
  })
}

// Allowed even on a rejected application or archived opening: cancelling is clean-up, not new activity.
export function cancelInterview(applicationId, interviewId, actorId) {
  return withTransaction(async (client) => {
    await lockApplication(client, applicationId)
    const interview = await lockInterview(client, applicationId, interviewId)
    assertUpcoming(interview)

    await client.query('UPDATE interviews SET cancelled_at = clock_timestamp() WHERE id = $1', [interviewId])
    await insertEvent(client, {
      applicationId, actorId, type: 'interview_cancelled', subjectUserId: interview.interviewer_id,
      body: cancelledText(interview.scheduled_at),
    })
    return getInterview(client, interviewId)
  })
}
