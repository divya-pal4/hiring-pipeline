import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runMigrations } from '../src/migrate.js'
import { pool } from '../src/db.js'

afterAll(() => pool.end())

describe('migration runner', () => {
  it('applied every migration file in order (global setup already ran them)', async () => {
    const files = (await fs.readdir(new URL('../migrations', import.meta.url))).sort()
    const { rows } = await pool.query('SELECT name FROM schema_migrations ORDER BY name')
    expect(rows.map((r) => r.name)).toEqual(files)
  })

  it('creates all expected tables', async () => {
    const { rows } = await pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    )
    const names = rows.map((r) => r.table_name)
    for (const t of [
      'users', 'job_openings', 'applications', 'application_panel', 'application_events',
      'interviews', 'alert_dismissals', 'session', 'schema_migrations',
    ]) {
      expect(names).toContain(t)
    }
  })

  it('is safe to rerun: nothing is applied the second time', async () => {
    expect(await runMigrations(pool)).toEqual([])
  })

  it('refuses to continue if an applied migration file was edited', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mig-'))
    await fs.writeFile(path.join(dir, '001_a.sql'), 'SELECT 1;')
    // Same file name as the real, already-applied 001_users.sql but different contents.
    await fs.writeFile(path.join(dir, '001_users.sql'), 'SELECT 1;')
    await expect(runMigrations(pool, dir)).rejects.toThrow(/modified after it was applied/)
  })

  it('rolls back a failing migration and records nothing for it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mig-'))
    for (const f of (await fs.readdir(new URL('../migrations', import.meta.url)))) {
      await fs.copyFile(new URL(`../migrations/${f}`, import.meta.url), path.join(dir, f))
    }
    await fs.writeFile(path.join(dir, '999_bad.sql'), 'CREATE TABLE half_done (id int); SELECT * FROM nope;')
    await expect(runMigrations(pool, dir)).rejects.toThrow(/999_bad.sql failed/)
    const { rows } = await pool.query(`SELECT to_regclass('half_done') AS t`)
    expect(rows[0].t).toBeNull()
    const rec = await pool.query(`SELECT 1 FROM schema_migrations WHERE name = '999_bad.sql'`)
    expect(rec.rowCount).toBe(0)
  })
})
