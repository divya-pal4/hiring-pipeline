import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pool } from '../src/db.js'
import { addEvent, createApplication, createOpening, createUser, dbError } from './helpers.js'

afterAll(() => pool.end())

let recruiter, interviewer, opening, application

beforeAll(async () => {
  recruiter = await createUser('recruiter')
  interviewer = await createUser('interviewer')
  opening = await createOpening(recruiter.id)
  application = await createApplication(opening.id, recruiter.id)
})

describe('users', () => {
  it('rejects a duplicate email regardless of case', async () => {
    await createUser('recruiter', 'Dup@Example.com')
    const err = await dbError(createUser('interviewer', 'dup@example.COM'))
    expect(err.code).toBe('23505')
    expect(err.constraint).toBe('users_email_lower_key')
  })

  it('rejects an invalid role', async () => {
    const err = await dbError(createUser('admin'))
    expect(err.code).toBe('23514')
    expect(err.constraint).toBe('users_role_check')
  })
})

describe('job_openings', () => {
  it('rejects an invalid status', async () => {
    const err = await dbError(
      pool.query(`UPDATE job_openings SET status = 'paused' WHERE id = $1`, [opening.id]),
    )
    expect(err.constraint).toBe('job_openings_status_check')
  })

  it('requires an existing creator (foreign key)', async () => {
    const err = await dbError(createOpening(999999999))
    expect(err.code).toBe('23503')
  })

  it('updated_at moves forward on update', async () => {
    const before = (await pool.query('SELECT updated_at FROM job_openings WHERE id=$1', [opening.id])).rows[0]
    await pool.query(`UPDATE job_openings SET title = 'Senior Engineer' WHERE id = $1`, [opening.id])
    const after = (await pool.query('SELECT updated_at FROM job_openings WHERE id=$1', [opening.id])).rows[0]
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime())
  })
})

describe('applications', () => {
  it('rejects a duplicate candidate email in the same opening (case-insensitive)', async () => {
    await createApplication(opening.id, recruiter.id, 'Same@Example.com')
    const err = await dbError(createApplication(opening.id, recruiter.id, 'same@example.com'))
    expect(err.code).toBe('23505')
    expect(err.constraint).toBe('applications_opening_email_key')
  })

  it('allows the same candidate email in a different opening', async () => {
    const other = await createOpening(recruiter.id)
    await createApplication(other.id, recruiter.id, 'Same@Example.com')
  })

  it('rejects an invalid stage, including "rejected" (it is not a stage)', async () => {
    for (const stage of ['rejected', 'nonsense']) {
      const err = await dbError(
        pool.query(`UPDATE applications SET stage = $1 WHERE id = $2`, [stage, application.id]),
      )
      expect(err.constraint).toBe('applications_stage_check')
    }
  })

  it('requires an existing opening (foreign key)', async () => {
    const err = await dbError(createApplication(999999999, recruiter.id))
    expect(err.code).toBe('23503')
  })

  it('cannot delete an opening that still has applications', async () => {
    const err = await dbError(pool.query('DELETE FROM job_openings WHERE id = $1', [opening.id]))
    expect(err.code).toBe('23503')
  })
})

describe('application_panel', () => {
  it('accepts an interviewer', async () => {
    await pool.query(
      `INSERT INTO application_panel (application_id, interviewer_id, assigned_by) VALUES ($1,$2,$3)`,
      [application.id, interviewer.id, recruiter.id],
    )
  })

  it('rejects a recruiter on the panel (composite foreign key)', async () => {
    const err = await dbError(
      pool.query(
        `INSERT INTO application_panel (application_id, interviewer_id, assigned_by) VALUES ($1,$2,$3)`,
        [application.id, recruiter.id, recruiter.id],
      ),
    )
    expect(err.code).toBe('23503')
  })

  it('rejects assigning the same interviewer twice', async () => {
    const err = await dbError(
      pool.query(
        `INSERT INTO application_panel (application_id, interviewer_id, assigned_by) VALUES ($1,$2,$3)`,
        [application.id, interviewer.id, recruiter.id],
      ),
    )
    expect(err.code).toBe('23505')
  })

  it('stops a panel member from being demoted to recruiter', async () => {
    const err = await dbError(pool.query(`UPDATE users SET role = 'recruiter' WHERE id = $1`, [interviewer.id]))
    expect(err.code).toBe('23503')
  })
})

