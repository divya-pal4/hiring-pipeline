import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { listAlerts } from '../src/alerts.js'
import { getDashboard, periodFor } from '../src/dashboard.js'
import { DEMO_EMAIL_DOMAIN, loadDemoUsers, seedDemoData } from '../src/demo-data.js'
import { pool } from '../src/db.js'
import { rejectApplication, STAGES } from '../src/pipeline.js'
import { seedUsers } from '../src/seed.js'
import { dbError, loginAs, TEST_PASSWORD } from './helpers.js'
import { sqlApplication, sqlOpening } from './fixtures.js'

const run = promisify(execFile)
const app = createApp()
const DAY = 86_400_000
const TABLES = ['users', 'job_openings', 'applications', 'application_events', 'application_panel', 'interviews', 'alert_dismissals']
const DEMO = `a.candidate_email LIKE '%@${DEMO_EMAIL_DOMAIN}'`

let recruiter, before, preRows, first, now, period

const q = async (sql, params = []) => (await pool.query(sql, params)).rows
const counts = async () => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await q(`SELECT count(*) AS n FROM ${t}`))[0].n])))
// every row of every table as text, to prove nothing that existed before was changed or removed
const snapshot = async () => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await q(`SELECT to_jsonb(x)::text AS j FROM ${t} x`)).map((r) => r.j)])))
const demoApps = () => q(`SELECT a.*, o.title AS opening_title, o.archived_at AS opening_archived_at FROM applications a JOIN job_openings o ON o.id = a.job_opening_id WHERE ${DEMO} ORDER BY a.id`)
const byName = async (name) => (await demoApps()).find((a) => a.candidate_name === name)
const eventsOf = (id) => q('SELECT * FROM application_events WHERE application_id = $1 ORDER BY created_at, id', [id])

// Runs the real CLI in its own process, the way the production start command does (only the test database is reachable).
async function demoCli(env, ...args) {
  try {
    const { stdout, stderr } = await run(process.execPath, ['src/demo-data-cli.js', ...args], {
      cwd: new URL('..', import.meta.url).pathname,
      env: { PATH: process.env.PATH, DATABASE_URL: process.env.TEST_DATABASE_URL, ...env },
    })
    return { code: 0, stdout, stderr }
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr }
  }
}

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')

  // records that have nothing to do with the demo data and must survive it untouched
  const owner = (await q("SELECT id FROM users WHERE email = 'recruiter2@demo.test'"))[0].id
  const o = await sqlOpening(owner, 'Unrelated opening')
  await sqlApplication(o.id, owner, { name: 'Unrelated Person', stage: 'screening' })

  now = new Date()
  period = await periodFor(now)
  const dash = await getDashboard(now)
  before = { dash, alerts: (await listAlerts(now)).count, weeklyTotal: dash.weekly_applications.reduce((n, w) => n + w.count, 0) }
  preRows = await snapshot()
  first = await seedDemoData()
})
afterAll(() => pool.end())

