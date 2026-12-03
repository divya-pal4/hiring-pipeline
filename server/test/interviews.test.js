import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { apiApplication, apiOpening, dbError, eventsOf, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, i1, i2, ids, opening

const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString()
const schedule = (appId, body, agent = recruiter) => agent.post(`/api/applications/${appId}/interviews`).send(body)
const reschedule = (appId, id, body, agent = recruiter) => agent.patch(`/api/applications/${appId}/interviews/${id}`).send(body)
const cancel = (appId, id, agent = recruiter) => agent.post(`/api/applications/${appId}/interviews/${id}/cancel`)
const listOf = async (appId, agent = recruiter) => (await agent.get(`/api/applications/${appId}/interviews`)).body.interviews
const interviewRows = async (appId) => (await pool.query('SELECT * FROM interviews WHERE application_id = $1 ORDER BY id', [appId])).rows
const interviewEvents = async (appId) => (await eventsOf(appId)).filter((e) => e.event_type.startsWith('interview_'))

// an application with interviewer1 already on the panel
async function newApp(openingId = opening.id, panel = [ids.interviewer1]) {
  const a = await apiApplication(recruiter, openingId)
  for (const id of panel) await recruiter.post(`/api/applications/${a.id}/panel`).send({ interviewer_id: id })
  return a
}
// a past interview can only exist because time passed, so tests insert one directly
const insertPastInterview = async (appId, interviewerId = ids.interviewer1, cancelled = false) =>
  (await pool.query(
    `INSERT INTO interviews (application_id, scheduled_at, interviewer_id, created_by, cancelled_at)
     VALUES ($1, now() - interval '2 days', $2, $3, $4) RETURNING *`,
    [appId, interviewerId, ids.recruiter1, cancelled ? new Date() : null],
  )).rows[0]

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  i1 = await loginAs(app, 'interviewer1@demo.test')
  i2 = await loginAs(app, 'interviewer2@demo.test')
  const { rows } = await pool.query('SELECT id, email FROM users')
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]))
  opening = await apiOpening(recruiter)
})
afterAll(() => pool.end())

