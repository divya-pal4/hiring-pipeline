import { pool } from '../src/db.js'

let counter = 0
const next = () => ++counter

export async function createUser(role = 'recruiter', email = `user${next()}@example.com`) {
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, 'hash', 'Test User', $2) RETURNING *`,
    [email, role],
  )
  return rows[0]
}

export async function createOpening(createdBy) {
  const { rows } = await pool.query(
    `INSERT INTO job_openings (title, department, created_by) VALUES ('Engineer', 'Engineering', $1) RETURNING *`,
    [createdBy],
  )
  return rows[0]
}

export async function createApplication(openingId, createdBy, email = `cand${next()}@example.com`) {
  const { rows } = await pool.query(
    `INSERT INTO applications (job_opening_id, candidate_name, candidate_email, created_by)
     VALUES ($1, 'Candidate', $2, $3) RETURNING *`,
    [openingId, email, createdBy],
  )
  return rows[0]
}

export async function addEvent(applicationId, actorId, type, cols = {}) {
  const { rows } = await pool.query(
    `INSERT INTO application_events (application_id, actor_id, event_type, from_stage, to_stage, body)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [applicationId, actorId, type, cols.from ?? null, cols.to ?? null, cols.body ?? null],
  )
  return rows[0]
}

// Resolves with the Postgres error (code + constraint) so tests can assert exactly what the DB refused.
export async function dbError(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('Expected the database to reject the statement, but it succeeded')
}

export const TEST_PASSWORD = 'TestPass123!'

// A Supertest agent that keeps the session cookie after logging in through the real endpoint.
export async function loginAs(app, email, password = TEST_PASSWORD) {
  const { default: request } = await import('supertest')
  const agent = request.agent(app)
  const res = await agent.post('/api/auth/login').send({ email, password })
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`)
  return agent
}

let seq = 0
export async function apiOpening(recruiter, overrides = {}) {
  const res = await recruiter.post('/api/openings').send({ title: 'Role', department: 'Dept', ...overrides })
  return res.body.opening
}
export async function apiApplication(recruiter, openingId, overrides = {}) {
  const res = await recruiter
    .post('/api/applications')
    .send({ job_opening_id: openingId, candidate_name: 'Cand', candidate_email: `c${++seq}-${Date.now()}@mail.test`, ...overrides })
  if (res.status !== 201) throw new Error(`create application failed: ${res.status} ${JSON.stringify(res.body)}`)
  return res.body.application
}
export const eventsOf = async (applicationId) =>
  (await pool.query('SELECT * FROM application_events WHERE application_id = $1 ORDER BY created_at, id', [applicationId])).rows
