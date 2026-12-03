import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { STAGES } from '../src/pipeline.js'
import { apiApplication, apiOpening, eventsOf, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, interviewer, opening, recruiterId

const stage = (id, to) => recruiter.post(`/api/applications/${id}/stage`).send({ stage: to })
const reject = (id) => recruiter.post(`/api/applications/${id}/reject`)
const reinstate = (id) => recruiter.post(`/api/applications/${id}/reinstate`)
const row = async (id) => (await pool.query('SELECT * FROM applications WHERE id = $1', [id])).rows[0]
const types = async (id) => (await eventsOf(id)).map((e) => e.event_type)
const advanceTo = async (id, target) => {
  for (const s of STAGES.slice(1, STAGES.indexOf(target) + 1)) expect((await stage(id, s)).status).toBe(200)
}

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  interviewer = await loginAs(app, 'interviewer1@demo.test')
  opening = await apiOpening(recruiter)
  recruiterId = (await pool.query(`SELECT id FROM users WHERE email = 'recruiter1@demo.test'`)).rows[0].id
})
afterAll(() => pool.end())

describe('forward transitions', () => {
  it('walks Applied -> Screening -> Interview -> Offer -> Hired, one event per step with old and new stage and the actor', async () => {
    const a = await apiApplication(recruiter, opening.id)
    for (let i = 1; i < STAGES.length; i++) {
      const res = await stage(a.id, STAGES[i])
      expect(res.status).toBe(200)
      expect(res.body.application.stage).toBe(STAGES[i])
      expect(res.body.application.next_stage).toBe(STAGES[i + 1] ?? null)
    }
    const changes = (await eventsOf(a.id)).filter((e) => e.event_type === 'stage_changed')
    expect(changes.map((e) => [e.from_stage, e.to_stage])).toEqual([
      ['applied', 'screening'], ['screening', 'interview'], ['interview', 'offer'], ['offer', 'hired'],
    ])
    expect(changes.every((e) => e.actor_id === recruiterId)).toBe(true)
  })

  it('resets stage_entered_at when entering a new stage', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const before = (await row(a.id)).stage_entered_at
    await stage(a.id, 'screening')
    const after = (await row(a.id)).stage_entered_at
    expect(after.getTime()).toBeGreaterThan(before.getTime())
    const changed = (await eventsOf(a.id)).find((e) => e.event_type === 'stage_changed')
    expect(changed.created_at.getTime()).toBe(after.getTime()) // same instant as the event
  })
})

describe('refused transitions', () => {
  const expectRefused = async (id, target, status, code, messagePattern) => {
    const eventsBefore = (await eventsOf(id)).length
    const stateBefore = await row(id)
    const res = await stage(id, target)
    expect(res.status).toBe(status)
    expect(res.body.code).toBe(code)
    expect(res.body.error).toMatch(messagePattern)
    // a refusal changes nothing and records nothing
    expect((await eventsOf(id)).length).toBe(eventsBefore)
    const stateAfter = await row(id)
    expect(stateAfter.stage).toBe(stateBefore.stage)
    expect(stateAfter.stage_entered_at.getTime()).toBe(stateBefore.stage_entered_at.getTime())
  }

  it('refuses to skip a stage forward, explaining what the next stage is', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await stage(a.id, 'screening')
    await expectRefused(a.id, 'offer', 409, 'SKIPPED_STAGE', /Cannot skip from Screening to Offer\. The next stage is Interview\./)
    await expectRefused(a.id, 'hired', 409, 'SKIPPED_STAGE', /next stage is Interview/)
  })

  it('refuses to jump to Hired before Offer', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await advanceTo(a.id, 'interview')
    await expectRefused(a.id, 'hired', 409, 'SKIPPED_STAGE', /Cannot skip from Interview to Hired\. The next stage is Offer\./)
  })

  it('refuses backward moves', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await advanceTo(a.id, 'offer')
    await expectRefused(a.id, 'applied', 409, 'BACKWARDS', /Cannot move backwards from Offer to Applied/)
    await expectRefused(a.id, 'interview', 409, 'BACKWARDS', /backwards/)
  })

  it('refuses a move to the stage it is already in', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await expectRefused(a.id, 'applied', 409, 'ALREADY_IN_STAGE', /already in Applied/)
  })

  it('refuses to move on from Hired', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await advanceTo(a.id, 'hired')
    await expectRefused(a.id, 'offer', 409, 'BACKWARDS', /backwards/)
    await expectRefused(a.id, 'hired', 409, 'ALREADY_IN_STAGE', /already in Hired/)
  })

  it('rejects an unknown stage name, and "rejected" as a stage, with 400', async () => {
    const a = await apiApplication(recruiter, opening.id)
    for (const payload of [{ stage: 'rejected' }, { stage: 'nonsense' }, {}, { stage: 'screening', extra: 1 }]) {
      expect((await recruiter.post(`/api/applications/${a.id}/stage`).send(payload)).status, JSON.stringify(payload)).toBe(400)
    }
  })

  it('interviewers cannot change stage (403) and unauthenticated users get 401', async () => {
    const a = await apiApplication(recruiter, opening.id)
    expect((await interviewer.post(`/api/applications/${a.id}/stage`).send({ stage: 'screening' })).status).toBe(403)
    expect((await request(app).post(`/api/applications/${a.id}/stage`).send({ stage: 'screening' })).status).toBe(401)
    expect((await row(a.id)).stage).toBe('applied')
  })
})