describe('scheduling', () => {
  it('recruiter schedules an interview with an interviewer from the panel; it is upcoming and logged on the timeline', async () => {
    const a = await newApp()
    const when = inDays(3)
    const res = await schedule(a.id, { scheduled_at: when, interviewer_id: ids.interviewer1 })
    expect(res.status).toBe(201)
    expect(res.body.interview).toMatchObject({
      application_id: a.id, status: 'upcoming', interviewer_id: ids.interviewer1, interviewer_name: 'Ines Interviewer',
      created_by: ids.recruiter1, cancelled_at: null,
    })
    expect(new Date(res.body.interview.scheduled_at).toISOString()).toBe(when)

    const [event] = await interviewEvents(a.id)
    expect(event).toMatchObject({ event_type: 'interview_scheduled', actor_id: ids.recruiter1, subject_user_id: ids.interviewer1 })
    expect(event.body).toContain(when)
  })

  it('accepts offsets as well as Z and stores the same instant', async () => {
    const a = await newApp()
    const res = await schedule(a.id, { scheduled_at: '2099-01-15T10:00:00+05:30', interviewer_id: ids.interviewer1 })
    expect(res.status).toBe(201)
    expect(new Date(res.body.interview.scheduled_at).toISOString()).toBe('2099-01-15T04:30:00.000Z')
  })

  it('lists interviews by time with derived status: upcoming, past, cancelled', async () => {
    const a = await newApp()
    const up = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    const past = await insertPastInterview(a.id)
    const toCancel = (await schedule(a.id, { scheduled_at: inDays(5), interviewer_id: ids.interviewer1 })).body.interview
    await cancel(a.id, toCancel.id)

    const list = await listOf(a.id)
    expect(list.map((i) => [i.id, i.status])).toEqual([[past.id, 'past'], [up.id, 'upcoming'], [toCancel.id, 'cancelled']])
  })

  it('rejects invalid or missing fields (400) and leaves no interview and no event', async () => {
    const a = await newApp()
    const ok = { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 }
    const bad = [
      {},
      { interviewer_id: ids.interviewer1 },
      { scheduled_at: ok.scheduled_at },
      { ...ok, scheduled_at: '' },
      { ...ok, scheduled_at: 'tomorrow' },
      { ...ok, scheduled_at: '2099-13-45T10:00:00Z' },
      { ...ok, scheduled_at: '2099-01-15' }, // date only, no time
      { ...ok, scheduled_at: '2099-01-15T10:00:00' }, // no timezone
      { ...ok, scheduled_at: 1893456000000 },
      { ...ok, scheduled_at: inDays(-1) }, // in the past
      { ...ok, interviewer_id: 'x' },
      { ...ok, interviewer_id: -3 },
      { ...ok, interviewer_id: null },
      { ...ok, created_by: 1 },
      { ...ok, application_id: 1 },
      { ...ok, cancelled_at: null },
    ]
    for (const body of bad) {
      expect((await schedule(a.id, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(await interviewRows(a.id)).toHaveLength(0)
    expect(await interviewEvents(a.id)).toHaveLength(0)
  })

  it('refuses an interviewer who is not on this application\'s panel (422), whoever they are', async () => {
    const a = await newApp(opening.id, [ids.interviewer1])
    const other = await newApp(opening.id, [ids.interviewer2]) // interviewer2 is on a different application only
    for (const interviewer_id of [ids.interviewer2, ids.interviewer3, ids.recruiter2, 999999999]) {
      const res = await schedule(a.id, { scheduled_at: inDays(2), interviewer_id })
      expect(res.status, String(interviewer_id)).toBe(422)
      expect(res.body.code).toBe('INTERVIEWER_NOT_ON_PANEL')
    }
    expect(await interviewRows(a.id)).toHaveLength(0)
    expect((await schedule(other.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer2 })).status).toBe(201)
  })

  it('refuses scheduling on an archived opening (409) and works again after restore', async () => {
    const o = await apiOpening(recruiter)
    const a = await newApp(o.id)
    await recruiter.post(`/api/openings/${o.id}/archive`)
    const res = await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('OPENING_ARCHIVED')
    expect(await interviewRows(a.id)).toHaveLength(0)
    expect(await interviewEvents(a.id)).toHaveLength(0)
    await recruiter.post(`/api/openings/${o.id}/restore`)
    expect((await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).status).toBe(201)
  })

  it('refuses scheduling for a rejected application until it is reinstated', async () => {
    const a = await newApp()
    await recruiter.post(`/api/applications/${a.id}/reject`)
    const res = await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('REJECTED')
    await recruiter.post(`/api/applications/${a.id}/reinstate`)
    expect((await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).status).toBe(201)
  })

  it('handles unknown and malformed ids with 404', async () => {
    const body = { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 }
    expect((await schedule(999999999, body)).status).toBe(404)
    expect((await schedule('abc', body)).status).toBe(404)
    expect((await recruiter.get('/api/applications/999999999/interviews')).status).toBe(404)
    const a = await newApp()
    expect((await reschedule(a.id, 999999999, { scheduled_at: inDays(2) })).status).toBe(404)
    expect((await reschedule(a.id, 'abc', { scheduled_at: inDays(2) })).body.code).toBe('INTERVIEW_NOT_FOUND')
    expect((await cancel(a.id, 999999999)).status).toBe(404)
  })

  it('has no way to delete an interview (405) and the database still holds the role rule', async () => {
    const a = await newApp()
    const i = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    expect((await recruiter.delete(`/api/applications/${a.id}/interviews/${i.id}`)).status).toBe(405)
    expect(await interviewRows(a.id)).toHaveLength(1)
    const err = await dbError(
      pool.query('INSERT INTO interviews (application_id, scheduled_at, interviewer_id, created_by) VALUES ($1, now(), $2, $2)', [a.id, ids.recruiter2]),
    )
    expect(err.code).toBe('23503') // a recruiter cannot be an interviewer, even straight through SQL
  })
})

describe('rescheduling', () => {
  it('moves an upcoming interview and logs old and new time', async () => {
    const a = await newApp()
    const first = inDays(2), second = inDays(4)
    const i = (await schedule(a.id, { scheduled_at: first, interviewer_id: ids.interviewer1 })).body.interview
    const res = await reschedule(a.id, i.id, { scheduled_at: second })
    expect(res.status).toBe(200)
    expect(new Date(res.body.interview.scheduled_at).toISOString()).toBe(second)
    expect(res.body.interview.status).toBe('upcoming')
    const events = await interviewEvents(a.id)
    expect(events.map((e) => e.event_type)).toEqual(['interview_scheduled', 'interview_rescheduled'])
    expect(events[1].body).toContain(first)
    expect(events[1].body).toContain(second)
    expect(events[1]).toMatchObject({ actor_id: ids.recruiter1, subject_user_id: ids.interviewer1 })
  })

  it('writes nothing when the time is unchanged', async () => {
    const a = await newApp()
    const when = inDays(2)
    const i = (await schedule(a.id, { scheduled_at: when, interviewer_id: ids.interviewer1 })).body.interview
    expect((await reschedule(a.id, i.id, { scheduled_at: when })).status).toBe(200)
    expect(await interviewEvents(a.id)).toHaveLength(1)
  })

  it('rejects bad dates, past dates and extra fields (400); the interview is unchanged', async () => {
    const a = await newApp()
    const when = inDays(2)
    const i = (await schedule(a.id, { scheduled_at: when, interviewer_id: ids.interviewer1 })).body.interview
    for (const body of [{}, { scheduled_at: 'soon' }, { scheduled_at: inDays(-1) }, { scheduled_at: inDays(3), interviewer_id: ids.interviewer2 }]) {
      expect((await reschedule(a.id, i.id, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(new Date((await interviewRows(a.id))[0].scheduled_at).toISOString()).toBe(when)
  })

  it('refuses cancelled, past, archived-opening and rejected cases (409) without side effects', async () => {
    const o = await apiOpening(recruiter)
    const a = await newApp(o.id)
    const cancelled = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    await cancel(a.id, cancelled.id)
    const past = await insertPastInterview(a.id)
    const live = (await schedule(a.id, { scheduled_at: inDays(3), interviewer_id: ids.interviewer1 })).body.interview
    const eventsBefore = (await eventsOf(a.id)).length

    const r1 = await reschedule(a.id, cancelled.id, { scheduled_at: inDays(6) })
    expect([r1.status, r1.body.code]).toEqual([409, 'INTERVIEW_CANCELLED'])
    const r2 = await reschedule(a.id, past.id, { scheduled_at: inDays(6) })
    expect([r2.status, r2.body.code]).toEqual([409, 'INTERVIEW_PAST'])

    await recruiter.post(`/api/openings/${o.id}/archive`)
    const r3 = await reschedule(a.id, live.id, { scheduled_at: inDays(6) })
    expect([r3.status, r3.body.code]).toEqual([409, 'OPENING_ARCHIVED'])
    await recruiter.post(`/api/openings/${o.id}/restore`)

    await recruiter.post(`/api/applications/${a.id}/reject`)
    const r4 = await reschedule(a.id, live.id, { scheduled_at: inDays(6) })
    expect([r4.status, r4.body.code]).toEqual([409, 'REJECTED'])

    // only the reject event was added above (+1), nothing from the refused reschedules
    expect((await eventsOf(a.id)).length).toBe(eventsBefore + 1)
  })

  it('cannot reach an interview through a different application (404)', async () => {
    const a = await newApp()
    const b = await newApp()
    const i = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    expect((await reschedule(b.id, i.id, { scheduled_at: inDays(5) })).status).toBe(404)
    expect((await cancel(b.id, i.id)).status).toBe(404)
  })
})

describe('cancelling', () => {
  it('keeps the interview row marked cancelled and logs it; it cannot be cancelled twice', async () => {
    const a = await newApp()
    const when = inDays(2)
    const i = (await schedule(a.id, { scheduled_at: when, interviewer_id: ids.interviewer1 })).body.interview
    const res = await cancel(a.id, i.id)
    expect(res.status).toBe(200)
    expect(res.body.interview.status).toBe('cancelled')
    expect(res.body.interview.cancelled_at).not.toBeNull()

    const rows = await interviewRows(a.id)
    expect(rows).toHaveLength(1) // not deleted
    expect(rows[0].cancelled_at).not.toBeNull()
    const events = await interviewEvents(a.id)
    expect(events.map((e) => e.event_type)).toEqual(['interview_scheduled', 'interview_cancelled'])
    expect(events[1].body).toContain(when)

    const again = await cancel(a.id, i.id)
    expect([again.status, again.body.code]).toEqual([409, 'INTERVIEW_CANCELLED'])
    expect(await interviewEvents(a.id)).toHaveLength(2)
  })

  it('refuses to cancel an interview that already took place', async () => {
    const a = await newApp()
    const past = await insertPastInterview(a.id)
    const res = await cancel(a.id, past.id)
    expect([res.status, res.body.code]).toEqual([409, 'INTERVIEW_PAST'])
    expect((await interviewRows(a.id))[0].cancelled_at).toBeNull()
  })

  it('is still allowed after rejection and on an archived opening (clean-up)', async () => {
    const o = await apiOpening(recruiter)
    const a = await newApp(o.id)
    const i1_ = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    const i2_ = (await schedule(a.id, { scheduled_at: inDays(3), interviewer_id: ids.interviewer1 })).body.interview
    await recruiter.post(`/api/applications/${a.id}/reject`)
    expect((await cancel(a.id, i1_.id)).status).toBe(200)
    await recruiter.post(`/api/openings/${o.id}/archive`)
    expect((await cancel(a.id, i2_.id)).status).toBe(200)
  })
})

describe('permissions', () => {
  let a, interview
  beforeAll(async () => {
    a = await newApp(opening.id, [ids.interviewer1])
    interview = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
  })

  it('401 for everything when signed out', async () => {
    for (const [method, url] of [
      ['get', `/api/applications/${a.id}/interviews`],
      ['post', `/api/applications/${a.id}/interviews`],
      ['patch', `/api/applications/${a.id}/interviews/${interview.id}`],
      ['post', `/api/applications/${a.id}/interviews/${interview.id}/cancel`],
      ['delete', `/api/applications/${a.id}/interviews/${interview.id}`],
    ]) {
      expect((await request(app)[method](url).send({})).status, `${method} ${url}`).toBe(401)
    }
  })

  it('an interviewer cannot schedule, reschedule or cancel, even on their own application (403, nothing changes)', async () => {
    const before = (await eventsOf(a.id)).length
    expect((await schedule(a.id, { scheduled_at: inDays(4), interviewer_id: ids.interviewer1 }, i1)).status).toBe(403)
    expect((await reschedule(a.id, interview.id, { scheduled_at: inDays(5) }, i1)).status).toBe(403)
    expect((await cancel(a.id, interview.id, i1)).status).toBe(403)
    expect((await i1.delete(`/api/applications/${a.id}/interviews/${interview.id}`)).status).toBe(403)
    expect((await interviewRows(a.id))).toHaveLength(1)
    expect((await interviewRows(a.id))[0].cancelled_at).toBeNull()
    expect((await eventsOf(a.id)).length).toBe(before)
  })

  it('an interviewer can view the interviews of an application they are assigned to', async () => {
    const res = await i1.get(`/api/applications/${a.id}/interviews`)
    expect(res.status).toBe(200)
    expect(res.body.interviews.map((i) => i.id)).toEqual([interview.id])
    expect(JSON.stringify(res.body)).not.toMatch(/password/i)
  })

  it('an interviewer cannot view interviews of an unassigned application, or one assigned to someone else (404)', async () => {
    expect((await i2.get(`/api/applications/${a.id}/interviews`)).status).toBe(404)
    const unassigned = await apiApplication(recruiter, opening.id)
    expect((await i1.get(`/api/applications/${unassigned.id}/interviews`)).status).toBe(404)
  })

  it('an interviewer sees interviews of every interviewer on a shared application', async () => {
    const shared = await newApp(opening.id, [ids.interviewer1, ids.interviewer2])
    await schedule(shared.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer2 })
    const list = await listOf(shared.id, i1)
    expect(list.map((i) => i.interviewer_id)).toEqual([ids.interviewer2])
  })
})

describe('keeping the panel and interviews consistent', () => {
  it('refuses to remove an interviewer who has an upcoming interview; past and cancelled ones do not block', async () => {
    const a = await newApp()
    const i = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    const res = await recruiter.delete(`/api/applications/${a.id}/panel/${ids.interviewer1}`)
    expect([res.status, res.body.code]).toEqual([409, 'HAS_UPCOMING_INTERVIEW'])
    expect((await recruiter.get(`/api/applications/${a.id}`)).body.panel).toHaveLength(1)

    await cancel(a.id, i.id)
    await insertPastInterview(a.id)
    expect((await recruiter.delete(`/api/applications/${a.id}/panel/${ids.interviewer1}`)).status).toBe(200)
    expect(await listOf(a.id)).toHaveLength(2) // their interview history is kept
  })

  it('a schedule racing with an unassign never leaves an upcoming interview for someone off the panel', async () => {
    for (let n = 0; n < 6; n++) {
      const a = await newApp()
      await Promise.all([
        schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 }),
        recruiter.delete(`/api/applications/${a.id}/panel/${ids.interviewer1}`),
      ])
      const { rows } = await pool.query(
        `SELECT 1 FROM interviews i
         WHERE i.application_id = $1 AND i.cancelled_at IS NULL AND i.scheduled_at > now()
           AND NOT EXISTS (SELECT 1 FROM application_panel p WHERE p.application_id = i.application_id AND p.interviewer_id = i.interviewer_id)`,
        [a.id],
      )
      expect(rows).toHaveLength(0)
    }
  })
})

describe('atomicity', () => {
  it('if writing the timeline event fails, the interview is not saved either (rolled back)', async () => {
    const a = await newApp()
    await pool.query(`
      CREATE FUNCTION test_fail_interview_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated failure while writing the event'; END; $$;
      CREATE TRIGGER test_fail_interview_event BEFORE INSERT ON application_events
        FOR EACH ROW WHEN (NEW.event_type LIKE 'interview_%') EXECUTE FUNCTION test_fail_interview_event();`)
    try {
      const failed = await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })
      expect(failed.status).toBe(500)
      expect(JSON.stringify(failed.body)).not.toMatch(/simulated|trigger|SELECT/i) // no internals leaked
      expect(await interviewRows(a.id)).toHaveLength(0)
    } finally {
      await pool.query('DROP TRIGGER test_fail_interview_event ON application_events; DROP FUNCTION test_fail_interview_event()')
    }
    expect((await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).status).toBe(201)
  })

  it('a failed cancel leaves the interview not cancelled', async () => {
    const a = await newApp()
    const i = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    await pool.query(`
      CREATE FUNCTION test_fail_interview_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated'; END; $$;
      CREATE TRIGGER test_fail_interview_event BEFORE INSERT ON application_events
        FOR EACH ROW WHEN (NEW.event_type = 'interview_cancelled') EXECUTE FUNCTION test_fail_interview_event();`)
    try {
      expect((await cancel(a.id, i.id)).status).toBe(500)
      expect((await interviewRows(a.id))[0].cancelled_at).toBeNull()
    } finally {
      await pool.query('DROP TRIGGER test_fail_interview_event ON application_events; DROP FUNCTION test_fail_interview_event()')
    }
  })
})

describe('event shapes (migration 010)', () => {
  it('interview events need both an interviewer and a body', async () => {
    const a = await newApp()
    const base = [a.id, ids.recruiter1]
    const insert = (type, subject, body) =>
      pool.query('INSERT INTO application_events (application_id, actor_id, event_type, subject_user_id, body) VALUES ($1,$2,$3,$4,$5)', [...base, type, subject, body])
    for (const type of ['interview_scheduled', 'interview_rescheduled', 'interview_cancelled']) {
      expect((await dbError(insert(type, null, 'text'))).constraint).toBe('application_events_shape')
      expect((await dbError(insert(type, ids.interviewer1, null))).constraint).toBe('application_events_shape')
      expect((await dbError(insert(type, ids.interviewer1, '  '))).constraint).toBe('application_events_shape')
      await insert(type, ids.interviewer1, 'ok')
    }
  })

  it('interview events stay immutable', async () => {
    const a = await newApp()
    await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })
    const [e] = await interviewEvents(a.id)
    expect((await dbError(pool.query(`UPDATE application_events SET body = 'x' WHERE id = $1`, [e.id]))).message).toMatch(/append-only/)
    expect((await dbError(pool.query('DELETE FROM application_events WHERE id = $1', [e.id]))).message).toMatch(/append-only/)
  })
})

