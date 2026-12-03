import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../migrations')
const LOCK_ID = 727001 // arbitrary number: stops two servers migrating at the same moment

// Applies every NNN_name.sql file that has not been applied yet, in filename order.
// Each file runs in its own transaction together with its schema_migrations row, so a
// failing migration leaves nothing half-applied. It only ever adds; it never drops data.
export async function runMigrations(pool, dir = defaultDir, log = () => {}) {
  const files = (await fs.readdir(dir)).filter((f) => /^\d{3,}_.+\.sql$/.test(f)).sort()
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID])
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       TEXT PRIMARY KEY,
        checksum   TEXT        NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`)
    const { rows } = await client.query('SELECT name, checksum FROM schema_migrations')
    const applied = new Map(rows.map((r) => [r.name, r.checksum]))
    const ran = []

    for (const file of files) {
      const sql = await fs.readFile(path.join(dir, file), 'utf8')
      const checksum = crypto.createHash('sha256').update(sql).digest('hex')
      if (applied.has(file)) {
        // Editing an already-applied migration is a bug: add a new numbered file instead.
        if (applied.get(file) !== checksum) throw new Error(`Migration ${file} was modified after it was applied`)
        continue
      }
      try {
        await client.query('BEGIN')
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file, checksum])
        await client.query('COMMIT')
      } catch (err) {
        await client.query('ROLLBACK')
        throw new Error(`Migration ${file} failed: ${err.message}`)
      }
      log(`applied ${file}`)
      ran.push(file)
    }
    return ran
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {})
    client.release()
  }
}
