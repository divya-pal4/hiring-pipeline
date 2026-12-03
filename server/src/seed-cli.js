import { pool } from './db.js'
import { DEV_SEED_PASSWORD, seedUsers } from './seed.js'

// Creates (or refreshes) the five demo accounts. Safe to run again: it never duplicates users and never changes a role.
//   npm run seed            always seeds (development default password, or SEED_PASSWORD)
//   npm run seed:if-enabled seeds only when SEED_DEMO_USERS=true (used by the production start command, so the
//                           accounts are created from environment variables, with no public seed endpoint)
// In production the password MUST come from SEED_PASSWORD (at least 10 characters, not the development one).
try {
  const production = process.env.NODE_ENV === 'production'
  if (process.argv.includes('--if-enabled') && process.env.SEED_DEMO_USERS !== 'true') {
    console.log('Demo user seeding skipped (set SEED_DEMO_USERS=true to enable it).')
  } else {
    const password = process.env.SEED_PASSWORD || (production ? null : DEV_SEED_PASSWORD)
    if (!password) throw new Error('SEED_PASSWORD must be set when NODE_ENV=production')
    if (production && (password.length < 10 || password === DEV_SEED_PASSWORD)) {
      throw new Error('In production SEED_PASSWORD must be at least 10 characters and must not be the development password')
    }
    const count = await seedUsers(pool, password)
    console.log(`Seeded ${count} users`) // never prints the password
  }
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
