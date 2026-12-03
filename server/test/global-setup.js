import pg from 'pg'
import { runMigrations } from '../src/migrate.js'

// Runs once before all tests: wipe the TEST database and build it fresh from the migrations.
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL
  if (!url) throw new Error('TEST_DATABASE_URL is not set (see .env.example)')
  const dbName = new URL(url).pathname.slice(1)
  // Safety guard: the reset below is destructive, so it only runs against databases named *_test.
  if (!dbName.endsWith('_test')) throw new Error(`Refusing to reset "${dbName}": name must end in _test`)

  const pool = new pg.Pool({ connectionString: url })
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await runMigrations(pool)
  } finally {
    await pool.end()
  }
}
