import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { apiApplication, apiOpening, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, i1, i2, ids

const list = (qs = '', agent = recruiter) => agent.get(`/api/applications${qs ? `?${qs}` : ''}`)
const idsOf = (res) => res.body.applications.map((a) => a.id)
const advance = async (id, to) => recruiter.post(`/api/applications/${id}/stage`).send({ stage: to })
const tag = () => `Zq${Math.random().toString(36).slice(2, 8)}`

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  i1 = await loginAs(app, 'interviewer1@demo.test')
  i2 = await loginAs(app, 'interviewer2@demo.test')
  const { rows } = await pool.query('SELECT id, email FROM users')
  ids = Object.fromEntries(rows.map((r) => [r.email.split('@')[0], r.id]))
})
afterAll(() => pool.end())

describe('search', () => {
  let opening, ada, grace, mixed
  beforeAll(async () => {
    opening = await apiOpening(recruiter)
    ada = await apiApplication(recruiter, opening.id, { candidate_name: 'Ada Lovelace', candidate_email: 'ada@analytical.test' })
    grace = await apiApplication(recruiter, opening.id, { candidate_name: 'Grace Hopper', candidate_email: 'admiral@navy.test' })
    mixed = await apiApplication(recruiter, opening.id, { candidate_name: '100% Real_Name', candidate_email: 'literal@chars.test' })
  })
  const search = async (q) => idsOf(await list(`job_opening_id=${opening.id}&q=${encodeURIComponent(q)}`))

  it('matches the candidate name', async () => {
    expect(await search('Lovelace')).toEqual([ada.id])
  })

  it('matches the candidate email', async () => {
    expect(await search('navy.test')).toEqual([grace.id])
    expect(await search('admiral@')).toEqual([grace.id])
  })

  it('is case-insensitive for both name and email', async () => {
    expect(await search('LOVELACE')).toEqual([ada.id])
    expect(await search('lovelace')).toEqual([ada.id])
    expect(await search('NAVY.TEST')).toEqual([grace.id])
  })

  it('matches parts of words and words in any order', async () => {
    expect(await search('ovela')).toEqual([ada.id])
    expect(await search('lovelace ada')).toEqual([ada.id])
    expect(await search('ada hopper')).toEqual([]) // every word must match the same candidate
  })

  it('treats % and _ as ordinary characters, not wildcards', async () => {
    expect(await search('100%')).toEqual([mixed.id])
    expect(await search('Real_Name')).toEqual([mixed.id])
    expect(await search('%')).toEqual([mixed.id]) // a bare % would match everything if it were a wildcard
    expect(await search('_')).toEqual([mixed.id])
    expect(await search('Real_Nam_')).toEqual([]) // the second _ must be a literal underscore
  })

  it('ignores an empty or blank search', async () => {
    expect((await search('')).length).toBe(3)
    expect((await search('   ')).length).toBe(3)
  })

  it('cannot be used for SQL injection', async () => {
    for (const q of [`'; DROP TABLE applications; --`, `' OR '1'='1`, `x') OR (1=1`]) {
      const res = await list(`job_opening_id=${opening.id}&q=${encodeURIComponent(q)}`)
      expect(res.status).toBe(200)
      expect(res.body.applications).toEqual([])
    }
    expect((await pool.query('SELECT count(*) FROM applications')).rows[0].count).toBeGreaterThan(0)
  })
})