describe('feedback (existing behaviour, re-checked alongside scheduling)', () => {
  it('is recorded on the right application with the interviewer as actor, and stays off other timelines', async () => {
    const a = await newApp(opening.id, [ids.interviewer1])
    const b = await newApp(opening.id, [ids.interviewer1])
    const res = await i1.post(`/api/applications/${a.id}/feedback`).send({ body: 'Strong on systems design' })
    expect(res.status).toBe(201)
    expect(res.body.event).toMatchObject({ application_id: a.id, actor_id: ids.interviewer1, event_type: 'feedback' })
    expect((await eventsOf(a.id)).filter((e) => e.event_type === 'feedback')).toHaveLength(1)
    expect((await eventsOf(b.id)).filter((e) => e.event_type === 'feedback')).toHaveLength(0)
  })

  it('cannot be attributed to someone else or aimed at another application through the body (400)', async () => {
    const a = await newApp(opening.id, [ids.interviewer1])
    for (const extra of [{ actor_id: ids.interviewer2 }, { application_id: 1 }, { event_type: 'rejected' }, { created_at: '2000-01-01T00:00:00Z' }]) {
      expect((await i1.post(`/api/applications/${a.id}/feedback`).send({ body: 'x', ...extra })).status, JSON.stringify(extra)).toBe(400)
    }
  })

  it('only the assigned interviewers can post: unassigned 404, recruiter 403, signed out 401', async () => {
    const a = await newApp(opening.id, [ids.interviewer1])
    expect((await i2.post(`/api/applications/${a.id}/feedback`).send({ body: 'hi' })).status).toBe(404)
    expect((await recruiter.post(`/api/applications/${a.id}/feedback`).send({ body: 'hi' })).status).toBe(403)
    expect((await request(app).post(`/api/applications/${a.id}/feedback`).send({ body: 'hi' })).status).toBe(401)
    expect((await eventsOf(a.id)).filter((e) => e.event_type === 'feedback')).toHaveLength(0)
  })

  it('appears in the application timeline between scheduling events, in order, and cannot be edited', async () => {
    const a = await newApp(opening.id, [ids.interviewer1])
    const i = (await schedule(a.id, { scheduled_at: inDays(2), interviewer_id: ids.interviewer1 })).body.interview
    await i1.post(`/api/applications/${a.id}/feedback`).send({ body: 'Notes after call' })
    await cancel(a.id, i.id)
    const { events } = (await i1.get(`/api/applications/${a.id}`)).body
    expect(events.map((e) => e.event_type)).toEqual(['created', 'panel_assigned', 'interview_scheduled', 'feedback', 'interview_cancelled'])
    const fb = events.find((e) => e.event_type === 'feedback')
    expect(fb).toMatchObject({ actor_name: 'Ines Interviewer', body: 'Notes after call' })
    const raw = (await eventsOf(a.id)).find((e) => e.event_type === 'feedback')
    expect((await dbError(pool.query(`UPDATE application_events SET body = 'edited' WHERE id = $1`, [raw.id]))).message).toMatch(/append-only/)
    expect((await request(app).patch(`/api/applications/${a.id}/events/${raw.id}`).send({ body: 'x' })).status).toBe(404)
  })
})
