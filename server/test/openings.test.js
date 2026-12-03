import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { createApplication, dbError } from './helpers.js'

const PASSWORD = 'TestPass123!'
const app = createApp()
const valid = { title: 'Sales Lead', department: 'Sales', description: 'Lead the team' }

let recruiter, interviewer
const login = async (email) => {
  const agent = request.agent(app)
  expect((await agent.post('/api/auth/login').send({ email, password: PASSWORD })).status).toBe(200)
  return agent
}

beforeAll(async () => {
  await seedUsers(pool, PASSWORD)
  recruiter = await login('recruiter1@demo.test')
  interviewer = await login('interviewer1@demo.test')
})
afterAll(() => pool.end())

const create = async (overrides = {}) => (await recruiter.post('/api/openings').send({ ...valid, ...overrides })).body.opening
const idsOf = async (query = '') => (await recruiter.get(`/api/openings${query}`)).body.openings.map((o) => o.id)

describe('permissions', () => {
  const calls = [
    ['get', '/api/openings'],
    ['get', '/api/openings/1'],
    ['post', '/api/openings'],
    ['patch', '/api/openings/1'],
    ['post', '/api/openings/1/archive'],
    ['post', '/api/openings/1/restore'],
    ['delete', '/api/openings/1'],
  ]

  it.each(calls)('%s %s returns 401 when not signed in', async (method, url) => {
    expect((await request(app)[method](url).send({ title: 'x' })).status).toBe(401)
  })

  it.each(calls)('%s %s returns 403 for an interviewer', async (method, url) => {
    expect((await interviewer[method](url).send({ title: 'x' })).status).toBe(403)
  })

  it('does not let an interviewer change anything even for a real opening', async () => {
    const opening = await create()
    expect((await interviewer.post(`/api/openings/${opening.id}/archive`)).status).toBe(403)
    expect((await interviewer.patch(`/api/openings/${opening.id}`).send({ title: 'Hacked' })).status).toBe(403)
    const { rows } = await pool.query('SELECT title, archived_at FROM job_openings WHERE id = $1', [opening.id])
    expect(rows[0]).toEqual({ title: 'Sales Lead', archived_at: null })
  })
})

