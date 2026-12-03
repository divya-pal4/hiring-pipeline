import { pool } from './db.js'
import { runMigrations } from './migrate.js'

try {
  const ran = await runMigrations(pool, undefined, console.log)
  console.log(ran.length ? `${ran.length} migration(s) applied` : 'Database is up to date')
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
