import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { countAlerts, dismissAlert, listAlerts } from '../src/alerts.js'
import { pool } from '../src/db.js'
import { moveToStage, reinstateApplication, rejectApplication } from '../src/pipeline.js'
import { HttpError } from '../src/tx.js'
import { seedUsers } from '../src/seed.js'
import { loginAs, TEST_PASSWORD } from './helpers.js'
import { daysBefore, hoursBefore, NOW, sqlApplication, sqlArchive, sqlOpening } from './fixtures.js'

const app = createApp()
let recruiter, interviewer, ids, opening

const R = () => ids.recruiter1
const dismissals = async (applicationId) =>
  (await pool.query('SELECT * FROM alert_dismissals WHERE application_id = $1 ORDER BY stage_entered_at', [applicationId])).rows
// the alerts of ONE opening (the fixtures of one test), as [application_id]
const alertIds = async (o, now = NOW) => (await listAlerts(now)).alerts.filter((a) => a.opening_id === o.id).map((a) => a.application_id)
// simulate "days later" for an application: move its stage entry into the past
const setStageEntered = (id, when) => pool.query('UPDATE applications SET stage_entered_at = $2 WHERE id = $1', [id, when])

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  interviewer = await loginAs(app, 'interviewer1@demo.test')
  const { rows } = await pool.query('SELECT id, email FROM users')
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]))
})
afterAll(() => pool.end())

