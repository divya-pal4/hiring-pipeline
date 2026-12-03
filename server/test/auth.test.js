import bcrypt from 'bcrypt'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'
import { requireApplicationAccess, requireRole } from '../src/middleware/auth.js'
import { seedUsers } from '../src/seed.js'
import { createApplication, createOpening } from './helpers.js'

const PASSWORD = 'TestPass123!'
const recruiterCreds = { email: 'recruiter1@demo.test', password: PASSWORD }
const interviewerCreds = { email: 'interviewer1@demo.test', password: PASSWORD }

// Throw-away routes that exercise the middleware (real endpoints arrive in later steps).
const extraRoutes = (app) => {
  app.get('/api/test/recruiter-only', requireRole('recruiter'), (req, res) => res.json({ ok: true }))
  app.get('/api/test/interviewer-only', requireRole('interviewer'), (req, res) => res.json({ ok: true }))
  app.get('/api/test/applications/:id', requireApplicationAccess(), (req, res) => res.json(req.application))
}
const app = createApp({ extraRoutes })

const login = async (creds) => {
  const agent = request.agent(app)
  const res = await agent.post('/api/auth/login').send(creds)
  return { agent, res }
}
const sidFrom = (res) => {
  const cookie = res.headers['set-cookie']?.find((c) => c.startsWith('sid='))
  return cookie && decodeURIComponent(cookie.split(';')[0].slice(4)).slice(2).split('.')[0]
}

beforeAll(async () => {
  await pool.query('DELETE FROM "session"')
  await seedUsers(pool, PASSWORD)
})
afterAll(() => pool.end())

describe('POST /api/auth/login', () => {
  it('logs a recruiter in', async () => {
    const { res } = await login(recruiterCreds)
    expect(res.status).toBe(200)
    expect(res.body.user).toMatchObject({ email: 'recruiter1@demo.test', role: 'recruiter' })
  })

  it('logs an interviewer in (email is case-insensitive)', async () => {
    const { res } = await login({ email: 'INTERVIEWER1@demo.test', password: PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body.user.role).toBe('interviewer')
  })

  it('rejects a wrong password with a generic 401', async () => {
    const { res } = await login({ ...recruiterCreds, password: 'wrong' })
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'Invalid email or password' })
  })

  it('answers an unknown email exactly like a wrong password', async () => {
    const wrongPassword = await login({ ...recruiterCreds, password: 'wrong' })
    const unknownEmail = await login({ email: 'nobody@demo.test', password: 'wrong' })
    expect(unknownEmail.res.status).toBe(wrongPassword.res.status)
    expect(unknownEmail.res.body).toEqual(wrongPassword.res.body)
  })

  it('rejects missing credentials with 400 and sets no cookie', async () => {
    for (const body of [{}, { email: 'recruiter1@demo.test' }, { password: PASSWORD }, { email: '', password: '' }]) {
      const { res } = await login(body)
      expect(res.status).toBe(400)
      expect(res.headers['set-cookie']).toBeUndefined()
    }
  })

  it('never returns the password hash', async () => {
    const { res, agent } = await login(recruiterCreds)
    const me = await agent.get('/api/auth/me')
    for (const text of [JSON.stringify(res.body), JSON.stringify(me.body), res.text, me.text]) {
      expect(text).not.toMatch(/password|\$2[aby]\$/i)
    }
  })

  it('rate-limits repeated failed attempts but not successful ones', async () => {
    const limited = createApp({ loginLimit: 3 })
    for (let i = 0; i < 5; i++) {
      expect((await request(limited).post('/api/auth/login').send(recruiterCreds)).status).toBe(200)
    }
    for (let i = 0; i < 3; i++) {
      expect((await request(limited).post('/api/auth/login').send({ ...recruiterCreds, password: 'x' })).status).toBe(401)
    }
    const blocked = await request(limited).post('/api/auth/login').send(recruiterCreds)
    expect(blocked.status).toBe(429)
  })
})

describe('session handling', () => {
  it('sets an HttpOnly, SameSite=Lax cookie (not Secure outside production)', async () => {
    const { res } = await login(recruiterCreds)
    const cookie = res.headers['set-cookie'].find((c) => c.startsWith('sid='))
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    expect(cookie).not.toMatch(/Secure/i)
  })

  it('sets a Secure cookie in production behind a TLS-terminating proxy', async () => {
    const prod = createApp({ production: true })
    const res = await request(prod).post('/api/auth/login').set('X-Forwarded-Proto', 'https').send(recruiterCreds)
    expect(res.status).toBe(200)
    expect(res.headers['set-cookie'].find((c) => c.startsWith('sid='))).toMatch(/Secure/i)
  })

  it('stores only the user id in the session row', async () => {
    const { res } = await login(recruiterCreds)
    const { rows } = await pool.query('SELECT sess FROM "session" WHERE sid = $1', [sidFrom(res)])
    expect(Object.keys(rows[0].sess).sort()).toEqual(['cookie', 'userId'])
  })

  it('issues a new session id on login and deletes the old one (session fixation)', async () => {
    const { agent, res: first } = await login(recruiterCreds)
    const oldSid = sidFrom(first)
    const second = await agent.post('/api/auth/login').send(interviewerCreds)
    const newSid = sidFrom(second)
    expect(newSid).toBeTruthy()
    expect(newSid).not.toBe(oldSid)
    const { rowCount } = await pool.query('SELECT 1 FROM "session" WHERE sid = $1', [oldSid])
    expect(rowCount).toBe(0)
  })

  it('logout destroys the session row, clears the cookie, and invalidates the old cookie', async () => {
    const { agent, res } = await login(recruiterCreds)
    const sid = sidFrom(res)
    const cookieHeader = res.headers['set-cookie'][0].split(';')[0]

    const out = await agent.post('/api/auth/logout')
    expect(out.status).toBe(200)
    expect(out.headers['set-cookie'].find((c) => c.startsWith('sid='))).toMatch(/Expires=Thu, 01 Jan 1970/)
    expect((await pool.query('SELECT 1 FROM "session" WHERE sid = $1', [sid])).rowCount).toBe(0)

    expect((await agent.get('/api/auth/me')).status).toBe(401)
    // Replaying the stolen/old cookie directly must not work either.
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieHeader)).status).toBe(401)
  })
})