describe('first run', () => {
  it('creates 4 openings (one archived), 19 applications, panels, interviews and a full timeline', () => {
    expect(first).toEqual({
      openings: { created: 4, existing: 0 },
      applications: { created: 19, existing: 0 },
      events: 111,
      panel: 20,
      interviews: 14,
    })
  })

  it('the openings are Engineering, Sales, Support and an archived (closed) Marketing role', async () => {
    const rows = await q(
      `SELECT title, department, status, archived_at IS NOT NULL AS archived FROM job_openings
       WHERE title IN ('Senior Backend Engineer','Account Executive','Customer Support Specialist','Marketing Coordinator') ORDER BY title`,
    )
    expect(rows).toEqual([
      { title: 'Account Executive', department: 'Sales', status: 'open', archived: false },
      { title: 'Customer Support Specialist', department: 'Support', status: 'open', archived: false },
      { title: 'Marketing Coordinator', department: 'Marketing', status: 'closed', archived: true },
      { title: 'Senior Backend Engineer', department: 'Engineering', status: 'open', archived: false },
    ])
  })

  it('candidates cover all five stages, with rejected and reinstated applications', async () => {
    const apps = await demoApps()
    expect(apps).toHaveLength(19)
    const stages = new Set(apps.map((a) => a.stage))
    expect([...stages].sort()).toEqual([...STAGES].sort())
    expect(apps.filter((a) => a.rejected_at).map((a) => a.candidate_name).sort()).toEqual(['Ben Foster', 'Nia Johnson', 'Omar Haddad', 'Victor Lopez'])
    const grace = await byName('Grace Kim') // rejected, then reinstated: active again, same stage
    expect(grace.rejected_at).toBeNull()
    expect(grace.stage).toBe('screening')
    expect((await eventsOf(grace.id)).map((e) => e.event_type)).toEqual(['created', 'stage_changed', 'rejected', 'reinstated', 'panel_assigned'])
    expect(apps.every((a) => /^[a-z.]+@candidates\.demo\.test$/.test(a.candidate_email))).toBe(true)
  })

  it('the timeline uses every kind of event and every panel member is a seeded interviewer', async () => {
    const types = (await q(`SELECT DISTINCT e.event_type FROM application_events e JOIN applications a ON a.id = e.application_id WHERE ${DEMO}`)).map((r) => r.event_type).sort()
    expect(types).toEqual([
      'created', 'details_updated', 'feedback', 'interview_cancelled', 'interview_rescheduled', 'interview_scheduled',
      'panel_assigned', 'reinstated', 'rejected', 'stage_changed',
    ])
    const panel = await q(`SELECT DISTINCT u.email FROM application_panel p JOIN applications a ON a.id = p.application_id JOIN users u ON u.id = p.interviewer_id WHERE ${DEMO} ORDER BY 1`)
    expect(panel.map((r) => r.email)).toEqual(['interviewer1@demo.test', 'interviewer2@demo.test', 'interviewer3@demo.test'])
  })

  it('interviews: upcoming, past and cancelled all present, each by an interviewer on that application\'s panel', async () => {
    const rows = await q(
      `SELECT i.*, CASE WHEN i.cancelled_at IS NOT NULL THEN 'cancelled' WHEN i.scheduled_at > now() THEN 'upcoming' ELSE 'past' END AS status,
              EXISTS (SELECT 1 FROM application_panel p WHERE p.application_id = i.application_id AND p.interviewer_id = i.interviewer_id) AS on_panel
       FROM interviews i JOIN applications a ON a.id = i.application_id WHERE ${DEMO}`,
    )
    expect(rows).toHaveLength(14)
    const count = (s) => rows.filter((r) => r.status === s).length
    expect([count('upcoming'), count('past'), count('cancelled')]).toEqual([3, 10, 1])
    expect(rows.every((r) => r.on_panel)).toBe(true)
  })

  it('every history is internally consistent: a valid one-step chain that ends exactly at the stored state', async () => {
    for (const a of await demoApps()) {
      const events = await eventsOf(a.id)
      expect(events[0].event_type, a.candidate_name).toBe('created')
      expect(events[0].created_at.getTime()).toBe(a.created_at.getTime())
      let stage = 'applied', rejected = false, rejectedAt = null, entered = a.created_at
      for (const e of events) {
        expect(e.created_at.getTime(), `${a.candidate_name} not in the future`).toBeLessThanOrEqual(Date.now())
        if (e.event_type === 'stage_changed') {
          expect(rejected).toBe(false)
          expect([e.from_stage, STAGES.indexOf(e.to_stage)]).toEqual([stage, STAGES.indexOf(stage) + 1])
          stage = e.to_stage
          entered = e.created_at
        } else if (e.event_type === 'rejected') {
          expect(e.from_stage).toBe(stage)
          rejected = true
          rejectedAt = e.created_at
        } else if (e.event_type === 'reinstated') {
          expect(rejected).toBe(true)
          expect(e.to_stage).toBe(stage)
          rejected = false
          rejectedAt = null
          entered = e.created_at
        }
      }
      expect(a.stage, a.candidate_name).toBe(stage)
      expect(a.rejected_at?.getTime() ?? null, a.candidate_name).toBe(rejectedAt?.getTime() ?? null)
      expect(a.stage_entered_at.getTime(), a.candidate_name).toBe(entered.getTime())
      expect(a.updated_at.getTime(), a.candidate_name).toBe(events.at(-1).created_at.getTime())

      // interview rows and interview events agree
      const ivs = await q('SELECT * FROM interviews WHERE application_id = $1', [a.id])
      expect(events.filter((e) => e.event_type === 'interview_scheduled')).toHaveLength(ivs.length)
      expect(events.filter((e) => e.event_type === 'interview_cancelled')).toHaveLength(ivs.filter((i) => i.cancelled_at).length)
    }
  })

  it('applications were received across the last 13 weeks, on at least 8 different weeks', async () => {
    const windowStart = new Date(period.week_start.getTime() - 12 * 7 * DAY)
    const apps = await demoApps()
    for (const a of apps) {
      expect(a.created_at >= windowStart, a.candidate_name).toBe(true)
      expect(a.created_at <= new Date()).toBe(true)
    }
    const weeks = new Set(apps.map((a) => Math.floor((a.created_at.getTime() - windowStart.getTime()) / (7 * DAY))))
    expect(weeks.size).toBeGreaterThanOrEqual(8)
  })

  it('leaves everything that existed before untouched (nothing changed, nothing removed)', async () => {
    const after = await snapshot()
    for (const table of TABLES) {
      for (const row of preRows[table]) expect(after[table], `${table} row survives unchanged`).toContain(row)
    }
  })
})