describe('who is stalled (fixed clock: 2020-03-18T12:00:00Z)', () => {
  beforeAll(async () => {
    opening = await sqlOpening(R(), 'Stall rules')
  })

  it('exactly 10 days in a stage is NOT stalled; one second more is', async () => {
    const o = await sqlOpening(R(), 'Threshold')
    const exactly = await sqlApplication(o.id, R(), { stageEnteredAt: hoursBefore(NOW, 240) })
    const justOver = await sqlApplication(o.id, R(), { stageEnteredAt: new Date(hoursBefore(NOW, 240).getTime() - 1000) })
    const justUnder = await sqlApplication(o.id, R(), { stageEnteredAt: new Date(hoursBefore(NOW, 240).getTime() + 1000) })
    expect(await alertIds(o)).toEqual([justOver.id])
    expect(await alertIds(o)).not.toContain(exactly.id)
    expect(await alertIds(o)).not.toContain(justUnder.id)
  })

  it('reports candidate, opening, stage, stage entry and whole days stalled', async () => {
    const o = await sqlOpening(R(), 'Fields')
    const entered = daysBefore(NOW, 14.5)
    const a = await sqlApplication(o.id, R(), { name: 'Stalled Sam', stage: 'interview', stageEnteredAt: entered })
    const alert = (await listAlerts(NOW)).alerts.find((x) => x.application_id === a.id)
    expect(alert).toMatchObject({
      application_id: a.id, candidate_name: 'Stalled Sam', opening_id: o.id, opening_title: 'Fields', stage: 'interview', days_stalled: 14,
    })
    expect(new Date(alert.stage_entered_at).toISOString()).toBe(entered.toISOString())
  })

  it('shows 10 days for a just-over-10-day stall and counts whole days after that', async () => {
    const o = await sqlOpening(R(), 'Days')
    const a = await sqlApplication(o.id, R(), { stageEnteredAt: new Date(hoursBefore(NOW, 240).getTime() - 1000) })
    const b = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 11) })
    const list = (await listAlerts(NOW)).alerts
    expect(list.find((x) => x.application_id === a.id).days_stalled).toBe(10)
    expect(list.find((x) => x.application_id === b.id).days_stalled).toBe(11)
  })

  it('uses the time the application entered its stage, not when it was received', async () => {
    const o = await sqlOpening(R(), 'Stage entry wins')
    // created_at far from the dashboard test's 2020 windows, so these rows never leak into its weekly counts
    const oldButMoved = await sqlApplication(o.id, R(), { createdAt: new Date('2010-01-01T00:00:00Z'), stageEnteredAt: daysBefore(NOW, 2) })
    const newButStuck = await sqlApplication(o.id, R(), { createdAt: new Date('2010-01-02T00:00:00Z'), stageEnteredAt: daysBefore(NOW, 12) })
    expect(await alertIds(o)).toEqual([newButStuck.id])
    expect(await alertIds(o)).not.toContain(oldButMoved.id)
  })

  it('ignores rejected applications and applications of archived openings', async () => {
    const o = await sqlOpening(R(), 'Exclusions')
    const arch = await sqlOpening(R(), 'Exclusions archived')
    const live = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 20) })
    await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 20), rejected: true })
    const inArchived = await sqlApplication(arch.id, R(), { stageEnteredAt: daysBefore(NOW, 20) })
    await sqlArchive(arch.id)
    expect(await alertIds(o)).toEqual([live.id])
    expect(await alertIds(arch)).toEqual([])
    // restoring the opening brings its alert back
    await pool.query('UPDATE job_openings SET archived_at = NULL WHERE id = $1', [arch.id])
    expect(await alertIds(arch)).toEqual([inArchived.id])
  })

  it('never alerts for Hired: a candidate at the end of the pipeline is not stalled, however long they have been there', async () => {
    const o = await sqlOpening(R(), 'Hired is final')
    const hired = await sqlApplication(o.id, R(), { stage: 'hired', stageEnteredAt: daysBefore(NOW, 60) })
    const offer = await sqlApplication(o.id, R(), { stage: 'offer', stageEnteredAt: daysBefore(NOW, 60) }) // same age, one stage earlier
    expect(await alertIds(o)).toEqual([offer.id]) // Offer still alerts, Hired does not
    const withHired = await countAlerts(NOW)
    await pool.query("UPDATE applications SET stage = 'hired' WHERE id = $1", [offer.id]) // the moment it reaches Hired the alert goes away
    expect(await alertIds(o)).toEqual([])
    expect(await countAlerts(NOW)).toBe(withHired - 1)
    expect(hired.stage).toBe('hired')
  })

  it('a Hired application that was rejected and reinstated still never alerts, and there is nothing to dismiss', async () => {
    const o = await sqlOpening(R(), 'Hired reinstated')
    const a = await sqlApplication(o.id, R(), { stage: 'hired', stageEnteredAt: daysBefore(NOW, 30) })
    await rejectApplication(a.id, R())
    await reinstateApplication(a.id, R())
    await setStageEntered(a.id, daysBefore(NOW, 30))
    expect(await alertIds(o)).toEqual([])
    const err = await dismissAlert(a.id, R(), NOW).catch((e) => e)
    expect([err.status, err.code]).toEqual([409, 'NO_ACTIVE_ALERT'])
    expect(await dismissals(a.id)).toHaveLength(0)
  })

  it('lists the longest stalled first, breaking ties by application id', async () => {
    const o = await sqlOpening(R(), 'Ordering')
    const d15 = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 15) })
    const d40 = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 40) })
    const d12 = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 12) })
    const tieA = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 30) })
    const tieB = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 30) })
    expect(await alertIds(o)).toEqual([d40.id, tieA.id, tieB.id, d15.id, d12.id])
  })

  it('count is the full number of open alerts, and a limit only shortens the list', async () => {
    const o = await sqlOpening(R(), 'Counting')
    for (let n = 0; n < 4; n++) await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 20 + n) })
    const full = await listAlerts(NOW)
    const preview = await listAlerts(NOW, 2)
    expect(preview.alerts).toHaveLength(2)
    expect(preview.count).toBe(full.count)
    expect(await countAlerts(NOW)).toBe(full.count)
    expect(preview.alerts.map((a) => a.application_id)).toEqual(full.alerts.slice(0, 2).map((a) => a.application_id))
  })
})

