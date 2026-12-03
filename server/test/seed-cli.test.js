import bcrypt from 'bcrypt'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pool } from '../src/db.js'
import { DEV_SEED_PASSWORD, SEED_USERS, seedUsers } from '../src/seed.js'
import { TEST_PASSWORD } from './helpers.js'

const run = promisify(execFile)
const emails = SEED_USERS.map((u) => u.email)

// Runs the real seed script in a separate process, the way the production start command does.
// Only the variables listed here are passed (plus PATH), so the test database is the only database it can touch.
async function seedCli(env, ...args) {
  try {
    const { stdout, stderr } = await run(process.execPath, ['src/seed-cli.js', ...args], {
      cwd: new URL('..', import.meta.url).pathname,
      env: { PATH: process.env.PATH, DATABASE_URL: process.env.TEST_DATABASE_URL, ...env },
    })
    return { code: 0, stdout, stderr }
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr }
  }
}
const hashes = async () =>
  (await pool.query('SELECT email, password_hash, role FROM users WHERE email = ANY($1) ORDER BY email', [emails])).rows
const canLogIn = async (email, password) => {
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE email = $1', [email])
  return bcrypt.compare(password, rows[0].password_hash)
}

beforeAll(() => seedUsers(pool, TEST_PASSWORD))
afterAll(async () => {
  await seedUsers(pool, TEST_PASSWORD) // leave the shared test database the way the other test files expect it
  await pool.end()
})

describe('seed script in production mode', () => {
  const GOOD = 'a-long-production-password'

  it('refuses to run without SEED_PASSWORD, and changes nothing', async () => {
    const before = await hashes()
    const res = await seedCli({ NODE_ENV: 'production' })
    expect(res.code).toBe(1)
    expect(res.stderr).toMatch(/SEED_PASSWORD must be set/)
    expect(await hashes()).toEqual(before)
  })

  it('refuses a short password and the well-known development password, and changes nothing', async () => {
    const before = await hashes()
    for (const SEED_PASSWORD of ['short', '123456789', DEV_SEED_PASSWORD]) {
      const res = await seedCli({ NODE_ENV: 'production', SEED_PASSWORD })
      expect(res.code, SEED_PASSWORD).toBe(1)
      expect(res.stderr).toMatch(/at least 10 characters/)
    }
    expect(await hashes()).toEqual(before)
  })

  it('--if-enabled does nothing unless SEED_DEMO_USERS is exactly "true"', async () => {
    const before = await hashes()
    for (const extra of [{}, { SEED_DEMO_USERS: 'false' }, { SEED_DEMO_USERS: '1' }, { SEED_DEMO_USERS: 'TRUE' }, { SEED_DEMO_USERS: '' }]) {
      const res = await seedCli({ NODE_ENV: 'production', SEED_PASSWORD: GOOD, ...extra }, '--if-enabled')
      expect(res.code, JSON.stringify(extra)).toBe(0)
      expect(res.stdout).toMatch(/skipped/)
    }
    expect(await hashes()).toEqual(before)
    expect(await canLogIn('recruiter1@demo.test', TEST_PASSWORD)).toBe(true)
  })

  it('--if-enabled with SEED_DEMO_USERS=true creates the five accounts with bcrypt hashes of SEED_PASSWORD, and never prints it', async () => {
    const res = await seedCli({ NODE_ENV: 'production', SEED_PASSWORD: GOOD, SEED_DEMO_USERS: 'true' }, '--if-enabled')
    expect(res.code).toBe(0)
    expect(res.stdout).toContain('Seeded 5 users')
    expect(res.stdout + res.stderr).not.toContain(GOOD)

    const rows = await hashes()
    expect(rows).toHaveLength(5)
    expect(rows.filter((r) => r.role === 'recruiter')).toHaveLength(2)
    expect(rows.filter((r) => r.role === 'interviewer')).toHaveLength(3)
    for (const r of rows) {
      expect(r.password_hash).toMatch(/^\$2[aby]\$10\$/)
      expect(r.password_hash).not.toContain(GOOD)
    }
    expect(await canLogIn('recruiter1@demo.test', GOOD)).toBe(true)
    expect(await canLogIn('recruiter1@demo.test', DEV_SEED_PASSWORD)).toBe(false) // the public dev password does not work
  })

  it('is repeatable: running it again keeps exactly five accounts, same roles, and the password stays the configured one', async () => {
    const first = (await hashes()).map((r) => [r.email, r.role])
    for (let i = 0; i < 2; i++) {
      const res = await seedCli({ NODE_ENV: 'production', SEED_PASSWORD: GOOD, SEED_DEMO_USERS: 'true' }, '--if-enabled')
      expect(res.code).toBe(0)
    }
    expect((await hashes()).map((r) => [r.email, r.role])).toEqual(first)
    expect((await pool.query("SELECT count(*) FROM users WHERE email LIKE '%@demo.test'")).rows[0].count).toBe(5)
    expect(await canLogIn('interviewer3@demo.test', GOOD)).toBe(true)
  })
})

describe('seed script in development mode', () => {
  it('works without any configuration and uses the development password', async () => {
    const res = await seedCli({ NODE_ENV: 'development' })
    expect(res.code).toBe(0)
    expect(await canLogIn('recruiter2@demo.test', DEV_SEED_PASSWORD)).toBe(true)
  })
})

describe('production configuration guard', () => {
  it('the server and the scripts refuse to start in production without DATABASE_URL (instead of silently using localhost)', async () => {
    for (const script of ['src/index.js', 'src/migrate-cli.js', 'src/seed-cli.js']) {
      try {
        await run(process.execPath, [script], {
          cwd: new URL('..', import.meta.url).pathname,
          env: { PATH: process.env.PATH, NODE_ENV: 'production', SESSION_SECRET: 'x', SEED_PASSWORD: 'a-long-production-password' },
        })
        throw new Error(`${script} started without DATABASE_URL`)
      } catch (err) {
        expect(err.stderr, script).toMatch(/DATABASE_URL must be set in production/)
      }
    }
  })
})
