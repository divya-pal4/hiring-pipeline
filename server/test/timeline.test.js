import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { addEvent, apiApplication, apiOpening, dbError, eventsOf, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, interviewer, opening, ids

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  interviewer = await loginAs(app, 'interviewer1@demo.test')
  opening = await apiOpening(recruiter)
  const { rows } = await pool.query('SELECT id, email FROM users')
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]))
})
afterAll(() => pool.end())

describe('the application timeline', () => {
  it('records every kind of action in chronological order with actors and stages', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await recruiter.patch(`/api/applications/${a.id}`).send({ source: 'Referral' })
    await recruiter.post(`/api/applications/${a.id}/panel`).send({ interviewer_id: ids.interviewer1 })
    await recruiter.post(`/api/applications/${a.id}/stage`).send({ stage: 'screening' })
    await interviewer.post(`/api/applications/${a.id}/feedback`).send({ body: 'Solid screen' })
    await recruiter.post(`/api/applications/${a.id}/reject`)
    await recruiter.post(`/api/applications/${a.id}/reinstate`)
    await recruiter.post(`/api/applications/${a.id}/stage`).send({ stage: 'interview' })
    await recruiter.delete(`/api/applications/${a.id}/panel/${ids.interviewer1}`)

    const { events } = (await recruiter.get(`/api/applications/${a.id}`)).body
    expect(events.map((e) => e.event_type)).toEqual([
      'created', 'details_updated', 'panel_assigned', 'stage_changed', 'feedback',
      'rejected', 'reinstated', 'stage_changed', 'panel_unassigned',
    ])
    const times = events.map((e) => new Date(e.created_at).getTime())
    expect(times).toEqual([...times].sort((x, y) => x - y)) // chronological
    expect(events.map((e) => e.id)).toEqual([...events.map((e) => e.id)].sort((x, y) => x - y))

    const byType = (t) => events.filter((e) => e.event_type === t)
    expect(events[0]).toMatchObject({ actor_name: 'Riya Recruiter', actor_role: 'recruiter', to_stage: 'applied' })
    expect(byType('stage_changed').map((e) => [e.from_stage, e.to_stage])).toEqual([['applied', 'screening'], ['screening', 'interview']])
    expect(byType('rejected')[0]).toMatchObject({ from_stage: 'screening' })
    expect(byType('reinstated')[0]).toMatchObject({ to_stage: 'screening' })
    expect(byType('feedback')[0]).toMatchObject({ actor_name: 'Ines Interviewer', actor_role: 'interviewer', body: 'Solid screen' })
    expect(byType('panel_assigned')[0]).toMatchObject({ subject_name: 'Ines Interviewer' })
    expect(byType('details_updated')[0].body).toBe('Updated: source')
  })

  it('an interviewer sees the timeline only for applications they are assigned to', async () => {
    const a = await apiApplication(recruiter, opening.id)
    expect((await interviewer.get(`/api/applications/${a.id}`)).status).toBe(404)
    await recruiter.post(`/api/applications/${a.id}/panel`).send({ interviewer_id: ids.interviewer1 })
    const res = await interviewer.get(`/api/applications/${a.id}`)
    expect(res.status).toBe(200)
    expect(res.body.events.map((e) => e.event_type)).toEqual(['created', 'panel_assigned'])
  })

  it('exposes no API to edit or delete events', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const [event] = await eventsOf(a.id)
    for (const method of ['post', 'put', 'patch', 'delete']) {
      for (const url of [`/api/applications/${a.id}/events`, `/api/applications/${a.id}/events/${event.id}`, `/api/events/${event.id}`]) {
        const res = await recruiter[method](url).send({ body: 'x' })
        expect(res.status, `${method} ${url}`).toBe(404)
      }
    }
    expect(await eventsOf(a.id)).toHaveLength(1)
  })

  it('database protections still hold: UPDATE, DELETE and TRUNCATE are refused for every event type', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await recruiter.post(`/api/applications/${a.id}/panel`).send({ interviewer_id: ids.interviewer1 })
    for (const e of await eventsOf(a.id)) {
      expect((await dbError(pool.query(`UPDATE application_events SET actor_id = actor_id WHERE id = $1`, [e.id]))).message).toMatch(/append-only/)
      expect((await dbError(pool.query('DELETE FROM application_events WHERE id = $1', [e.id]))).message).toMatch(/append-only/)
    }
    expect((await dbError(pool.query('TRUNCATE application_events'))).message).toMatch(/append-only/)
  })
})

describe('event shapes for the new types (migration 009)', () => {
  let a
  beforeAll(async () => {
    a = await apiApplication(recruiter, opening.id)
  })
  const add = (type, cols) => addEvent(a.id, ids.recruiter1, type, cols)
  const withSubject = (type, subject) =>
    pool.query(
      'INSERT INTO application_events (application_id, actor_id, event_type, subject_user_id) VALUES ($1,$2,$3,$4)',
      [a.id, ids.recruiter1, type, subject],
    )

  it('requires a subject user for panel events and forbids one elsewhere', async () => {
    expect((await dbError(add('panel_assigned'))).constraint).toBe('application_events_shape')
    expect((await dbError(withSubject('feedback', ids.interviewer1))).constraint).toBe('application_events_shape')
    expect((await dbError(withSubject('panel_assigned', 999999999))).code).toBe('23503')
    await withSubject('panel_unassigned', ids.interviewer1)
  })

  it('requires a non-blank body for details_updated', async () => {
    expect((await dbError(add('details_updated'))).constraint).toBe('application_events_shape')
    expect((await dbError(add('details_updated', { body: '  ' }))).constraint).toBe('application_events_shape')
    await add('details_updated', { body: 'Updated: notes' })
  })

  it('still rejects unknown types', async () => {
    expect((await dbError(add('hired_party'))).constraint).toBe('application_events_event_type_check')
  })
})