describe('dismissing and recurrence (fixed clock)', () => {
  it('a dismissal hides only the alert for the current stage entry', async () => {
    const o = await sqlOpening(R(), 'Dismiss')
    const a = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 12) })
    const other = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 13) })
    expect(await alertIds(o)).toEqual([other.id, a.id])

    expect(await dismissAlert(a.id, R(), NOW)).toEqual({ dismissed: true, already_dismissed: false })
    expect(await alertIds(o)).toEqual([other.id]) // a is hidden, the other one is not
    const rows = await dismissals(a.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ application_id: a.id, stage: 'applied', dismissed_by: R() })
    expect(new Date(rows[0].stage_entered_at).getTime()).toBe(daysBefore(NOW, 12).getTime())
  })

  it('after a stage change the old dismissal does not hide the next stall: the alert comes back', async () => {
    const o = await sqlOpening(R(), 'Advance recurrence')
    const a = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 12) })
    await dismissAlert(a.id, R(), NOW)
    expect(await alertIds(o)).toEqual([])

    await moveToStage(a.id, 'screening', R()) // the real transition: resets stage_entered_at to the real time
    expect(await alertIds(o)).toEqual([]) // fresh stage: not stalled, nothing to show

    await setStageEntered(a.id, daysBefore(NOW, 11)) // "11 days pass in Screening"
    expect(await alertIds(o)).toEqual([a.id])
    const alert = (await listAlerts(NOW)).alerts.find((x) => x.application_id === a.id)
    expect(alert).toMatchObject({ stage: 'screening', days_stalled: 11 })

    // dismissing the new alert adds a second row; the first is still there
    await dismissAlert(a.id, R(), NOW)
    expect(await alertIds(o)).toEqual([])
    const rows = await dismissals(a.id)
    expect(rows.map((r) => r.stage)).toEqual(['applied', 'screening'])
  })

  it('after reinstatement the application gets a fresh stall clock, so it can alert again in the same stage', async () => {
    const o = await sqlOpening(R(), 'Reinstate recurrence')
    const a = await sqlApplication(o.id, R(), { stage: 'interview', stageEnteredAt: daysBefore(NOW, 12) })
    await dismissAlert(a.id, R(), NOW)
    expect(await alertIds(o)).toEqual([])

    await rejectApplication(a.id, R())
    expect(await alertIds(o)).toEqual([]) // rejected: no alerts at all
    await reinstateApplication(a.id, R()) // new stage_entered_at = the real time
    expect(await alertIds(o)).toEqual([]) // just reinstated: not stalled, and the old dismissal is irrelevant

    await setStageEntered(a.id, daysBefore(NOW, 10.5))
    expect(await alertIds(o)).toEqual([a.id]) // stalled again: the old dismissal (a different timestamp) does not suppress it
    expect((await dismissals(a.id))).toHaveLength(1)
  })

  it('rejecting without reinstating keeps the old dismissal valid but irrelevant, and never deletes it', async () => {
    const o = await sqlOpening(R(), 'History kept')
    const a = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 12) })
    await dismissAlert(a.id, R(), NOW)
    await rejectApplication(a.id, R())
    expect(await dismissals(a.id)).toHaveLength(1)
  })

  it('dismissing twice is safe: the second call reports it was already dismissed and adds nothing', async () => {
    const o = await sqlOpening(R(), 'Twice')
    const a = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 12) })
    expect((await dismissAlert(a.id, R(), NOW)).already_dismissed).toBe(false)
    expect(await dismissAlert(a.id, R(), NOW)).toEqual({ dismissed: true, already_dismissed: true })
    expect(await dismissals(a.id)).toHaveLength(1)
  })

  it('refuses to dismiss when there is no alert: not stalled (even at exactly 10 days), rejected, archived, or unknown', async () => {
    const o = await sqlOpening(R(), 'No alert')
    const arch = await sqlOpening(R(), 'No alert archived')
    const fresh = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 3) })
    const exactly = await sqlApplication(o.id, R(), { stageEnteredAt: hoursBefore(NOW, 240) })
    const rejected = await sqlApplication(o.id, R(), { stageEnteredAt: daysBefore(NOW, 30), rejected: true })
    const inArchived = await sqlApplication(arch.id, R(), { stageEnteredAt: daysBefore(NOW, 30) })
    await sqlArchive(arch.id)
    for (const a of [fresh, exactly, rejected, inArchived]) {
      const err = await dismissAlert(a.id, R(), NOW).catch((e) => e)
      expect(err).toBeInstanceOf(HttpError)
      expect([err.status, err.code]).toEqual([409, 'NO_ACTIVE_ALERT'])
      expect(await dismissals(a.id)).toHaveLength(0)
    }
    const missing = await dismissAlert(999999999, R(), NOW).catch((e) => e)
    expect([missing.status, missing.code]).toEqual([404, 'NOT_FOUND'])
  })
})