describe('filters', () => {
  let o1, o2, a, b, c, d
  beforeAll(async () => {
    o1 = await apiOpening(recruiter, { title: 'Filter Opening One' })
    o2 = await apiOpening(recruiter, { title: 'Filter Opening Two' })
    a = await apiApplication(recruiter, o1.id, { source: 'LinkedIn' })
    b = await apiApplication(recruiter, o1.id, { source: 'Referral' })
    c = await apiApplication(recruiter, o2.id, { source: 'LinkedIn' })
    d = await apiApplication(recruiter, o2.id, { source: 'Referral' })
    await advance(b.id, 'screening')
    await advance(c.id, 'screening')
    await advance(d.id, 'screening')
    await advance(d.id, 'interview')
  })
  const scoped = async (qs) => idsOf(await list(`${qs}&job_opening_id=${o1.id}`)).concat(idsOf(await list(`${qs}&job_opening_id=${o2.id}`)))

  it('filters by opening', async () => {
    expect(idsOf(await list(`job_opening_id=${o1.id}`)).sort()).toEqual([a.id, b.id].sort())
    expect(idsOf(await list(`job_opening_id=${o2.id}`)).sort()).toEqual([c.id, d.id].sort())
  })

  it('filters by stage', async () => {
    expect((await scoped('stage=applied')).sort()).toEqual([a.id])
    expect((await scoped('stage=screening')).sort()).toEqual([b.id, c.id].sort())
    expect((await scoped('stage=interview')).sort()).toEqual([d.id])
    expect(await scoped('stage=hired')).toEqual([])
  })

  it('filters by source, ignoring case', async () => {
    expect((await scoped('source=LinkedIn')).sort()).toEqual([a.id, c.id].sort())
    expect((await scoped('source=linkedin')).sort()).toEqual([a.id, c.id].sort())
    expect((await scoped('source=REFERRAL')).sort()).toEqual([b.id, d.id].sort())
    expect(await scoped('source=Nope')).toEqual([])
  })

  it('combines opening, stage, source and search', async () => {
    expect(idsOf(await list(`job_opening_id=${o1.id}&stage=screening&source=referral`))).toEqual([b.id])
    expect(idsOf(await list(`job_opening_id=${o2.id}&stage=screening&source=linkedin`))).toEqual([c.id])
    expect(idsOf(await list(`job_opening_id=${o2.id}&stage=interview&source=linkedin`))).toEqual([])
    expect(idsOf(await list(`job_opening_id=${o2.id}&stage=interview&q=${encodeURIComponent(d.candidate_email)}`))).toEqual([d.id])
  })

  it('keeps rejected applications visible by default and filterable', async () => {
    await recruiter.post(`/api/applications/${a.id}/reject`)
    const all = await list(`job_opening_id=${o1.id}`)
    expect(idsOf(all).sort()).toEqual([a.id, b.id].sort())
    expect(all.body.applications.find((x) => x.id === a.id)).toMatchObject({ is_rejected: true, stage: 'applied' })
    expect(idsOf(await list(`job_opening_id=${o1.id}&rejected=true`))).toEqual([a.id])
    expect(idsOf(await list(`job_opening_id=${o1.id}&rejected=false`))).toEqual([b.id])
    expect(idsOf(await list(`job_opening_id=${o1.id}&rejected=true&stage=applied`))).toEqual([a.id]) // stage kept while rejected
  })
})

describe('sorting', () => {
  let opening, apps
  beforeAll(async () => {
    opening = await apiOpening(recruiter)
    apps = []
    for (const stage of ['offer', 'applied', 'hired', 'screening', 'interview']) {
      const x = await apiApplication(recruiter, opening.id)
      for (const s of ['screening', 'interview', 'offer', 'hired'].slice(0, ['applied', 'screening', 'interview', 'offer', 'hired'].indexOf(stage))) {
        await advance(x.id, s)
      }
      apps.push({ ...x, wanted: stage })
    }
    // last update: touch the first application so it becomes the most recently updated
    await recruiter.patch(`/api/applications/${apps[0].id}`).send({ notes: 'touched' })
  })
  const order = async (sort, dir) => idsOf(await list(`job_opening_id=${opening.id}&sort=${sort}&order=${dir}`))
  const byStageIds = (names) => names.map((n) => apps.find((x) => x.wanted === n).id)

  it('sorts by application date, both directions (newest first by default)', async () => {
    const created = apps.map((x) => x.id)
    expect(await order('created_at', 'asc')).toEqual(created)
    expect(await order('created_at', 'desc')).toEqual([...created].reverse())
    expect(idsOf(await list(`job_opening_id=${opening.id}`))).toEqual([...created].reverse()) // the default
  })

  it('sorts by pipeline stage order (not alphabetical), both directions', async () => {
    const pipeline = ['applied', 'screening', 'interview', 'offer', 'hired']
    expect(await order('stage', 'asc')).toEqual(byStageIds(pipeline))
    expect(await order('stage', 'desc')).toEqual(byStageIds([...pipeline].reverse()))
  })

  it('sorts by last update, both directions', async () => {
    const desc = await order('updated_at', 'desc')
    const asc = await order('updated_at', 'asc')
    expect(desc[0]).toBe(apps[0].id) // the one just edited
    expect(asc.at(-1)).toBe(apps[0].id)
    expect([...asc].reverse()).toEqual(desc)
  })

  it('rejects unknown sort fields and directions (400), including injection attempts', async () => {
    for (const qs of [
      'sort=candidate_name', 'sort=password_hash', 'sort=id', 'sort=', 'sort=created_at;DROP TABLE users', `sort=${encodeURIComponent('a.id; --')}`,
      'order=sideways', 'order=', 'order=asc;DROP', 'order=ASC',
    ]) {
      const res = await list(qs)
      expect(res.status, qs).toBe(400)
      expect(res.body.error).toBe('Invalid request')
    }
  })
})

