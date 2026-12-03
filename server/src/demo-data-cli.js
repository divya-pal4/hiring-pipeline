import { pool } from './db.js'
import { seedDemoData } from './demo-data.js'

// Creates the demo openings, applications, panels, interviews and timelines. Opt-in and repeatable.
//   npm run seed:demo-data              runs only if SEED_DEMO_DATA=true; otherwise it REFUSES (exit 1)
//   npm run seed:demo-data:if-enabled   used by the production start command: skips quietly (exit 0) unless SEED_DEMO_DATA=true
// Needs the demo users to exist already (SEED_DEMO_USERS=true runs before it in the start command).
try {
  const enabled = process.env.SEED_DEMO_DATA === 'true'
  if (!enabled && process.argv.includes('--if-enabled')) {
    console.log('Demo data seeding skipped (set SEED_DEMO_DATA=true to enable it).')
  } else if (!enabled) {
    throw new Error('Refusing to seed demo data: set SEED_DEMO_DATA=true to confirm.')
  } else {
    const s = await seedDemoData()
    console.log(
      `Demo data: ${s.openings.created} openings and ${s.applications.created} applications created ` +
        `(${s.openings.existing} openings and ${s.applications.existing} applications already existed); ` +
        `${s.events} timeline events, ${s.panel} panel assignments, ${s.interviews} interviews added.`,
    )
  }
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