describe('rejection and reinstatement', () => {
  it.each(STAGES)('rejecting from %s keeps the stage, records the event, and reinstating restores that exact stage', async (target) => {
    const a = await apiApplication(recruiter, opening.id)
    await advanceTo(a.id, target)

    const rejected = await reject(a.id)
    expect(rejected.status).toBe(200)
    expect(rejected.body.application).toMatchObject({ stage: target, is_rejected: true, next_stage: null })
    const rejectedEvent = (await eventsOf(a.id)).find((e) => e.event_type === 'rejected')
    expect(rejectedEvent).toMatchObject({ from_stage: target, to_stage: null, actor_id: recruiterId })

    const back = await reinstate(a.id)
    expect(back.status).toBe(200)
    expect(back.body.application).toMatchObject({ stage: target, is_rejected: false, rejected_at: null })
    const reinstatedEvent = (await eventsOf(a.id)).find((e) => e.event_type === 'reinstated')
    expect(reinstatedEvent).toMatchObject({ to_stage: target, from_stage: null, actor_id: recruiterId })
  })

  it('a rejected application cannot advance until reinstated', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await stage(a.id, 'screening')
    await reject(a.id)
    const before = (await eventsOf(a.id)).length
    const res = await stage(a.id, 'interview')
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('REJECTED')
    expect(res.body.error).toMatch(/Reinstate/)
    expect((await eventsOf(a.id)).length).toBe(before)

    await reinstate(a.id)
    expect((await stage(a.id, 'interview')).status).toBe(200)
  })

  it('refuses double rejection and reinstating an application that is not rejected, without extra events', async () => {
    const a = await apiApplication(recruiter, opening.id)
    expect((await reinstate(a.id)).body.code).toBe('NOT_REJECTED')
    await reject(a.id)
    const again = await reject(a.id)
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('ALREADY_REJECTED')
    expect(await types(a.id)).toEqual(['created', 'rejected'])
  })

  it('handles repeated reject / reinstate cycles, always returning to the same stage', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await advanceTo(a.id, 'interview')
    for (let i = 0; i < 3; i++) {
      expect((await reject(a.id)).status).toBe(200)
      const back = await reinstate(a.id)
      expect(back.body.application.stage).toBe('interview')
    }
    expect(await types(a.id)).toEqual([
      'created', 'stage_changed', 'stage_changed', 'rejected', 'reinstated', 'rejected', 'reinstated', 'rejected', 'reinstated',
    ])
  })

  it('reinstating resets stage_entered_at, rejecting does not', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await stage(a.id, 'screening')
    const entered = (await row(a.id)).stage_entered_at
    await reject(a.id)
    expect((await row(a.id)).stage_entered_at.getTime()).toBe(entered.getTime())
    await reinstate(a.id)
    expect((await row(a.id)).stage_entered_at.getTime()).toBeGreaterThan(entered.getTime())
  })

  it('unrelated edits do not reset stage_entered_at', async () => {
    const a = await apiApplication(recruiter, opening.id)
    await stage(a.id, 'screening')
    const entered = (await row(a.id)).stage_entered_at
    await recruiter.patch(`/api/applications/${a.id}`).send({ notes: 'edit' })
    expect((await row(a.id)).stage_entered_at.getTime()).toBe(entered.getTime())
  })

  it('interviewers cannot reject or reinstate (403)', async () => {
    const a = await apiApplication(recruiter, opening.id)
    expect((await interviewer.post(`/api/applications/${a.id}/reject`)).status).toBe(403)
    await reject(a.id)
    expect((await interviewer.post(`/api/applications/${a.id}/reinstate`)).status).toBe(403)
    expect((await row(a.id)).rejected_at).not.toBeNull()
  })
})

