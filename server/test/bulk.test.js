import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { STAGES } from '../src/pipeline.js'
import { apiApplication, apiOpening, eventsOf, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, interviewer, opening, ids

const bulk = (action, appIds, agent = recruiter) => agent.post('/api/applications/bulk').send({ action, ids: appIds })
const row = async (id) => (await pool.query('SELECT * FROM applications WHERE id = $1', [id])).rows[0]
const to = async (id, stage) => {
  for (const s of STAGES.slice(1, STAGES.indexOf(stage) + 1)) await recruiter.post(`/api/applications/${id}/stage`).send({ stage: s })
}
const fresh = async (stage = 'applied', o = opening) => {
  const a = await apiApplication(recruiter, o.id)
  await to(a.id, stage)
  return a
}
const byId = (res) => Object.fromEntries(res.body.results.map((r) => [r.id, r]))
const countEvents = async (appIds) => (await pool.query('SELECT count(*) FROM application_events WHERE application_id = ANY($1)', [appIds])).rows[0].count

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  interviewer = await loginAs(app, 'interviewer1@demo.test')
  opening = await apiOpening(recruiter)
  const { rows } = await pool.query('SELECT id, email FROM users')
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]))
})
afterAll(() => pool.end())

describe('bulk advance', () => {
  it('moves every eligible application exactly one stage and records one event each, by the recruiter', async () => {
    const [a, b, c] = [await fresh('applied'), await fresh('screening'), await fresh('offer')]
    const res = await bulk('advance', [a.id, b.id, c.id])
    expect(res.status).toBe(200)
    expect(res.body.action).toBe('advance')
    expect(res.body.summary).toEqual({ requested: 3, succeeded: 3, refused: 0, errors: 0 })
    const r = byId(res)
    expect(r[a.id]).toMatchObject({ status: 'succeeded', stage: 'screening', candidate_name: 'Cand', message: 'Moved from Applied to Screening.' })
    expect(r[b.id]).toMatchObject({ status: 'succeeded', stage: 'interview' })
    expect(r[c.id]).toMatchObject({ status: 'succeeded', stage: 'hired' })
    expect((await row(a.id)).stage).toBe('screening')

    const events = (await eventsOf(a.id)).filter((e) => e.event_type === 'stage_changed')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ from_stage: 'applied', to_stage: 'screening', actor_id: ids.recruiter1 })
    expect((await eventsOf(c.id)).filter((e) => e.event_type === 'stage_changed').at(-1)).toMatchObject({ from_stage: 'offer', to_stage: 'hired' })
  })

  it('never skips: each bulk call moves one step, however often it is repeated', async () => {
    const a = await fresh('applied')
    for (const expected of ['screening', 'interview', 'offer', 'hired']) {
      const res = await bulk('advance', [a.id])
      expect(res.body.results[0]).toMatchObject({ status: 'succeeded', stage: expected })
    }
    const refused = await bulk('advance', [a.id])
    expect(refused.body.results[0]).toMatchObject({ status: 'refused', code: 'FINAL_STAGE' })
    expect(refused.body.results[0].message).toMatch(/final stage/)
    const chain = (await eventsOf(a.id)).filter((e) => e.event_type === 'stage_changed').map((e) => [e.from_stage, e.to_stage])
    expect(chain).toEqual([['applied', 'screening'], ['screening', 'interview'], ['interview', 'offer'], ['offer', 'hired']])
  })

  it('refuses rejected applications, with the reason, and records nothing for them', async () => {
    const a = await fresh('screening')
    await recruiter.post(`/api/applications/${a.id}/reject`)
    const before = await countEvents([a.id])
    const res = await bulk('advance', [a.id])
    expect(res.status).toBe(200)
    expect(res.body.results[0]).toMatchObject({ id: a.id, status: 'refused', code: 'REJECTED' })
    expect(res.body.results[0].message).toMatch(/Reinstate/)
    expect(res.body.summary).toMatchObject({ succeeded: 0, refused: 1 })
    expect((await row(a.id)).stage).toBe('screening')
    expect(await countEvents([a.id])).toBe(before)
  })

  it('refuses applications of an archived opening and works again after restore', async () => {
    const o = await apiOpening(recruiter)
    const a = await fresh('applied', o)
    await recruiter.post(`/api/openings/${o.id}/archive`)
    const before = await countEvents([a.id])
    const refused = await bulk('advance', [a.id])
    expect(refused.body.results[0]).toMatchObject({ status: 'refused', code: 'OPENING_ARCHIVED' })
    expect(await countEvents([a.id])).toBe(before)
    await recruiter.post(`/api/openings/${o.id}/restore`)
    expect((await bulk('advance', [a.id])).body.results[0].status).toBe('succeeded')
  })
})

