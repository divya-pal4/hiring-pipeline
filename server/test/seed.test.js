import { afterAll, describe, expect, it } from 'vitest'
import { pool } from '../src/db.js'
import { SEED_USERS, seedUsers } from '../src/seed.js'

afterAll(() => pool.end())

describe('seedUsers', () => {
  it('creates 2 recruiters and 3 interviewers with bcrypt hashes, and is repeatable', async () => {
    await seedUsers(pool, 'SeedTest123!')
    await seedUsers(pool, 'SeedTest123!')
    const { rows } = await pool.query(
      `SELECT role, count(*)::int AS n FROM users WHERE email = ANY($1) GROUP BY role ORDER BY role`,
      [SEED_USERS.map((u) => u.email)],
    )
    expect(rows).toEqual([{ role: 'interviewer', n: 3 }, { role: 'recruiter', n: 2 }])

    const hashes = await pool.query('SELECT password_hash FROM users WHERE email = ANY($1)', [SEED_USERS.map((u) => u.email)])
    for (const h of hashes.rows) {
      expect(h.password_hash).toMatch(/^\$2[aby]\$10\$/)
      expect(h.password_hash).not.toContain('SeedTest123!')
    }
  })
})