describe('what the dashboard and alerts show', () => {
  let after, alerts
  beforeAll(async () => {
    after = await getDashboard(new Date())
    alerts = await listAlerts(new Date())
  })
  const delta = (read) => read(after) - read(before.dash)
  const stage = (d, s) => d.by_stage.find((x) => x.stage === s).count

  it('KPIs: 3 open positions, 13 active applications, 3 interviews this week, 3 hires this month', () => {
    expect(delta((d) => d.kpis.open_positions)).toBe(3) // the archived opening is not counted
    expect(delta((d) => d.kpis.active_applications)).toBe(13) // rejected and archived-opening applications are not counted
    expect(delta((d) => d.kpis.interviews_this_week)).toBe(3) // 1 past-this-week + 2 upcoming-this-week; the cancelled and next-week ones are not
    expect(delta((d) => d.kpis.hires_this_month)).toBe(3) // including the one in the archived opening
  })

  it('stage breakdown: every stage has demo candidates', () => {
    expect(Object.fromEntries(STAGES.map((s) => [s, stage(after, s) - stage(before.dash, s)]))).toEqual({ applied: 2, screening: 3, interview: 3, offer: 2, hired: 3 })
  })

  it('opening breakdown: three active openings with their active/rejected counts; the archived opening is absent', () => {
    const row = (t) => after.by_opening.find((o) => o.title === t)
    expect(row('Senior Backend Engineer')).toMatchObject({ active: 6, rejected: 1, department: 'Engineering' })
    expect(row('Account Executive')).toMatchObject({ active: 4, rejected: 1 })
    expect(row('Customer Support Specialist')).toMatchObject({ active: 3, rejected: 1 })
    expect(row('Marketing Coordinator')).toBeUndefined()
  })

  it('13-week chart: all 19 applications are inside the window, spread over several weeks, with empty weeks too', () => {
    expect(after.weekly_applications).toHaveLength(13)
    const total = (d) => d.weekly_applications.reduce((n, w) => n + w.count, 0)
    expect(total(after) - before.weeklyTotal).toBe(19)
    const changed = after.weekly_applications.filter((w, i) => w.count !== before.dash.weekly_applications[i].count)
    expect(changed.length).toBeGreaterThanOrEqual(8)
  })

  it('hires this month and interviews this week really fall inside this UTC month and week', async () => {
    const hires = await q(
      `SELECT e.created_at FROM application_events e JOIN applications a ON a.id = e.application_id WHERE ${DEMO} AND e.event_type = 'stage_changed' AND e.to_stage = 'hired'`,
    )
    expect(hires).toHaveLength(4)
    const thisMonth = hires.filter((h) => h.created_at >= period.month_start && h.created_at < period.month_end)
    expect(thisMonth).toHaveLength(3) // the 4th (Mei Tanaka) was hired 40 days ago: a past hire that must not count
    const ivs = await q(`SELECT i.scheduled_at, i.cancelled_at FROM interviews i JOIN applications a ON a.id = i.application_id WHERE ${DEMO}`)
    const inWeek = ivs.filter((i) => !i.cancelled_at && i.scheduled_at >= period.week_start && i.scheduled_at < period.week_end)
    expect(inWeek).toHaveLength(3)
  })

  it('stalled alerts: exactly three demo candidates, longest first', async () => {
    const ids = new Map((await demoApps()).map((a) => [a.id, a.candidate_name]))
    const mine = alerts.alerts.filter((a) => ids.has(a.application_id))
    expect(mine.map((a) => [ids.get(a.application_id), a.stage, a.days_stalled])).toEqual([
      ["Liam O'Connor", 'screening', 15], ['Hannah Weber', 'applied', 12], ['Elena Petrova', 'offer', 11],
    ])
    expect(alerts.count - before.alerts).toBe(3)
  })

  it('never alerts for Hired, rejected, near-threshold or archived-opening candidates', async () => {
    const alerted = new Set(alerts.alerts.map((a) => a.application_id))
    for (const name of ['Priya Nair', 'Daniel Okafor', 'Mei Tanaka', 'Chloe Dubois']) expect(alerted.has((await byName(name)).id), `${name} is Hired`).toBe(false)
    for (const name of ['Omar Haddad', 'Victor Lopez', 'Nia Johnson', 'Ben Foster']) expect(alerted.has((await byName(name)).id), `${name} is rejected`).toBe(false)
    const ravi = await byName('Ravi Shah') // 9.5 days in Interview: just under the threshold
    expect(alerted.has(ravi.id)).toBe(false)
    const zara = await byName('Zara Ahmed') // 30 days in Applied, but the opening is archived
    expect(zara.opening_archived_at).not.toBeNull()
    expect(alerted.has(zara.id)).toBe(false)
  })

  it('the same numbers come out of the HTTP API a recruiter uses', async () => {
    const api = (await recruiter.get('/api/dashboard')).body
    expect(api.kpis.hires_this_month - before.dash.kpis.hires_this_month).toBe(3)
    expect(api.kpis.interviews_this_week - before.dash.kpis.interviews_this_week).toBe(3)
    const list = (await recruiter.get('/api/alerts')).body
    expect(list.count - before.alerts).toBe(3)
  })
})