describe('bulk reject', () => {
  it('rejects applications from any stage (including Hired), keeping the stage, one event each', async () => {
    const apps = []
    for (const stage of STAGES) apps.push(await fresh(stage))
    const res = await bulk('reject', apps.map((a) => a.id))
    expect(res.body.summary).toEqual({ requested: 5, succeeded: 5, refused: 0, errors: 0 })
    for (const [i, a] of apps.entries()) {
      expect(byId(res)[a.id]).toMatchObject({ status: 'succeeded', stage: STAGES[i] })
      const rejectedEvent = (await eventsOf(a.id)).find((e) => e.event_type === 'rejected')
      expect(rejectedEvent).toMatchObject({ from_stage: STAGES[i], actor_id: ids.recruiter1 })
      const after = await row(a.id)
      expect(after.stage).toBe(STAGES[i])
      expect(after.rejected_at).not.toBeNull()
    }
  })

  it('refuses an already rejected application and an archived opening, creating no events', async () => {
    const o = await apiOpening(recruiter)
    const a = await fresh('interview')
    const b = await fresh('applied', o)
    await recruiter.post(`/api/applications/${a.id}/reject`)
    await recruiter.post(`/api/openings/${o.id}/archive`)
    const before = await countEvents([a.id, b.id])
    const res = await bulk('reject', [a.id, b.id])
    expect(byId(res)[a.id]).toMatchObject({ status: 'refused', code: 'ALREADY_REJECTED' })
    expect(byId(res)[b.id]).toMatchObject({ status: 'refused', code: 'OPENING_ARCHIVED' })
    expect(await countEvents([a.id, b.id])).toBe(before)
  })

  it('a bulk-rejected application is reinstated to its exact stage', async () => {
    const a = await fresh('offer')
    await bulk('reject', [a.id])
    const back = await recruiter.post(`/api/applications/${a.id}/reinstate`)
    expect(back.body.application).toMatchObject({ stage: 'offer', is_rejected: false })
  })
})

describe('independent results', () => {
  it('a mixed request reports each candidate separately; refusals do not undo or block the successes', async () => {
    const o = await apiOpening(recruiter)
    const ok1 = await fresh('applied')
    const rejected = await fresh('screening')
    await recruiter.post(`/api/applications/${rejected.id}/reject`)
    const hired = await fresh('hired')
    const archived = await fresh('applied', o)
    await recruiter.post(`/api/openings/${o.id}/archive`)
    const ok2 = await fresh('interview')
    const missing = 999999999
    const all = [ok1.id, rejected.id, hired.id, archived.id, missing, ok2.id]
    const eventsBefore = await countEvents(all)

    const res = await bulk('advance', all)
    expect(res.status).toBe(200)
    expect(res.body.results.map((r) => r.id)).toEqual(all) // same order as requested
    expect(res.body.summary).toEqual({ requested: 6, succeeded: 2, refused: 4, errors: 0 })
    const r = byId(res)
    expect(r[ok1.id]).toMatchObject({ status: 'succeeded', stage: 'screening' })
    expect(r[ok2.id]).toMatchObject({ status: 'succeeded', stage: 'offer' })
    expect(r[rejected.id]).toMatchObject({ status: 'refused', code: 'REJECTED' })
    expect(r[hired.id]).toMatchObject({ status: 'refused', code: 'FINAL_STAGE' })
    expect(r[archived.id]).toMatchObject({ status: 'refused', code: 'OPENING_ARCHIVED' })
    expect(r[missing]).toMatchObject({ status: 'refused', code: 'NOT_FOUND', candidate_name: null })
    for (const x of res.body.results) expect(x.message).toBeTruthy()

    // the successes are really saved, the refusals really untouched
    expect((await row(ok1.id)).stage).toBe('screening')
    expect((await row(ok2.id)).stage).toBe('offer')
    expect((await row(rejected.id)).stage).toBe('screening')
    expect((await row(hired.id)).stage).toBe('hired')
    expect((await row(archived.id)).stage).toBe('applied')
    expect(await countEvents(all)).toBe(eventsBefore + 2) // exactly one new event per success
  })

  it('processes a repeated id once', async () => {
    const a = await fresh('applied')
    const res = await bulk('advance', [a.id, a.id, a.id])
    expect(res.body.results).toHaveLength(1)
    expect((await row(a.id)).stage).toBe('screening')
  })

  it('an unexpected failure for one application is reported as an error and does not stop the others', async () => {
    const a = await fresh('applied')
    const broken = await fresh('applied')
    const c = await fresh('applied')
    await pool.query(`
      CREATE FUNCTION test_fail_bulk() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated database failure'; END; $$;
      CREATE TRIGGER test_fail_bulk BEFORE INSERT ON application_events
        FOR EACH ROW WHEN (NEW.application_id = ${broken.id} AND NEW.event_type = 'stage_changed') EXECUTE FUNCTION test_fail_bulk();`)
    try {
      const res = await bulk('advance', [a.id, broken.id, c.id])
      expect(res.status).toBe(200)
      expect(res.body.summary).toEqual({ requested: 3, succeeded: 2, refused: 0, errors: 1 })
      expect(byId(res)[broken.id]).toMatchObject({ status: 'error', code: 'INTERNAL_ERROR' })
      expect(JSON.stringify(res.body)).not.toMatch(/simulated|trigger/i)
      expect((await row(broken.id)).stage).toBe('applied') // rolled back: no half-change
      expect((await eventsOf(broken.id)).filter((e) => e.event_type === 'stage_changed')).toHaveLength(0)
      expect((await row(a.id)).stage).toBe('screening')
      expect((await row(c.id)).stage).toBe('screening')
    } finally {
      await pool.query('DROP TRIGGER test_fail_bulk ON application_events; DROP FUNCTION test_fail_bulk()')
    }
  })

  it('two bulk requests at once still leave a valid one-step history for every application', async () => {
    const apps = [await fresh('applied'), await fresh('applied'), await fresh('screening')]
    const appIds = apps.map((a) => a.id)
    const [r1, r2] = await Promise.all([bulk('advance', appIds), bulk('advance', appIds)])
    expect([r1.status, r2.status]).toEqual([200, 200])
    for (const a of apps) {
      let expected = a.id === apps[2].id ? 'screening' : 'applied'
      const changes = (await eventsOf(a.id)).filter((e) => e.event_type === 'stage_changed')
      for (const e of changes.slice(a.id === apps[2].id ? 1 : 0)) {
        expect(e.from_stage).toBe(expected)
        expect(STAGES.indexOf(e.to_stage)).toBe(STAGES.indexOf(e.from_stage) + 1)
        expected = e.to_stage
      }
      expect((await row(a.id)).stage).toBe(expected)
    }
    // both requests succeeded for each application: two steps from where it started
    expect((await row(apps[0].id)).stage).toBe('interview')
    expect((await row(apps[2].id)).stage).toBe('offer')
  })
})

