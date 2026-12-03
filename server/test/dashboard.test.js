import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { getDashboard } from '../src/dashboard.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { apiApplication, apiOpening, loginAs, TEST_PASSWORD } from './helpers.js'
import { NOW, sqlApplication, sqlArchive, sqlHireEvent, sqlInterview, sqlOpening } from './fixtures.js'

const app = createApp()
const iso = (d) => new Date(d).toISOString()
let recruiter, interviewer, ids

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  interviewer = await loginAs(app, 'interviewer1@demo.test')
  const { rows } = await pool.query('SELECT id, email FROM users')
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]))
})
afterAll(() => pool.end())

const R = () => ids.recruiter1
const I = () => ids.interviewer1

describe('open positions, active applications and the breakdowns', () => {
  it('count only non-archived openings and non-rejected applications of non-archived openings', async () => {
    const before = await getDashboard(NOW)

    const a = await sqlOpening(R(), 'Breakdown A')
    const c = await sqlOpening(R(), 'Breakdown C (empty)')
    const b = await sqlOpening(R(), 'Breakdown B (archived)')
    await sqlApplication(a.id, R(), { stage: 'applied' })
    await sqlApplication(a.id, R(), { stage: 'screening' })
    await sqlApplication(a.id, R(), { stage: 'hired' })
    await sqlApplication(a.id, R(), { stage: 'screening', rejected: true }) // rejected: not active
    await sqlApplication(b.id, R(), { stage: 'offer' })
    await sqlApplication(b.id, R(), { stage: 'applied', rejected: true })
    await sqlArchive(b.id)

    const after = await getDashboard(NOW)
    expect(after.kpis.open_positions - before.kpis.open_positions).toBe(2) // A and C; B is archived
    expect(after.kpis.active_applications - before.kpis.active_applications).toBe(3) // not the rejected one, not archived B

    const stage = (d, s) => d.by_stage.find((x) => x.stage === s).count
    expect(stage(after, 'applied') - stage(before, 'applied')).toBe(1)
    expect(stage(after, 'screening') - stage(before, 'screening')).toBe(1) // the rejected screening one is excluded
    expect(stage(after, 'hired') - stage(before, 'hired')).toBe(1)
    expect(stage(after, 'interview') - stage(before, 'interview')).toBe(0)
    expect(stage(after, 'offer') - stage(before, 'offer')).toBe(0) // B's offer is in an archived opening

    const row = (d, id) => d.by_opening.find((x) => x.id === id)
    expect(row(after, a.id)).toMatchObject({ title: 'Breakdown A', active: 3, rejected: 1 })
    expect(row(after, c.id)).toMatchObject({ title: 'Breakdown C (empty)', active: 0, rejected: 0 }) // zero openings still listed
    expect(row(after, b.id)).toBeUndefined() // archived openings are not listed
  })

  it('the stage breakdown always has the five stages in pipeline order, and both breakdowns add up to active applications', async () => {
    const d = await getDashboard(NOW)
    expect(d.by_stage.map((x) => x.stage)).toEqual(['applied', 'screening', 'interview', 'offer', 'hired'])
    const sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0)
    expect(sum(d.by_stage, 'count')).toBe(d.kpis.active_applications)
    expect(sum(d.by_opening, 'active')).toBe(d.kpis.active_applications)
  })
})

describe('interviews this week (real interview rows, Monday to Sunday, UTC)', () => {
  let weekApp, rejectedApp, archivedApp
  beforeAll(async () => {
    const o = await sqlOpening(R(), 'Interview KPI')
    const arch = await sqlOpening(R(), 'Interview KPI archived')
    weekApp = await sqlApplication(o.id, R())
    rejectedApp = await sqlApplication(o.id, R(), { rejected: true })
    archivedApp = await sqlApplication(arch.id, R())
    await sqlArchive(arch.id)
    const at = (s) => new Date(s)
    // counted: both ends of the week 2020-03-16 .. 2020-03-22 and a time in the middle
    await sqlInterview(weekApp.id, I(), R(), at('2020-03-16T00:00:00.000Z'))
    await sqlInterview(weekApp.id, I(), R(), at('2020-03-18T15:00:00.000Z'))
    await sqlInterview(weekApp.id, I(), R(), at('2020-03-22T23:59:59.000Z'))
    // not counted
    await sqlInterview(weekApp.id, I(), R(), at('2020-03-15T23:59:59.000Z')) // last second of the previous week
    await sqlInterview(weekApp.id, I(), R(), at('2020-03-23T00:00:00.000Z')) // first instant of the next week
    await sqlInterview(weekApp.id, I(), R(), at('2020-03-19T10:00:00.000Z'), { cancelled: true })
    await sqlInterview(rejectedApp.id, I(), R(), at('2020-03-19T10:00:00.000Z'))
    await sqlInterview(archivedApp.id, I(), R(), at('2020-03-19T10:00:00.000Z'))
  })

  it('counts interviews inside the current week and ignores other weeks, cancelled ones, and those of rejected or archived applications', async () => {
    const d = await getDashboard(NOW)
    expect(d.kpis.interviews_this_week).toBe(3)
  })

  it('does not count candidates sitting in the Interview stage', async () => {
    const o = await sqlOpening(R(), 'Stage is not a meeting')
    await sqlApplication(o.id, R(), { stage: 'interview' })
    expect((await getDashboard(NOW)).kpis.interviews_this_week).toBe(3)
  })

  it('moves with the week: the Sunday-night and Monday-morning boundaries', async () => {
    const sunday = await getDashboard(new Date('2020-03-22T23:59:59.999Z'))
    expect(iso(sunday.period.week_start)).toBe('2020-03-16T00:00:00.000Z')
    expect(iso(sunday.period.week_end)).toBe('2020-03-23T00:00:00.000Z')
    expect(sunday.kpis.interviews_this_week).toBe(3)

    const monday = await getDashboard(new Date('2020-03-23T00:00:00.000Z'))
    expect(iso(monday.period.week_start)).toBe('2020-03-23T00:00:00.000Z')
    expect(monday.kpis.interviews_this_week).toBe(1) // only the one at 2020-03-23T00:00:00Z
  })

  it('earlier-this-week interviews that already happened still count (the KPI is "scheduled for this week")', async () => {
    const early = await getDashboard(new Date('2020-03-22T12:00:00Z')) // the Monday 00:00 one is days in the past
    expect(early.kpis.interviews_this_week).toBe(3)
  })
})