describe('create and read', () => {
  it('creates an opening (201) owned by the signed-in recruiter, defaulting to open', async () => {
    const res = await recruiter.post('/api/openings').send(valid)
    expect(res.status).toBe(201)
    expect(res.body.opening).toMatchObject({ ...valid, status: 'open', archived_at: null })
    const { rows } = await pool.query(`SELECT id FROM users WHERE email = 'recruiter1@demo.test'`)
    expect(res.body.opening.created_by).toBe(rows[0].id)
  })

  it('trims whitespace', async () => {
    const opening = await create({ title: '  Padded  ', department: ' Ops ' })
    expect(opening).toMatchObject({ title: 'Padded', department: 'Ops' })
  })

  it('gets one opening, including its application count', async () => {
    const opening = await create()
    await createApplication(opening.id, opening.created_by)
    const res = await recruiter.get(`/api/openings/${opening.id}`)
    expect(res.status).toBe(200)
    expect(res.body.opening).toMatchObject({ id: opening.id, title: 'Sales Lead', application_count: 1 })
  })

  it('rejects invalid bodies with 400 and creates nothing', async () => {
    const before = (await idsOf('?archived=all')).length
    const bad = [
      {},
      { ...valid, title: '' },
      { ...valid, title: '   ' },
      { ...valid, department: undefined },
      { ...valid, title: 'x'.repeat(201) },
      { ...valid, status: 'paused' },
      { ...valid, title: 123 },
      { ...valid, archived_at: '2020-01-01' }, // unknown field
      { ...valid, created_by: 1 },
    ]
    for (const body of bad) {
      const res = await recruiter.post('/api/openings').send(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(res.body.error).toBe('Invalid request')
    }
    expect((await idsOf('?archived=all')).length).toBe(before)
  })
})

describe('edit', () => {
  it('updates only the given fields, including status', async () => {
    const opening = await create()
    const res = await recruiter.patch(`/api/openings/${opening.id}`).send({ title: 'Senior Sales Lead', status: 'closed' })
    expect(res.status).toBe(200)
    expect(res.body.opening).toMatchObject({ title: 'Senior Sales Lead', status: 'closed', department: 'Sales' })
    expect(new Date(res.body.opening.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(opening.updated_at).getTime())
  })

  it('rejects empty, unknown and invalid fields with 400', async () => {
    const opening = await create()
    for (const body of [{}, { title: '' }, { status: 'archived' }, { archived_at: null }, { id: 5 }, { created_by: 1 }]) {
      expect((await recruiter.patch(`/api/openings/${opening.id}`).send(body)).status, JSON.stringify(body)).toBe(400)
    }
  })

  it('refuses to edit an archived opening (409) until it is restored', async () => {
    const opening = await create()
    await recruiter.post(`/api/openings/${opening.id}/archive`)
    const res = await recruiter.patch(`/api/openings/${opening.id}`).send({ title: 'Nope' })
    expect(res.status).toBe(409)
    await recruiter.post(`/api/openings/${opening.id}/restore`)
    expect((await recruiter.patch(`/api/openings/${opening.id}`).send({ title: 'Now fine' })).status).toBe(200)
  })
})

describe('archive and restore', () => {
  it('hides an archived opening from the default list and shows it under archived=true', async () => {
    const opening = await create()
    expect(await idsOf()).toContain(opening.id)

    const archived = await recruiter.post(`/api/openings/${opening.id}/archive`)
    expect(archived.status).toBe(200)
    expect(archived.body.opening.archived_at).not.toBeNull()

    expect(await idsOf()).not.toContain(opening.id)
    expect(await idsOf('?archived=false')).not.toContain(opening.id)
    expect(await idsOf('?archived=true')).toContain(opening.id)
    expect(await idsOf('?archived=all')).toContain(opening.id)
    // still readable directly, and clearly marked archived
    expect((await recruiter.get(`/api/openings/${opening.id}`)).body.opening.archived_at).not.toBeNull()
  })

  it('restores an opening so it is active again', async () => {
    const opening = await create()
    await recruiter.post(`/api/openings/${opening.id}/archive`)
    const restored = await recruiter.post(`/api/openings/${opening.id}/restore`)
    expect(restored.status).toBe(200)
    expect(restored.body.opening.archived_at).toBeNull()
    expect(await idsOf()).toContain(opening.id)
    expect(await idsOf('?archived=true')).not.toContain(opening.id)
  })

  it('archiving keeps its applications', async () => {
    const opening = await create()
    const application = await createApplication(opening.id, opening.created_by)
    await recruiter.post(`/api/openings/${opening.id}/archive`)
    const { rowCount } = await pool.query('SELECT 1 FROM applications WHERE id = $1', [application.id])
    expect(rowCount).toBe(1)
    expect((await recruiter.get(`/api/openings/${opening.id}`)).body.opening.application_count).toBe(1)
  })

  it('returns 409 for archiving twice or restoring an active opening', async () => {
    const opening = await create()
    expect((await recruiter.post(`/api/openings/${opening.id}/restore`)).status).toBe(409)
    await recruiter.post(`/api/openings/${opening.id}/archive`)
    expect((await recruiter.post(`/api/openings/${opening.id}/archive`)).status).toBe(409)
  })

  it('rejects a bad archived filter with 400', async () => {
    expect((await recruiter.get('/api/openings?archived=maybe')).status).toBe(400)
  })

  it('the database refuses new applications on an archived opening, and accepts them after restore', async () => {
    const opening = await create()
    await recruiter.post(`/api/openings/${opening.id}/archive`)
    const err = await dbError(createApplication(opening.id, opening.created_by))
    expect(err.code).toBe('23514')
    expect(err.message).toMatch(/archived job opening/)
    await recruiter.post(`/api/openings/${opening.id}/restore`)
    await createApplication(opening.id, opening.created_by)
  })
})

describe('missing ids and deletion', () => {
  it('returns 404 with a JSON error for unknown and malformed ids on every route', async () => {
    for (const id of ['999999999', 'abc', '0x1', '-1']) {
      for (const [method, suffix, body] of [
        ['get', '', undefined],
        ['patch', '', { title: 'x' }],
        ['post', '/archive', undefined],
        ['post', '/restore', undefined],
      ]) {
        const res = await recruiter[method](`/api/openings/${id}${suffix}`).send(body)
        expect(res.status, `${method} ${id}${suffix}`).toBe(404)
        expect(res.body).toEqual({ error: 'Job opening not found' })
      }
    }
  })

  it('has no delete: DELETE returns 405 and the opening survives', async () => {
    const opening = await create()
    const res = await recruiter.delete(`/api/openings/${opening.id}`)
    expect(res.status).toBe(405)
    expect(res.body.error).toMatch(/Archive/)
    expect((await recruiter.get(`/api/openings/${opening.id}`)).status).toBe(200)
  })
})