describe('archived openings', () => {
  it('block stage changes, rejection and reinstatement, and allow them again after restore', async () => {
    const o = await apiOpening(recruiter)
    const a = await apiApplication(recruiter, o.id)
    const b = await apiApplication(recruiter, o.id)
    await reject(b.id)
    await recruiter.post(`/api/openings/${o.id}/archive`)

    const before = (await eventsOf(a.id)).length + (await eventsOf(b.id)).length
    for (const res of [await stage(a.id, 'screening'), await reject(a.id), await reinstate(b.id)]) {
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('OPENING_ARCHIVED')
    }
    expect((await eventsOf(a.id)).length + (await eventsOf(b.id)).length).toBe(before)
    expect((await row(a.id)).stage).toBe('applied')
    expect((await row(b.id)).rejected_at).not.toBeNull()

    await recruiter.post(`/api/openings/${o.id}/restore`)
    expect((await stage(a.id, 'screening')).status).toBe(200)
  })
})

describe('concurrency', () => {
  it('ten simultaneous identical advances: exactly one wins, one event, the rest are refused', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const results = await Promise.all(Array.from({ length: 10 }, () => stage(a.id, 'screening')))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect(results.filter((r) => r.status === 409)).toHaveLength(9)
    expect(await types(a.id)).toEqual(['created', 'stage_changed'])
    expect((await row(a.id)).stage).toBe('screening')
  })

  it('simultaneous mixed targets (including skips): history stays a valid one-step chain matching the final stage', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const targets = ['hired', 'offer', 'screening', 'interview', 'screening', 'offer', 'hired', 'interview', 'applied', 'screening']
    const results = await Promise.all(targets.map((t) => stage(a.id, t)))
    const wins = results.filter((r) => r.status === 200).length
    expect(results.filter((r) => ![200, 409].includes(r.status))).toEqual([])

    const changes = (await eventsOf(a.id)).filter((e) => e.event_type === 'stage_changed')
    expect(changes).toHaveLength(wins)
    let expected = 'applied'
    for (const e of changes) {
      expect(e.from_stage).toBe(expected) // every event starts where the previous one ended
      expect(STAGES.indexOf(e.to_stage)).toBe(STAGES.indexOf(e.from_stage) + 1) // and only moves one step
      expected = e.to_stage
    }
    expect((await row(a.id)).stage).toBe(expected)
  })

  it('simultaneous rejects: exactly one rejected event', async () => {
    const a = await apiApplication(recruiter, opening.id)
    const results = await Promise.all(Array.from({ length: 8 }, () => reject(a.id)))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    expect((await types(a.id)).filter((t) => t === 'rejected')).toHaveLength(1)
  })

  it('reject racing with advance never leaves an advance recorded after the rejection', async () => {
    for (let i = 0; i < 5; i++) {
      const a = await apiApplication(recruiter, opening.id)
      await Promise.all([reject(a.id), stage(a.id, 'screening')])
      const events = await types(a.id)
      const rejectedAt = events.indexOf('rejected')
      expect(rejectedAt).toBeGreaterThan(-1)
      const finalApp = await row(a.id)
      expect(finalApp.rejected_at).not.toBeNull()
      // stage on the row always matches the last stage_changed event (or 'applied' if the advance lost the race)
      const changes = (await eventsOf(a.id)).filter((e) => e.event_type === 'stage_changed')
      expect(finalApp.stage).toBe(changes.at(-1)?.to_stage ?? 'applied')
      const rejectedEvent = (await eventsOf(a.id)).find((e) => e.event_type === 'rejected')
      expect(rejectedEvent.from_stage).toBe(finalApp.stage) // the rejection remembers the true stage
    }
  })

  it('an archive racing with an advance cannot leave a stage change on an archived opening afterwards', async () => {
    const o = await apiOpening(recruiter)
    const a = await apiApplication(recruiter, o.id)
    await Promise.all([recruiter.post(`/api/openings/${o.id}/archive`), stage(a.id, 'screening')])
    // whichever won, afterwards the opening is archived and further moves are refused
    expect((await stage(a.id, 'interview')).status).toBe(409)
  })
})