describe('interviews and alert_dismissals', () => {
  it('interviews require an existing application', async () => {
    const err = await dbError(
      pool.query(
        `INSERT INTO interviews (application_id, scheduled_at, created_by, interviewer_id) VALUES (999999999, now(), $1, $2)`,
        [recruiter.id, interviewer.id], // interviewer_id became NOT NULL in migration 010
      ),
    )
    expect(err.code).toBe('23503')
  })

  it('a dismissal is unique per application and stage entry', async () => {
    const app = await createApplication(opening.id, recruiter.id)
    const insert = () =>
      pool.query(
        `INSERT INTO alert_dismissals (application_id, stage_entered_at, stage, dismissed_by) VALUES ($1,$2,$3,$4)`,
        [app.id, app.stage_entered_at, app.stage, recruiter.id],
      )
    await insert()
    expect((await dbError(insert())).code).toBe('23505')
  })
})

describe('application_events', () => {
  it('records created, stage_changed, rejected, reinstated and feedback events', async () => {
    const app = await createApplication(opening.id, recruiter.id)
    await addEvent(app.id, recruiter.id, 'created', { to: 'applied' })
    await addEvent(app.id, recruiter.id, 'stage_changed', { from: 'applied', to: 'screening' })
    await addEvent(app.id, recruiter.id, 'rejected', { from: 'screening' })
    await addEvent(app.id, recruiter.id, 'reinstated', { to: 'screening' })
    await addEvent(app.id, interviewer.id, 'feedback', { body: 'Strong candidate' })
    const { rows } = await pool.query('SELECT event_type FROM application_events WHERE application_id=$1 ORDER BY id', [app.id])
    expect(rows.map((r) => r.event_type)).toEqual(['created', 'stage_changed', 'rejected', 'reinstated', 'feedback'])
  })

  it('refuses a stage change that skips a stage', async () => {
    const err = await dbError(addEvent(application.id, recruiter.id, 'stage_changed', { from: 'screening', to: 'offer' }))
    expect(err.constraint).toBe('application_events_shape')
  })

  it('refuses a backwards stage change', async () => {
    const err = await dbError(addEvent(application.id, recruiter.id, 'stage_changed', { from: 'offer', to: 'screening' }))
    expect(err.constraint).toBe('application_events_shape')
  })

  it('refuses empty feedback, unknown types and unknown stages', async () => {
    expect((await dbError(addEvent(application.id, interviewer.id, 'feedback', { body: '   ' }))).constraint).toBe(
      'application_events_shape',
    )
    expect((await dbError(addEvent(application.id, recruiter.id, 'deleted'))).constraint).toBe(
      'application_events_event_type_check',
    )
    expect((await dbError(addEvent(application.id, recruiter.id, 'rejected', { from: 'rejected' }))).constraint).toBe(
      'application_events_from_stage_check',
    )
  })

  describe('immutability', () => {
    let event
    beforeAll(async () => {
      event = await addEvent(application.id, recruiter.id, 'feedback', { body: 'Original text' })
    })

    it('cannot be updated', async () => {
      const err = await dbError(pool.query(`UPDATE application_events SET body = 'edited' WHERE id = $1`, [event.id]))
      expect(err.message).toMatch(/append-only/)
    })

    it('cannot be deleted', async () => {
      const err = await dbError(pool.query('DELETE FROM application_events WHERE id = $1', [event.id]))
      expect(err.message).toMatch(/append-only/)
    })

    it('cannot be truncated', async () => {
      const err = await dbError(pool.query('TRUNCATE application_events'))
      expect(err.message).toMatch(/append-only/)
    })

    it('cannot be removed by deleting the application (foreign key restrict)', async () => {
      const err = await dbError(pool.query('DELETE FROM applications WHERE id = $1', [application.id]))
      expect(err.code).toBe('23503')
    })

    it('still holds the original text afterwards', async () => {
      const { rows } = await pool.query('SELECT body FROM application_events WHERE id = $1', [event.id])
      expect(rows[0].body).toBe('Original text')
    })
  })
})

describe('session table', () => {
  it('accepts a connect-pg-simple style row', async () => {
    await pool.query(`INSERT INTO "session" (sid, sess, expire) VALUES ('abc', '{"a":1}', now() + interval '1 day')`)
    const { rows } = await pool.query(`SELECT sess FROM "session" WHERE sid = 'abc'`)
    expect(rows[0].sess).toEqual({ a: 1 })
  })
})