describe('timestamp precision', () => {
  // Real stage_entered_at values come from clock_timestamp() and have MICROseconds; a JavaScript Date has only
  // milliseconds. A dismissal that rounded the timestamp would never match the application again.
  it('a dismissal matches an application whose stage_entered_at has microseconds, and survives repeating', async () => {
    const o = await sqlOpening(R(), 'Microseconds')
    const a = await sqlApplication(o.id, R())
    await pool.query(
      `UPDATE applications SET stage_entered_at = date_trunc('second', $2::timestamptz) - interval '11 days' + interval '123456 microseconds' WHERE id = $1`,
      [a.id, NOW],
    )
    expect(await alertIds(o)).toEqual([a.id])

    expect(await dismissAlert(a.id, R(), NOW)).toEqual({ dismissed: true, already_dismissed: false })
    expect(await alertIds(o)).toEqual([]) // hidden: the stored copy equals the application's exact timestamp
    expect(await dismissAlert(a.id, R(), NOW)).toEqual({ dismissed: true, already_dismissed: true })
    expect(await dismissals(a.id)).toHaveLength(1)

    const { rows } = await pool.query(
      'SELECT (d.stage_entered_at = a.stage_entered_at) AS identical FROM alert_dismissals d JOIN applications a ON a.id = d.application_id WHERE a.id = $1',
      [a.id],
    )
    expect(rows).toEqual([{ identical: true }])
  })

  it('works for a stage entry produced by a real transition (clock_timestamp), end to end through the API', async () => {
    const o = await sqlOpening(R(), 'Real timestamp')
    const a = await sqlApplication(o.id, R())
    await moveToStage(a.id, 'screening', R()) // stage_entered_at = clock_timestamp() with microseconds
    await pool.query("UPDATE applications SET stage_entered_at = stage_entered_at - interval '11 days' WHERE id = $1", [a.id]) // keeps the microseconds
    const before = (await recruiter.get('/api/alerts')).body
    expect(before.alerts.map((x) => x.application_id)).toContain(a.id)
    await recruiter.post(`/api/alerts/${a.id}/dismiss`)
    const after = (await recruiter.get('/api/alerts')).body
    expect(after.alerts.map((x) => x.application_id)).not.toContain(a.id)
    expect(after.count).toBe(before.count - 1)
  })
})