describe('GET /api/auth/me', () => {
  it('returns 401 when not signed in', async () => {
    const res = await request(app).get('/api/auth/me')
    expect(res.status).toBe(401)
  })

  it('returns the signed-in user', async () => {
    const { agent } = await login(interviewerCreds)
    const res = await agent.get('/api/auth/me')
    expect(res.status).toBe(200)
    expect(res.body.user).toEqual({
      id: expect.any(Number),
      email: 'interviewer1@demo.test',
      name: 'Ines Interviewer',
      role: 'interviewer',
    })
  })

  it('rejects a session whose user no longer exists', async () => {
    await pool.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ('temp@demo.test', $1, 'Temp', 'recruiter')`,
      [await bcrypt.hash(PASSWORD, 4)],
    )
    const { agent, res } = await login({ email: 'temp@demo.test', password: PASSWORD })
    expect(res.status).toBe(200)
    expect((await agent.get('/api/auth/me')).status).toBe(200)
    await pool.query(`DELETE FROM users WHERE email = 'temp@demo.test'`)
    expect((await agent.get('/api/auth/me')).status).toBe(401)
  })
})

describe('role middleware', () => {
  it('returns 401 without a session', async () => {
    expect((await request(app).get('/api/test/recruiter-only')).status).toBe(401)
    expect((await request(app).get('/api/test/interviewer-only')).status).toBe(401)
  })

  it('lets a recruiter into the recruiter-only endpoint and refuses an interviewer with 403', async () => {
    const recruiter = (await login(recruiterCreds)).agent
    const interviewer = (await login(interviewerCreds)).agent
    expect((await recruiter.get('/api/test/recruiter-only')).status).toBe(200)
    expect((await interviewer.get('/api/test/recruiter-only')).status).toBe(403)
  })

  it('refuses a recruiter on the interviewer-only endpoint with 403', async () => {
    const recruiter = (await login(recruiterCreds)).agent
    const interviewer = (await login(interviewerCreds)).agent
    expect((await recruiter.get('/api/test/interviewer-only')).status).toBe(403)
    expect((await interviewer.get('/api/test/interviewer-only')).status).toBe(200)
  })

  it('ignores a role claimed by the client', async () => {
    const interviewer = (await login(interviewerCreds)).agent
    const res = await interviewer.get('/api/test/recruiter-only').set('X-Role', 'recruiter').query({ role: 'recruiter' })
    expect(res.status).toBe(403)
  })

  it('takes role changes into effect on the next request (role is read from the DB)', async () => {
    const { rows } = await pool.query(`SELECT id FROM users WHERE email = 'recruiter2@demo.test'`)
    const { agent } = await login({ email: 'recruiter2@demo.test', password: PASSWORD })
    expect((await agent.get('/api/test/recruiter-only')).status).toBe(200)
    await pool.query(`UPDATE users SET role = 'interviewer' WHERE id = $1`, [rows[0].id])
    try {
      expect((await agent.get('/api/test/recruiter-only')).status).toBe(403)
    } finally {
      await pool.query(`UPDATE users SET role = 'recruiter' WHERE id = $1`, [rows[0].id])
    }
  })
})

describe('requireApplicationAccess', () => {
  let application, otherApplication, interviewerId
  beforeAll(async () => {
    const { rows } = await pool.query(`SELECT id, email FROM users WHERE email IN ('recruiter1@demo.test','interviewer1@demo.test')`)
    const recruiterId = rows.find((r) => r.email.startsWith('recruiter')).id
    interviewerId = rows.find((r) => r.email.startsWith('interviewer')).id
    const opening = await createOpening(recruiterId)
    application = await createApplication(opening.id, recruiterId)
    otherApplication = await createApplication(opening.id, recruiterId)
    await pool.query(`INSERT INTO application_panel (application_id, interviewer_id, assigned_by) VALUES ($1,$2,$3)`, [
      application.id, interviewerId, recruiterId,
    ])
  })

  it('401 without a session', async () => {
    expect((await request(app).get(`/api/test/applications/${application.id}`)).status).toBe(401)
  })

  it('lets recruiters open any application', async () => {
    const { agent } = await login(recruiterCreds)
    expect((await agent.get(`/api/test/applications/${otherApplication.id}`)).status).toBe(200)
  })

  it('lets an interviewer open an application they are assigned to', async () => {
    const { agent } = await login(interviewerCreds)
    const res = await agent.get(`/api/test/applications/${application.id}`)
    expect(res.status).toBe(200)
    expect(res.body.id).toBe(application.id)
  })

  it('returns 404 (not 403) for an unassigned or non-existent application, or a bad id', async () => {
    const { agent } = await login(interviewerCreds)
    for (const id of [otherApplication.id, 999999999, 'abc', '1; DROP TABLE users']) {
      expect((await agent.get(`/api/test/applications/${encodeURIComponent(id)}`)).status).toBe(404)
    }
  })
})