describe('hires this month', () => {
  let h
  beforeAll(async () => {
    const o = await sqlOpening(R(), 'Hires')
    const arch = await sqlOpening(R(), 'Hires archived')
    const hired = async (events, o_ = o.id, extra = {}) => {
      const a = await sqlApplication(o_, R(), { stage: 'hired', ...extra })
      for (const at of events) await sqlHireEvent(a.id, R(), new Date(at))
      return a
    }
    h = {
      inMonth: await hired(['2020-03-10T09:00:00Z']),
      monthStart: await hired(['2020-03-01T00:00:00.000Z']),
      monthEnd: await hired(['2020-03-31T23:59:59.999Z']),
      nextMonth: await hired(['2020-04-01T00:00:00.000Z']),
      lastMonth: await hired(['2020-02-29T23:59:59.999Z']),
      rejectedAfter: await hired(['2020-03-12T09:00:00Z'], o.id, { rejected: true }),
      reinstated: await hired(['2020-03-14T09:00:00Z']), // was rejected, then reinstated: rejected_at is null again
      twoEvents: await hired(['2020-03-05T09:00:00Z', '2020-03-06T09:00:00Z']), // would double count with a plain JOIN
      archivedOpening: await hired(['2020-03-20T09:00:00Z'], arch.id),
      noEvent: await sqlApplication(o.id, R(), { stage: 'offer' }),
    }
    await sqlArchive(arch.id)
  })

  it('counts applications that moved to Hired this month and are still hired and not rejected, each once', async () => {
    // inMonth, monthStart, monthEnd, reinstated, twoEvents, archivedOpening
    expect((await getDashboard(NOW)).kpis.hires_this_month).toBe(6)
  })

  it('month boundaries are inclusive at the start and exclusive at the end (UTC)', async () => {
    const lastInstant = await getDashboard(new Date('2020-03-31T23:59:59.999Z'))
    expect(iso(lastInstant.period.month_start)).toBe('2020-03-01T00:00:00.000Z')
    expect(iso(lastInstant.period.month_end)).toBe('2020-04-01T00:00:00.000Z')
    expect(lastInstant.kpis.hires_this_month).toBe(6)

    const april = await getDashboard(new Date('2020-04-01T00:00:00.000Z'))
    expect(iso(april.period.month_start)).toBe('2020-04-01T00:00:00.000Z')
    expect(april.kpis.hires_this_month).toBe(1) // only nextMonth, hired exactly at 2020-04-01T00:00:00Z

    const feb = await getDashboard(new Date('2020-02-29T23:59:59.999Z')) // leap day
    expect(iso(feb.period.month_end)).toBe('2020-03-01T00:00:00.000Z')
    expect(feb.kpis.hires_this_month).toBe(1) // only lastMonth
  })

  it('a hire later rejected is not counted, and is counted again once reinstated', async () => {
    const before = (await getDashboard(NOW)).kpis.hires_this_month
    await pool.query('UPDATE applications SET rejected_at = now() WHERE id = $1', [h.inMonth.id])
    expect((await getDashboard(NOW)).kpis.hires_this_month).toBe(before - 1)
    await pool.query('UPDATE applications SET rejected_at = NULL WHERE id = $1', [h.inMonth.id])
    expect((await getDashboard(NOW)).kpis.hires_this_month).toBe(before)
  })
})