describe('request validation and permissions', () => {
  it('rejects malformed or oversized requests (400) and changes nothing', async () => {
    const a = await fresh('applied')
    const tooMany = Array.from({ length: 101 }, (_, i) => i + 1)
    const bad = [
      {},
      { action: 'advance' },
      { ids: [a.id] },
      { action: 'delete', ids: [a.id] },
      { action: 'ADVANCE', ids: [a.id] },
      { action: 'advance', ids: [] },
      { action: 'advance', ids: a.id },
      { action: 'advance', ids: 'all' },
      { action: 'advance', ids: [a.id, 'x'] },
      { action: 'advance', ids: [a.id, -1] },
      { action: 'advance', ids: [a.id, 1.5] },
      { action: 'advance', ids: [a.id, null] },
      { action: 'advance', ids: tooMany },
      { action: 'advance', ids: [a.id], stage: 'hired' }, // cannot choose a stage in bulk
      { action: 'advance', ids: [a.id], actor_id: 1 },
    ]
    for (const body of bad) {
      const res = await recruiter.post('/api/applications/bulk').send(body)
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400)
    }
    expect((await row(a.id)).stage).toBe('applied')
  })

  it('accepts exactly 100 ids', async () => {
    const res = await bulk('advance', Array.from({ length: 100 }, (_, i) => 900000000 + i))
    expect(res.status).toBe(200)
    expect(res.body.summary).toMatchObject({ requested: 100, succeeded: 0, refused: 100 })
  })

  it('refuses interviewers with 403 and changes nothing, even for applications on their own panel', async () => {
    const a = await fresh('applied')
    await recruiter.post(`/api/applications/${a.id}/panel`).send({ interviewer_id: ids.interviewer1 })
    const before = await countEvents([a.id])
    for (const action of ['advance', 'reject']) {
      expect((await bulk(action, [a.id], interviewer)).status).toBe(403)
    }
    expect((await row(a.id)).stage).toBe('applied')
    expect((await row(a.id)).rejected_at).toBeNull()
    expect(await countEvents([a.id])).toBe(before)
  })

  it('401 when signed out', async () => {
    expect((await request(app).post('/api/applications/bulk').send({ action: 'advance', ids: [1] })).status).toBe(401)
  })
})