describe('alert API (real clock, permissions, concurrency)', () => {
  const stalledNow = async (o, days = 11, extra = {}) =>
    sqlApplication(o.id, R(), { stageEnteredAt: new Date(Date.now() - days * 86_400_000), ...extra })

  it('GET /api/alerts returns the count and the alerts, longest stalled first, and ?limit shortens the list', async () => {
    const o = await sqlOpening(R(), 'API list')
    const old = await stalledNow(o, 30)
    const newer = await stalledNow(o, 12)
    const res = await recruiter.get('/api/alerts')
    expect(res.status).toBe(200)
    expect(res.body.count).toBeGreaterThanOrEqual(2)
    expect(res.body.count).toBe(res.body.alerts.length)
    const mine = res.body.alerts.filter((a) => a.opening_id === o.id)
    expect(mine.map((a) => a.application_id)).toEqual([old.id, newer.id])
    expect(mine[0]).toMatchObject({ candidate_name: expect.any(String), opening_title: 'API list', stage: 'applied', days_stalled: 30 })
    const days = res.body.alerts.map((a) => a.days_stalled)
    expect(days).toEqual([...days].sort((x, y) => y - x))

    const limited = await recruiter.get('/api/alerts?limit=1')
    expect(limited.body.alerts).toHaveLength(1)
    expect(limited.body.count).toBe(res.body.count)
    for (const bad of ['limit=0', 'limit=101', 'limit=abc', 'limit=1.5', 'offset=1']) {
      expect((await recruiter.get(`/api/alerts?${bad}`)).status, bad).toBe(400)
    }
  })

  it('GET /api/alerts/count matches the list, and dismissing lowers it by exactly one', async () => {
    const o = await sqlOpening(R(), 'API count')
    const a = await stalledNow(o)
    const before = (await recruiter.get('/api/alerts/count')).body.count
    expect(before).toBe((await recruiter.get('/api/alerts')).body.count)

    const res = await recruiter.post(`/api/alerts/${a.id}/dismiss`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ dismissed: true, already_dismissed: false })
    expect((await recruiter.get('/api/alerts/count')).body.count).toBe(before - 1)
    expect((await recruiter.get('/api/alerts')).body.alerts.map((x) => x.application_id)).not.toContain(a.id)
  })

  it('records who dismissed it, and there is no way to delete or undo a dismissal', async () => {
    const o = await sqlOpening(R(), 'API history')
    const a = await stalledNow(o)
    await loginAs(app, 'recruiter2@demo.test').then((r2) => r2.post(`/api/alerts/${a.id}/dismiss`))
    expect((await dismissals(a.id))[0].dismissed_by).toBe(ids.recruiter2)
    for (const [method, url] of [['delete', `/api/alerts/${a.id}/dismiss`], ['delete', `/api/alerts/${a.id}`], ['put', `/api/alerts/${a.id}/dismiss`], ['patch', `/api/alerts/${a.id}`]]) {
      expect((await recruiter[method](url)).status, `${method} ${url}`).toBe(404)
    }
    expect(await dismissals(a.id)).toHaveLength(1)
  })

  it('ten simultaneous dismissals all succeed and leave exactly one record', async () => {
    const o = await sqlOpening(R(), 'API concurrency')
    const a = await stalledNow(o)
    const results = await Promise.all(Array.from({ length: 10 }, () => recruiter.post(`/api/alerts/${a.id}/dismiss`)))
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200))
    expect(results.filter((r) => r.body.already_dismissed === false)).toHaveLength(1)
    expect(await dismissals(a.id)).toHaveLength(1)
  })

  it('a dismissal racing with a stage change never hides the alert of the new stage', async () => {
    for (let n = 0; n < 5; n++) {
      const o = await sqlOpening(R(), `API race ${n}`)
      const a = await stalledNow(o)
      await Promise.all([recruiter.post(`/api/alerts/${a.id}/dismiss`), moveToStage(a.id, 'screening', R())])
      const app_ = (await pool.query('SELECT stage, stage_entered_at FROM applications WHERE id = $1', [a.id])).rows[0]
      expect(app_.stage).toBe('screening')
      // whatever the order, no dismissal may match the new stage entry: the new stage can still alert when it stalls
      const rows = await dismissals(a.id)
      for (const d of rows) expect(new Date(d.stage_entered_at).getTime()).not.toBe(new Date(app_.stage_entered_at).getTime())
    }
  })

  it('a stalled Hired application is absent from the API list and count, and cannot be dismissed (409)', async () => {
    const o = await sqlOpening(R(), 'API Hired')
    const hired = await stalledNow(o, 30, { stage: 'hired' })
    const stalled = await stalledNow(o, 12, { stage: 'offer' })
    const list = (await recruiter.get('/api/alerts')).body
    expect(list.alerts.map((a) => a.application_id)).toContain(stalled.id)
    expect(list.alerts.map((a) => a.application_id)).not.toContain(hired.id)
    expect(list.count).toBe(list.alerts.length)
    const res = await recruiter.post(`/api/alerts/${hired.id}/dismiss`)
    expect([res.status, res.body.code]).toEqual([409, 'NO_ACTIVE_ALERT'])
  })

  it('dismiss errors: 409 when nothing is stalled, 404 for unknown or malformed ids', async () => {
    const o = await sqlOpening(R(), 'API errors')
    const fresh = await sqlApplication(o.id, R())
    const res = await recruiter.post(`/api/alerts/${fresh.id}/dismiss`)
    expect([res.status, res.body.code]).toEqual([409, 'NO_ACTIVE_ALERT'])
    for (const id of ['999999999', 'abc', '1;DROP', '-1']) {
      expect((await recruiter.post(`/api/alerts/${id}/dismiss`)).status, id).toBe(404)
    }
  })

  it('interviewers get 403 from every dashboard and alert endpoint, and nothing changes', async () => {
    const o = await sqlOpening(R(), 'API permissions')
    const a = await stalledNow(o)
    const calls = [
      ['get', '/api/dashboard'],
      ['get', '/api/alerts'],
      ['get', '/api/alerts?limit=5'],
      ['get', '/api/alerts/count'],
      ['post', `/api/alerts/${a.id}/dismiss`],
    ]
    for (const [method, url] of calls) {
      const res = await interviewer[method](url)
      expect(res.status, `${method} ${url}`).toBe(403)
      expect(res.body.alerts).toBeUndefined()
      expect(res.body.kpis).toBeUndefined()
      expect(res.body.count).toBeUndefined()
    }
    expect(await dismissals(a.id)).toHaveLength(0)
  })

  it('401 for every dashboard and alert endpoint when signed out', async () => {
    for (const [method, url] of [['get', '/api/dashboard'], ['get', '/api/alerts'], ['get', '/api/alerts/count'], ['post', '/api/alerts/1/dismiss']]) {
      expect((await request(app)[method](url)).status, `${method} ${url}`).toBe(401)
    }
  })
})
