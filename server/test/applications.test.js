import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { apiApplication, apiOpening, eventsOf, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, interviewer, opening

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  interviewer = await loginAs(app, 'interviewer1@demo.test')
  opening = await apiOpening(recruiter)
})
afterAll(() => pool.end())

const body = (overrides = {}) => ({
  job_opening_id: opening.id,
  candidate_name: 'Ada Lovelace',
  candidate_email: `ada${Math.random()}@mail.test`,
  source: 'LinkedIn',
  notes: 'Strong CV',
  ...overrides,
})

describe('creating applications', () => {
  it('recruiter creates an application: stage applied, not rejected, owned by the recruiter, with a created event', async () => {
    const res = await recruiter.post('/api/applications').send(body())
    expect(res.status).toBe(201)
    expect(res.body.application).toMatchObject({
      job_opening_id: opening.id, candidate_name: 'Ada Lovelace', source: 'LinkedIn', notes: 'Strong CV',
      stage: 'applied', is_rejected: false, rejected_at: null, next_stage: 'screening',
    })
    expect(res.body.application.created_at).toBeTruthy()

    const events = await eventsOf(res.body.application.id)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ event_type: 'created', to_stage: 'applied', from_stage: null })
    const { rows } = await pool.query(`SELECT id FROM users WHERE email = 'recruiter1@demo.test'`)
    expect(events[0].actor_id).toBe(rows[0].id)
  })

  it('defaults source to "other" and notes to empty, and trims input', async () => {
    const res = await recruiter
      .post('/api/applications')
      .send({ job_opening_id: opening.id, candidate_name: '  Bo  ', candidate_email: `  bo${Math.random()}@mail.test ` })
    expect(res.status).toBe(201)
    expect(res.body.application).toMatchObject({ candidate_name: 'Bo', source: 'other', notes: '' })
    expect(res.body.application.candidate_email).not.toMatch(/\s/)
  })

  it('rejects a duplicate email for the same opening, case-insensitively, and writes no event for it', async () => {
    const first = await recruiter.post('/api/applications').send(body({ candidate_email: 'Dup@Mail.test' }))
    expect(first.status).toBe(201)
    const before = (await pool.query('SELECT count(*) FROM application_events')).rows[0].count
    const dup = await recruiter.post('/api/applications').send(body({ candidate_email: 'dup@mail.TEST' }))
    expect(dup.status).toBe(409)
    expect(dup.body.code).toBe('DUPLICATE_APPLICATION')
    expect(dup.body.error).toMatch(/already applied/)
    expect((await pool.query('SELECT count(*) FROM application_events')).rows[0].count).toBe(before)
  })

  it('allows the same email on a different opening', async () => {
    const other = await apiOpening(recruiter)
    const email = `same${Math.random()}@mail.test`
    expect((await recruiter.post('/api/applications').send(body({ candidate_email: email }))).status).toBe(201)
    expect((await recruiter.post('/api/applications').send(body({ candidate_email: email, job_opening_id: other.id }))).status).toBe(201)
  })

  it('rejects applications for an archived opening (409) and accepts them again after restore', async () => {
    const o = await apiOpening(recruiter)
    await recruiter.post(`/api/openings/${o.id}/archive`)
    const res = await recruiter.post('/api/applications').send(body({ job_opening_id: o.id }))
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('OPENING_ARCHIVED')
    await recruiter.post(`/api/openings/${o.id}/restore`)
    expect((await recruiter.post('/api/applications').send(body({ job_opening_id: o.id }))).status).toBe(201)
  })

  it('returns 404 for a non-existent opening', async () => {
    const res = await recruiter.post('/api/applications').send(body({ job_opening_id: 999999999 }))
    expect(res.status).toBe(404)
    expect(res.body.code).toBe('OPENING_NOT_FOUND')
  })

  it('rejects invalid bodies with 400', async () => {
    const bad = [
      {},
      body({ candidate_name: '' }),
      body({ candidate_name: '   ' }),
      body({ candidate_email: 'not-an-email' }),
      body({ candidate_email: '' }),
      body({ job_opening_id: 'abc' }),
      body({ job_opening_id: -1 }),
      body({ job_opening_id: undefined }),
      body({ source: '' }),
      body({ notes: 'x'.repeat(5001) }),
      body({ stage: 'hired' }), // unknown field: cannot choose a stage
      body({ rejected_at: '2020-01-01' }),
      body({ created_by: 1 }),
    ]
    for (const b of bad) {
      const res = await recruiter.post('/api/applications').send(b)
      expect(res.status, JSON.stringify(b)).toBe(400)
    }
  })

  it('401 without a session, 403 for an interviewer', async () => {
    expect((await request(app).post('/api/applications').send(body())).status).toBe(401)
    const res = await interviewer.post('/api/applications').send(body())
    expect(res.status).toBe(403)
  })
})