describe('pagination', () => {
  let opening, created
  beforeAll(async () => {
    opening = await apiOpening(recruiter)
    created = []
    for (let n = 0; n < 7; n++) created.push((await apiApplication(recruiter, opening.id)).id)
  })
  const page = (p, size = 3) => list(`job_opening_id=${opening.id}&sort=created_at&order=asc&page=${p}&page_size=${size}`)

  it('returns the right rows and the total for every page', async () => {
    const p1 = await page(1), p2 = await page(2), p3 = await page(3)
    expect(idsOf(p1)).toEqual(created.slice(0, 3))
    expect(idsOf(p2)).toEqual(created.slice(3, 6))
    expect(idsOf(p3)).toEqual(created.slice(6))
    for (const [res, n] of [[p1, 1], [p2, 2], [p3, 3]]) {
      expect(res.body.pagination).toEqual({ page: n, page_size: 3, total: 7, total_pages: 3 })
    }
  })

  it('counts only matches: the total follows the filters', async () => {
    const res = await list(`job_opening_id=${opening.id}&q=nothing-like-this&page_size=3`)
    expect(res.body.pagination).toEqual({ page: 1, page_size: 3, total: 0, total_pages: 0 })
    expect(res.body.applications).toEqual([])
  })

  it('a page past the end is empty but still reports the total', async () => {
    const res = await page(4)
    expect(res.status).toBe(200)
    expect(res.body.applications).toEqual([])
    expect(res.body.pagination).toMatchObject({ page: 4, total: 7, total_pages: 3 })
    expect((await page(99999)).body.applications).toEqual([])
  })

  it('has defaults (page 1, 25 per page) and an exact-fit last page', async () => {
    const res = await list(`job_opening_id=${opening.id}`)
    expect(res.body.pagination).toEqual({ page: 1, page_size: 25, total: 7, total_pages: 1 })
    expect(res.body.applications).toHaveLength(7)
    expect((await page(1, 7)).body.pagination.total_pages).toBe(1)
    expect((await page(2, 7)).body.applications).toEqual([])
    expect((await page(1, 100)).status).toBe(200)
  })

  it('rejects invalid paging and unknown parameters (400)', async () => {
    for (const qs of [
      'page=0', 'page=-1', 'page=abc', 'page=1.5', 'page=', 'page_size=0', 'page_size=101', 'page_size=-5', 'page_size=abc',
      'page_size=1e3', 'limit=5', 'offset=10', 'stage=rejected', 'stage=nonsense', 'job_opening_id=abc', 'job_opening_id=-1',
      'rejected=maybe', 'stage=applied&stage=offer', 'source=',
    ]) {
      expect((await list(qs)).status, qs).toBe(400)
    }
  })

  it('does not return notes or anything secret in list rows', async () => {
    const res = await page(1)
    expect(res.body.applications[0]).not.toHaveProperty('notes')
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i)
  })
})

describe('archived openings', () => {
  it('are excluded by default, shown when that opening is asked for by id, and absent from the filter options', async () => {
    const o = await apiOpening(recruiter, { title: `Archived ${tag()}` })
    const a = await apiApplication(recruiter, o.id, { source: `SrcArch${tag()}` })
    expect(idsOf(await list(`q=${encodeURIComponent(a.candidate_email)}`))).toEqual([a.id])
    await recruiter.post(`/api/openings/${o.id}/archive`)

    expect(idsOf(await list(`q=${encodeURIComponent(a.candidate_email)}`))).toEqual([])
    expect(idsOf(await list(`job_opening_id=${o.id}`))).toEqual([a.id])
    const options = (await recruiter.get('/api/applications/filter-options')).body
    expect(options.openings.map((x) => x.id)).not.toContain(o.id)
    expect(options.sources).not.toContain(a.source)

    await recruiter.post(`/api/openings/${o.id}/restore`)
    expect(idsOf(await list(`q=${encodeURIComponent(a.candidate_email)}`))).toEqual([a.id])
  })
})