describe('applications received per week (13 weeks)', () => {
  it('returns 13 weeks ending with the current one, zero weeks included, every application counted by received date', async () => {
    const o = await sqlOpening(R(), 'Weekly')
    const arch = await sqlOpening(R(), 'Weekly archived')
    const at = (s) => ({ createdAt: new Date(s) })
    await sqlApplication(o.id, R(), at('2020-03-16T00:00:00.000Z')) // current week, first instant
    await sqlApplication(o.id, R(), at('2020-03-22T23:59:59.000Z')) // current week, last second
    await sqlApplication(o.id, R(), at('2020-03-15T23:59:59.000Z')) // previous week (starting 03-09)
    await sqlApplication(o.id, R(), { ...at('2020-02-05T10:00:00.000Z'), rejected: true }) // rejected still counts as received
    await sqlApplication(arch.id, R(), at('2020-02-06T10:00:00.000Z')) // archived opening still counts
    await sqlArchive(arch.id)
    await sqlApplication(o.id, R(), at('2019-12-23T00:00:00.000Z')) // first instant of the oldest week shown
    await sqlApplication(o.id, R(), at('2019-12-22T23:59:59.000Z')) // just before the window: not shown
    await sqlApplication(o.id, R(), at('2020-03-23T00:00:00.000Z')) // next week: not shown

    const { weekly_applications: weeks } = await getDashboard(NOW)
    expect(weeks).toEqual([
      { week_start: '2019-12-23', count: 1 },
      { week_start: '2019-12-30', count: 0 },
      { week_start: '2020-01-06', count: 0 },
      { week_start: '2020-01-13', count: 0 },
      { week_start: '2020-01-20', count: 0 },
      { week_start: '2020-01-27', count: 0 },
      { week_start: '2020-02-03', count: 2 },
      { week_start: '2020-02-10', count: 0 },
      { week_start: '2020-02-17', count: 0 },
      { week_start: '2020-02-24', count: 0 },
      { week_start: '2020-03-02', count: 0 },
      { week_start: '2020-03-09', count: 1 },
      { week_start: '2020-03-16', count: 2 },
    ])
  })

  it('every week starts on a Monday, and the window moves with "now"', async () => {
    for (const now of ['2020-03-18T12:00:00Z', '2020-03-22T23:59:59Z', '2020-03-23T00:00:00Z', '2021-01-01T00:00:00Z']) {
      const { weekly_applications: weeks } = await getDashboard(new Date(now))
      expect(weeks).toHaveLength(13)
      for (const w of weeks) expect(new Date(`${w.week_start}T00:00:00Z`).getUTCDay()).toBe(1)
    }
    const { weekly_applications: later } = await getDashboard(new Date('2020-03-23T00:00:00Z'))
    expect(later.at(-1).week_start).toBe('2020-03-23')
    expect(later[0].week_start).toBe('2019-12-30')
  })
})

describe('GET /api/dashboard', () => {
  it('returns real, changing numbers: creating an application raises active applications and this week\'s bar', async () => {
    const before = (await recruiter.get('/api/dashboard')).body
    const o = await apiOpening(recruiter)
    await apiApplication(recruiter, o.id)
    const after = (await recruiter.get('/api/dashboard')).body

    expect(after.kpis.open_positions - before.kpis.open_positions).toBe(1)
    expect(after.kpis.active_applications - before.kpis.active_applications).toBe(1)
    expect(after.by_stage.find((s) => s.stage === 'applied').count - before.by_stage.find((s) => s.stage === 'applied').count).toBe(1)
    expect(after.weekly_applications.at(-1).count - before.weekly_applications.at(-1).count).toBe(1)
  })

  it('has the documented shape: UTC period, 13 consecutive Mondays ending this week', async () => {
    const d = (await recruiter.get('/api/dashboard')).body
    expect(Object.keys(d.kpis).sort()).toEqual(['active_applications', 'hires_this_month', 'interviews_this_week', 'open_positions'])
    expect(d.period.timezone).toBe('UTC')
    expect(d.weekly_applications).toHaveLength(13)
    const starts = d.weekly_applications.map((w) => new Date(`${w.week_start}T00:00:00Z`).getTime())
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBe(7 * 86_400_000)
    expect(`${d.weekly_applications.at(-1).week_start}T00:00:00.000Z`).toBe(new Date(d.period.week_start).toISOString())
    expect(new Date(d.period.week_start).getTime()).toBeLessThanOrEqual(new Date(d.as_of).getTime())
    expect(JSON.stringify(d)).not.toMatch(/password|hash/i)
  })

  it('is recruiter-only: 403 for an interviewer, 401 when signed out', async () => {
    const res = await interviewer.get('/api/dashboard')
    expect(res.status).toBe(403)
    expect(res.body.kpis).toBeUndefined()
    expect((await request(app).get('/api/dashboard')).status).toBe(401)
  })
})