describe('repeatable and idempotent', () => {
  it('a second run creates nothing: no duplicates in any table', async () => {
    const countsBefore = await counts()
    const again = await seedDemoData()
    expect(again).toEqual({ openings: { created: 0, existing: 4 }, applications: { created: 0, existing: 19 }, events: 0, panel: 0, interviews: 0 })
    expect(await counts()).toEqual(countsBefore)
    expect((await q("SELECT count(*) AS n FROM job_openings WHERE title = 'Senior Backend Engineer'"))[0].n).toBe(1)
    expect((await q(`SELECT count(*) AS n FROM applications a WHERE ${DEMO}`))[0].n).toBe(19)
  })

  it('two runs at the same moment cannot create duplicates either (advisory lock)', async () => {
    const countsBefore = await counts()
    const results = await Promise.all([seedDemoData(), seedDemoData(), seedDemoData()])
    for (const r of results) expect(r.applications.created).toBe(0)
    expect(await counts()).toEqual(countsBefore)
  })

  it('a running system is not rewound: a candidate rejected by a user stays rejected after another seed', async () => {
    const hannah = await byName('Hannah Weber')
    await rejectApplication(hannah.id, (await q("SELECT id FROM users WHERE email = 'recruiter1@demo.test'"))[0].id)
    const eventsNow = (await eventsOf(hannah.id)).length
    await seedDemoData()
    const row = (await q('SELECT rejected_at, stage FROM applications WHERE id = $1', [hannah.id]))[0]
    expect(row.rejected_at).not.toBeNull()
    expect((await eventsOf(hannah.id)).length).toBe(eventsNow) // no extra events, nothing replayed
  })

  it('unrelated records are still exactly as they were after all of these runs', async () => {
    const after = await snapshot()
    for (const table of TABLES.filter((t) => t !== 'applications' && t !== 'application_events')) {
      for (const row of preRows[table]) expect(after[table], table).toContain(row)
    }
    // (applications / application_events: Hannah's rejection above is a deliberate change, checked separately)
    const unrelated = (await q("SELECT candidate_name, stage FROM applications WHERE candidate_name = 'Unrelated Person'"))[0]
    expect(unrelated).toEqual({ candidate_name: 'Unrelated Person', stage: 'screening' })
  })
})

