import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { apiApplication, apiOpening, dbError, eventsOf, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, i1, i2, i3, ids, opening

const assign = (appId, userId, agent = recruiter) => agent.post(`/api/applications/${appId}/panel`).send({ interviewer_id: userId })
const unassign = (appId, userId, agent = recruiter) => agent.delete(`/api/applications/${appId}/panel/${userId}`)
const ids_of = (res) => res.body.applications.map((a) => a.id)

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  i1 = await loginAs(app, 'interviewer1@demo.test')
  i2 = await loginAs(app, 'interviewer2@demo.test')
  i3 = await loginAs(app, 'interviewer3@demo.test')
  const { rows } = await pool.query(`SELECT id, email FROM users`)
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]))
  opening = await apiOpening(recruiter)
})
afterAll(() => pool.end())

describe('assigning and unassigning (recruiter)', () => {
  it('assigns interviewers (any number) and unassigns them, with events naming actor and interviewer', async () => {
    const a = await apiApplication(recruiter, opening.id)
    expect((await assign(a.id, ids.interviewer1)).status).toBe(201)
    expect((await assign(a.id, ids.interviewer2)).status).toBe(201)
    let detail = (await recruiter.get(`/api/applications/${a.id}`)).body
    expect(detail.panel.map((p) => p.id).sort()).toEqual([ids.interviewer1, ids.interviewer2].sort())

    expect((await unassign(a.id, ids.interviewer1)).status).toBe(200)
    detail = (await recruiter.get(`/api/applications/${a.id}`)).body
    expect(detail.panel.map((p) => p.id)).toEqual([ids.interviewer2])

    const events = (await eventsOf(a.id)).filter((e) => e.event_type.startsWith('panel_'))
    expect(events.map((e) => [e.event_type, e.subject_user_id, e.actor_id])).toEqual([
      ['panel_assigned', ids.interviewer1, ids.recruiter1],
      ['panel_assigned', ids.interviewer2, ids.recruiter1],
      ['panel_unassigned', ids.interviewer1, ids.recruiter1],
    ])
  })

  it('one interviewer can sit on many applications across different openings', async () => {
    const other = await apiOpening(recruiter)
    const a = await apiApplication(recruiter, opening.id)
    const b = await apiApplication(recruiter, other.id)
    await assign(a.id, ids.interviewer3)
    await assign(b.id, ids.interviewer3)
    const mine = ids_of(await i3.get('/api/applications'))
    expect(mine).toEqual(expect.arrayContaining([a.id, b.id]))
  })

  it('refuses to assign a recruiter (422) and writes nothing', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const res = await assign(a.id, ids.recruiter2)
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('NOT_AN_INTERVIEWER')
    expect((await eventsOf(a.id)).map((e) => e.event_type)).toEqual(['created'])
    expect((await pool.query('SELECT 1 FROM application_panel WHERE application_id = $1', [a.id])).rowCount).toBe(0)
  })

  it('the database itself also refuses a recruiter on a panel (constraint still holds)', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const err = await dbError(
      pool.query('INSERT INTO application_panel (application_id, interviewer_id, assigned_by) VALUES ($1,$2,$3)', [a.id, ids.recruiter2, ids.recruiter1]),
    )
    expect(err.code).toBe('23503')
  })

  it('handles duplicates, unknown users and bad bodies', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await assign(a.id, ids.interviewer1)
    const dup = await assign(a.id, ids.interviewer1)
    expect(dup.status).toBe(409)
    expect(dup.body.code).toBe('ALREADY_ASSIGNED')
    expect((await assign(a.id, 999999999)).status).toBe(404)
    expect((await unassign(a.id, ids.interviewer2)).status).toBe(404) // not on the panel
    for (const payload of [{}, { interviewer_id: 'x' }, { interviewer_id: -1 }, { interviewer_id: 1, role: 'x' }]) {
      expect((await recruiter.post(`/api/applications/${a.id}/panel`).send(payload)).status, JSON.stringify(payload)).toBe(400)
    }
    // failures wrote no extra events: created + one assignment
    expect((await eventsOf(a.id)).map((e) => e.event_type)).toEqual(['created', 'panel_assigned'])
  })

  it('lists available interviewers: only interviewers not already on the panel', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await assign(a.id, ids.interviewer1)
    const res = await recruiter.get(`/api/applications/${a.id}/available-interviewers`)
    expect(res.status).toBe(200)
    const got = res.body.interviewers.map((u) => u.id)
    expect(got).toEqual(expect.arrayContaining([ids.interviewer2, ids.interviewer3]))
    expect(got).not.toContain(ids.interviewer1)
    expect(got).not.toContain(ids.recruiter1)
    expect(JSON.stringify(res.body)).not.toMatch(/password/i)
  })
})

