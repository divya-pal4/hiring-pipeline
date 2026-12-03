import bcrypt from 'bcrypt'

export const DEV_SEED_PASSWORD = 'DemoPass123!' // development only, see docs/deployment.md

export const SEED_USERS = [
  { email: 'recruiter1@demo.test', name: 'Riya Recruiter', role: 'recruiter' },
  { email: 'recruiter2@demo.test', name: 'Ravi Recruiter', role: 'recruiter' },
  { email: 'interviewer1@demo.test', name: 'Ines Interviewer', role: 'interviewer' },
  { email: 'interviewer2@demo.test', name: 'Ivan Interviewer', role: 'interviewer' },
  { email: 'interviewer3@demo.test', name: 'Isha Interviewer', role: 'interviewer' },
]

// Repeatable: running it again updates name and password but never duplicates users
// and never changes a role (the database would refuse for users on a panel anyway).
export async function seedUsers(pool, password) {
  const hash = await bcrypt.hash(password, 10)
  for (const u of SEED_USERS) {
    await pool.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, $4)
       ON CONFLICT ((LOWER(email))) DO UPDATE SET password_hash = EXCLUDED.password_hash, name = EXCLUDED.name`,
      [u.email, hash, u.name, u.role],
    )
  }
  return SEED_USERS.length
}