describe('business rules stay in force around the demo data', () => {
  it('the archived demo opening keeps its applications but cannot take new ones (API 409, database trigger)', async () => {
    const opening = (await q("SELECT id FROM job_openings WHERE title = 'Marketing Coordinator'"))[0]
    expect((await q('SELECT count(*) AS n FROM applications WHERE job_opening_id = $1', [opening.id]))[0].n).toBe(3)
    const res = await recruiter.post('/api/applications').send({ job_opening_id: opening.id, candidate_name: 'Late Candidate', candidate_email: 'late@mail.test' })
    expect([res.status, res.body.code]).toEqual([409, 'OPENING_ARCHIVED'])
    const owner = (await q("SELECT id FROM users WHERE email = 'recruiter1@demo.test'"))[0].id
    const err = await dbError(pool.query("INSERT INTO applications (job_opening_id, candidate_name, candidate_email, created_by) VALUES ($1, 'x', 'x@x.test', $2)", [opening.id, owner]))
    expect(err.code).toBe('23514')
  })

  it('the timeline is still immutable and the stage rules still apply to demo candidates', async () => {
    const sofia = await byName('Sofia Alvarez')
    const [event] = await eventsOf(sofia.id)
    expect((await dbError(pool.query("UPDATE application_events SET body = 'x' WHERE id = $1", [event.id]))).message).toMatch(/append-only/)
    const skip = await recruiter.post(`/api/applications/${sofia.id}/stage`).send({ stage: 'hired' }) // Sofia is in Interview
    expect([skip.status, skip.body.code]).toEqual([409, 'SKIPPED_STAGE'])
    const ok = await recruiter.post(`/api/applications/${sofia.id}/stage`).send({ stage: 'offer' })
    expect(ok.status).toBe(200)
  })

  it('refuses to run without the demo users and says what to do', async () => {
    const empty = { query: async () => ({ rows: [] }) }
    await expect(loadDemoUsers(empty)).rejects.toThrow(/Demo users are missing.*SEED_DEMO_USERS=true/)
  })

  it('there is no public seed endpoint: nothing answers, nothing is created', async () => {
    const countsBefore = await counts()
    for (const url of ['/api/seed', '/api/demo', '/api/demo-data', '/api/seed/demo-data', '/api/admin/seed', '/seed', '/demo-data']) {
      for (const agent of [request(app), recruiter]) {
        for (const method of ['post', 'put', 'patch', 'delete']) expect((await agent[method](url)).status, `${method} ${url}`).toBe(404)
        if (url.startsWith('/api')) expect((await agent.get(url)).status, `get ${url}`).toBe(404)
        // a plain GET of a non-API path only returns the React page shell (client-side routing); it runs no code on the server
      }
    }
    expect(await counts()).toEqual(countsBefore)
  })
})

describe('the explicit flag (the real command-line script, run in its own process)', () => {
  const nonTrue = [{}, { SEED_DEMO_DATA: 'false' }, { SEED_DEMO_DATA: '1' }, { SEED_DEMO_DATA: 'TRUE' }, { SEED_DEMO_DATA: 'yes' }, { SEED_DEMO_DATA: '' }]

  it('refuses to run (exit 1) unless SEED_DEMO_DATA is exactly "true", and changes nothing', async () => {
    const countsBefore = await counts()
    for (const env of nonTrue) {
      const res = await demoCli(env)
      expect(res.code, JSON.stringify(env)).toBe(1)
      expect(res.stderr).toMatch(/SEED_DEMO_DATA=true/)
    }
    expect(await counts()).toEqual(countsBefore)
  })

  it('--if-enabled (used by the production start command) skips quietly with exit 0 when the flag is off', async () => {
    const countsBefore = await counts()
    for (const env of nonTrue) {
      const res = await demoCli(env, '--if-enabled')
      expect(res.code, JSON.stringify(env)).toBe(0)
      expect(res.stdout).toMatch(/skipped/)
    }
    expect(await counts()).toEqual(countsBefore)
  })

  it('with the flag on it runs, needs no password, works in production mode, and finds everything already seeded', async () => {
    const res = await demoCli({ SEED_DEMO_DATA: 'true', NODE_ENV: 'production' }, '--if-enabled')
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('0 openings and 0 applications created (4 openings and 19 applications already existed)')
    expect(res.stdout + res.stderr).not.toMatch(/password/i)
  })
})

describe('the production start command', () => {
  it('runs migrations, then the user seed, then the demo-data seed, then the server', async () => {
    const { scripts } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    const steps = scripts['start:render'].split('&&').map((s) => s.trim())
    expect(steps).toEqual(['npm run migrate', 'npm run seed:if-enabled', 'npm run seed:demo-data:if-enabled', 'npm start'])
  })

  it('render.yaml asks for SEED_DEMO_DATA in the dashboard and commits no value for it', async () => {
    const yaml = await readFile(new URL('../../render.yaml', import.meta.url), 'utf8')
    expect(yaml).toMatch(/key: SEED_DEMO_DATA\s+sync: false/)
  })
})