describe('interviewer access', () => {
  let mine, theirs, shared
  beforeAll(async () => {
    mine = await apiApplication(recruiter, opening.id, { candidate_name: 'Mine' })
    theirs = await apiApplication(recruiter, opening.id, { candidate_name: 'Theirs' })
    shared = await apiApplication(recruiter, (await apiOpening(recruiter)).id, { candidate_name: 'Shared' })
    await assign(mine.id, ids.interviewer1)
    await assign(theirs.id, ids.interviewer2)
    await assign(shared.id, ids.interviewer1)
    await assign(shared.id, ids.interviewer2)
  })

  it('an interviewer sees an application they are assigned to, read-only details included', async () => {
    const res = await i1.get(`/api/applications/${mine.id}`)
    expect(res.status).toBe(200)
    expect(res.body.application.candidate_name).toBe('Mine')
    expect(res.body.events.length).toBeGreaterThan(0)
  })

  it('cannot see an unassigned application or one assigned only to another interviewer (404)', async () => {
    const unassigned = await apiApplication(recruiter, opening.id)
    expect((await i1.get(`/api/applications/${unassigned.id}`)).status).toBe(404)
    expect((await i1.get(`/api/applications/${theirs.id}`)).status).toBe(404)
  })

  it("the interviewer's list contains exactly their applications across openings", async () => {
    const list = ids_of(await i1.get('/api/applications'))
    expect(list).toEqual(expect.arrayContaining([mine.id, shared.id]))
    expect(list).not.toContain(theirs.id)
    const list2 = ids_of(await i2.get('/api/applications'))
    expect(list2).toEqual(expect.arrayContaining([theirs.id, shared.id]))
    expect(list2).not.toContain(mine.id)
    // a filter cannot widen the view
    const filtered = ids_of(await i1.get(`/api/applications?job_opening_id=${theirs.job_opening_id}`))
    expect(filtered).not.toContain(theirs.id)
  })

  it('cannot change the panel, even on their own application (403) or by guessing ids', async () => {
    expect((await assign(mine.id, ids.interviewer3, i1)).status).toBe(403)
    expect((await unassign(mine.id, ids.interviewer1, i1)).status).toBe(403)
    expect((await assign(theirs.id, ids.interviewer1, i1)).status).toBe(403)
    expect((await i1.get(`/api/applications/${mine.id}/available-interviewers`)).status).toBe(403)
    const panel = (await pool.query('SELECT interviewer_id FROM application_panel WHERE application_id = $1', [mine.id])).rows
    expect(panel.map((p) => p.interviewer_id)).toEqual([ids.interviewer1])
  })

  it('cannot use any recruiter-only action', async () => {
    for (const [method, url, payload] of [
      ['post', '/api/applications', { job_opening_id: opening.id, candidate_name: 'x', candidate_email: 'x@x.test' }],
      ['patch', `/api/applications/${mine.id}`, { notes: 'x' }],
      ['post', `/api/applications/${mine.id}/stage`, { stage: 'screening' }],
      ['post', `/api/applications/${mine.id}/reject`, undefined],
      ['post', `/api/applications/${mine.id}/reinstate`, undefined],
      ['get', '/api/openings', undefined],
      ['post', '/api/openings', { title: 'x', department: 'y' }],
    ]) {
      expect((await i1[method](url).send(payload)).status, `${method} ${url}`).toBe(403)
    }
  })

  it('401 for everything when not signed in', async () => {
    for (const [method, url] of [
      ['post', `/api/applications/${mine.id}/panel`],
      ['delete', `/api/applications/${mine.id}/panel/${ids.interviewer1}`],
      ['get', `/api/applications/${mine.id}/available-interviewers`],
      ['post', `/api/applications/${mine.id}/feedback`],
    ]) {
      expect((await request(app)[method](url).send({})).status, `${method} ${url}`).toBe(401)
    }
  })

  it('losing the panel seat removes access immediately', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await assign(a.id, ids.interviewer3)
    expect((await i3.get(`/api/applications/${a.id}`)).status).toBe(200)
    await unassign(a.id, ids.interviewer3)
    expect((await i3.get(`/api/applications/${a.id}`)).status).toBe(404)
  })
})

describe('feedback', () => {
  it('an assigned interviewer leaves feedback that appears on the timeline with their name', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await assign(a.id, ids.interviewer1)
    const res = await i1.post(`/api/applications/${a.id}/feedback`).send({ body: '  Great communicator  ' })
    expect(res.status).toBe(201)
    const detail = (await recruiter.get(`/api/applications/${a.id}`)).body
    const fb = detail.events.find((e) => e.event_type === 'feedback')
    expect(fb).toMatchObject({ body: 'Great communicator', actor_id: ids.interviewer1, actor_role: 'interviewer' })
  })

  it('refuses feedback from an unassigned interviewer (404), a recruiter (403) and empty text (400)', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await assign(a.id, ids.interviewer1)
    expect((await i2.post(`/api/applications/${a.id}/feedback`).send({ body: 'hi' })).status).toBe(404)
    expect((await recruiter.post(`/api/applications/${a.id}/feedback`).send({ body: 'hi' })).status).toBe(403)
    for (const payload of [{}, { body: '   ' }, { body: 'x'.repeat(5001) }]) {
      expect((await i1.post(`/api/applications/${a.id}/feedback`).send(payload)).status).toBe(400)
    }
    expect((await eventsOf(a.id)).some((e) => e.event_type === 'feedback')).toBe(false)
  })
})