describe('viewing and listing', () => {
  it('recruiter views an application with panel and timeline', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const res = await recruiter.get(`/api/applications/${a.id}`)
    expect(res.status).toBe(200)
    expect(res.body.application).toMatchObject({ id: a.id, opening_title: 'Role', opening_archived: false })
    expect(res.body.panel).toEqual([])
    expect(res.body.events.map((e) => e.event_type)).toEqual(['created'])
    expect(JSON.stringify(res.body)).not.toMatch(/password/i)
  })

  it('lists applications; ?job_opening_id narrows to one opening; archived openings are hidden by default', async () => {
    const o = await apiOpening(recruiter)
    const a = await apiApplication(recruiter, o.id)
    const all = (await recruiter.get('/api/applications')).body.applications.map((x) => x.id)
    expect(all).toContain(a.id)
    const one = (await recruiter.get(`/api/applications?job_opening_id=${o.id}`)).body.applications
    expect(one.map((x) => x.id)).toEqual([a.id])

    await recruiter.post(`/api/openings/${o.id}/archive`)
    expect((await recruiter.get('/api/applications')).body.applications.map((x) => x.id)).not.toContain(a.id)
    expect((await recruiter.get(`/api/applications?job_opening_id=${o.id}`)).body.applications.map((x) => x.id)).toContain(a.id)
  })

  it('rejects a bad job_opening_id filter', async () => {
    expect((await recruiter.get('/api/applications?job_opening_id=abc')).status).toBe(400)
  })

  it('handles missing and malformed ids with 404 JSON on every :id route', async () => {
    for (const id of ['999999999', 'abc', '0x1', '-1']) {
      for (const [method, suffix, payload] of [
        ['get', '', undefined],
        ['patch', '', { notes: 'x' }],
        ['post', '/stage', { stage: 'screening' }],
        ['post', '/reject', undefined],
        ['post', '/reinstate', undefined],
        ['get', '/available-interviewers', undefined],
        ['post', '/panel', { interviewer_id: 1 }],
        ['delete', '/panel/1', undefined],
      ]) {
        const res = await recruiter[method](`/api/applications/${id}${suffix}`).send(payload)
        expect(res.status, `${method} ${id}${suffix}`).toBe(404)
        expect(res.body.error).toBe('Application not found')
      }
    }
  })

  it('401 without a session on list and detail', async () => {
    expect((await request(app).get('/api/applications')).status).toBe(401)
    expect((await request(app).get('/api/applications/1')).status).toBe(401)
  })
})

describe('editing', () => {
  it('updates details, records one details_updated event naming the fields, and does not touch stage or stage_entered_at', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await recruiter.post(`/api/applications/${a.id}/stage`).send({ stage: 'screening' })
    const before = (await recruiter.get(`/api/applications/${a.id}`)).body.application

    const res = await recruiter.patch(`/api/applications/${a.id}`).send({ candidate_name: 'New Name', notes: 'Updated notes' })
    expect(res.status).toBe(200)
    expect(res.body.application).toMatchObject({ candidate_name: 'New Name', notes: 'Updated notes', stage: 'screening' })
    expect(res.body.application.stage_entered_at).toBe(before.stage_entered_at)

    const events = await eventsOf(a.id)
    const updated = events.filter((e) => e.event_type === 'details_updated')
    expect(updated).toHaveLength(1)
    expect(updated[0].body).toBe('Updated: candidate_name, notes')
  })

  it('records no event when nothing actually changed', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const res = await recruiter.patch(`/api/applications/${a.id}`).send({ candidate_name: a.candidate_name })
    expect(res.status).toBe(200)
    expect((await eventsOf(a.id)).map((e) => e.event_type)).toEqual(['created'])
  })

  it('refuses to change the email to one already used in the same opening (409)', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const b = await apiApplication(recruiter, opening.id)
    const res = await recruiter.patch(`/api/applications/${b.id}`).send({ candidate_email: a.candidate_email.toUpperCase() })
    expect(res.status).toBe(409)
    expect((await eventsOf(b.id)).map((e) => e.event_type)).toEqual(['created'])
  })

  it('cannot change stage, opening or rejection through PATCH (400)', async () => {
    const a = await apiApplication(recruiter, opening.id)
    for (const payload of [{}, { stage: 'offer' }, { job_opening_id: 1 }, { rejected_at: null }, { stage_entered_at: '2020-01-01' }]) {
      expect((await recruiter.patch(`/api/applications/${a.id}`).send(payload)).status, JSON.stringify(payload)).toBe(400)
    }
  })

  it('interviewers cannot edit, even an application they are assigned to (403, nothing changes)', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const { rows } = await pool.query(`SELECT id FROM users WHERE email = 'interviewer1@demo.test'`)
    await recruiter.post(`/api/applications/${a.id}/panel`).send({ interviewer_id: rows[0].id })
    expect((await interviewer.patch(`/api/applications/${a.id}`).send({ notes: 'hacked' })).status).toBe(403)
    expect((await pool.query('SELECT notes FROM applications WHERE id = $1', [a.id])).rows[0].notes).toBe('')
  })

  it('DELETE is 405 and the application survives', async () => {
    const a = await apiApplication(recruiter, opening.id)
    expect((await recruiter.delete(`/api/applications/${a.id}`)).status).toBe(405)
    expect((await recruiter.get(`/api/applications/${a.id}`)).status).toBe(200)
  })
})