describe('interviewer boundaries', () => {
  let opening, mine, notMine, sharedWithOther, marker
  beforeAll(async () => {
    marker = tag()
    opening = await apiOpening(recruiter)
    mine = await apiApplication(recruiter, opening.id, { candidate_name: `${marker} Mine`, source: 'LinkedIn' })
    notMine = await apiApplication(recruiter, opening.id, { candidate_name: `${marker} Unassigned`, source: 'LinkedIn' })
    sharedWithOther = await apiApplication(recruiter, opening.id, { candidate_name: `${marker} Theirs`, source: 'Referral' })
    await recruiter.post(`/api/applications/${mine.id}/panel`).send({ interviewer_id: ids.interviewer1 })
    await recruiter.post(`/api/applications/${sharedWithOther.id}/panel`).send({ interviewer_id: ids.interviewer2 })
  })

  it('only ever receives applications on their panel, whatever they search or filter for', async () => {
    for (const qs of [
      `q=${marker}`, `q=Unassigned`, `q=Theirs`, `job_opening_id=${opening.id}`, `source=Referral`, `source=LinkedIn&q=${marker}`,
      `stage=applied&job_opening_id=${opening.id}`, `rejected=false&q=${marker}`, `page_size=100`, `sort=stage&order=asc&q=${marker}`,
    ]) {
      const res = await list(qs, i1)
      expect(res.status, qs).toBe(200)
      expect(idsOf(res), qs).not.toContain(notMine.id)
      expect(idsOf(res), qs).not.toContain(sharedWithOther.id)
    }
    expect(idsOf(await list(`q=${marker}`, i1))).toEqual([mine.id])
    expect(idsOf(await list(`q=${marker}`, i2))).toEqual([sharedWithOther.id])
  })

  it('totals only count their own applications', async () => {
    const res = await list(`job_opening_id=${opening.id}`, i1)
    expect(res.body.pagination.total).toBe(1)
    expect((await list(`job_opening_id=${opening.id}`, recruiter)).body.pagination.total).toBe(3)
  })

  it('an injection or odd value in filters cannot widen the result', async () => {
    for (const q of [`' OR 1=1 --`, `%`, `_`, `${marker}' OR ''='`]) {
      const res = await list(`q=${encodeURIComponent(q)}`, i1)
      expect(res.status).toBe(200)
      for (const a of res.body.applications) expect([mine.id]).toContain(a.id)
    }
  })

  it('filter options show only what they can see', async () => {
    const options = (await i1.get('/api/applications/filter-options')).body
    expect(options.openings.map((o) => o.id)).toContain(opening.id)
    const other = await apiOpening(recruiter, { title: `Hidden ${tag()}` })
    await apiApplication(recruiter, other.id)
    expect((await i1.get('/api/applications/filter-options')).body.openings.map((o) => o.id)).not.toContain(other.id)
    expect((await recruiter.get('/api/applications/filter-options')).body.openings.map((o) => o.id)).toContain(other.id)
  })

  it('cannot use recruiter-only list features: export (403) and bulk (403)', async () => {
    expect((await i1.get('/api/applications/export.csv')).status).toBe(403)
    expect((await i1.post('/api/applications/bulk').send({ action: 'reject', ids: [mine.id] })).status).toBe(403)
    expect((await pool.query('SELECT rejected_at FROM applications WHERE id = $1', [mine.id])).rows[0].rejected_at).toBeNull()
  })

  it('401 for everything when signed out', async () => {
    for (const url of ['/api/applications', '/api/applications?q=x', '/api/applications/filter-options', '/api/applications/export.csv']) {
      expect((await request(app).get(url)).status, url).toBe(401)
    }
    expect((await request(app).post('/api/applications/bulk').send({ action: 'advance', ids: [1] })).status).toBe(401)
  })
})
