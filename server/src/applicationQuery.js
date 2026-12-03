import { z } from 'zod'
import { pool } from './db.js'
import { STAGES } from './pipeline.js'

// ---- request validation ---------------------------------------------------------------------

export const SORT_FIELDS = ['created_at', 'stage', 'updated_at'] // application date, stage, last update
const filters = {
  q: z.string().trim().max(100).optional(),
  job_opening_id: z.coerce.number().int().positive().optional(),
  stage: z.enum(STAGES).optional(),
  source: z.string().trim().min(1).max(100).optional(),
}
const sorting = {
  sort: z.enum(SORT_FIELDS).default('created_at'),
  order: z.enum(['asc', 'desc']).default('desc'),
}

// strictObject: an unknown or misspelt parameter is a 400, not silently ignored.
export const listQuerySchema = z.strictObject({
  ...filters,
  rejected: z.enum(['true', 'false']).optional(), // only rejected / only not rejected
  ...sorting,
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(25),
})

// The export takes the same search, filters and sorting, but no paging and no "rejected" filter:
// it always means "open applications" (see docs/decisions.md, D36).
export const exportQuerySchema = z.strictObject({ ...filters, ...sorting })

// ---- SQL building ---------------------------------------------------------------------------
// Sort expressions come from this fixed map; client input only ever selects a key, never becomes SQL.
const STAGE_ORDER = `array_position(ARRAY[${STAGES.map((s) => `'${s}'`).join(',')}]::text[], a.stage)`
const SORT_SQL = { created_at: 'a.created_at', updated_at: 'a.updated_at', stage: STAGE_ORDER }
const ORDER_SQL = { asc: 'ASC', desc: 'DESC' }

// % and _ typed by the user must match themselves, not act as wildcards.
const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&')

// Builds the JOIN + WHERE for one viewer. Everything the client sent becomes a $n parameter.
//   mode 'list'   : archived openings hidden unless one opening is asked for by id (how the opening page works)
//   mode 'export' : open applications only: opening not archived AND not rejected, always
export function buildScope(user, f, mode = 'list') {
  const params = []
  const add = (value) => (params.push(value), `$${params.length}`)
  const where = []
  let join = ''

  // The access boundary comes first and is independent of every filter:
  // an interviewer's rows are limited to applications they are on the panel for.
  if (user.role === 'interviewer') {
    join = `JOIN application_panel p ON p.application_id = a.id AND p.interviewer_id = ${add(user.id)}`
  }

  if (mode === 'export') {
    where.push('o.archived_at IS NULL', 'a.rejected_at IS NULL')
    if (f.job_opening_id) where.push(`a.job_opening_id = ${add(f.job_opening_id)}`)
  } else if (f.job_opening_id) {
    where.push(`a.job_opening_id = ${add(f.job_opening_id)}`)
  } else {
    where.push('o.archived_at IS NULL')
  }
  if (f.stage) where.push(`a.stage = ${add(f.stage)}`)
  if (f.source) where.push(`LOWER(a.source) = LOWER(${add(f.source)})`)
  if (f.rejected === 'true') where.push('a.rejected_at IS NOT NULL')
  if (f.rejected === 'false') where.push('a.rejected_at IS NULL')
  if (f.q) {
    // Every word must appear in the name or the email (case-insensitive), so "lovelace ada" finds "Ada Lovelace".
    for (const word of f.q.split(/\s+/).filter(Boolean).slice(0, 8)) {
      const p = add(`%${escapeLike(word)}%`)
      where.push(`(a.candidate_name ILIKE ${p} OR a.candidate_email ILIKE ${p})`)
    }
  }
  return { join, whereSql: where.join(' AND '), params }
}

const orderBy = (f) => `ORDER BY ${SORT_SQL[f.sort]} ${ORDER_SQL[f.order]}, a.created_at DESC, a.id DESC`
const FROM = 'FROM applications a JOIN job_openings o ON o.id = a.job_opening_id'

// One page of rows plus the total number of matches, both computed by PostgreSQL.
export async function searchApplications(user, f) {
  const { join, whereSql, params } = buildScope(user, f)
  const limit = `$${params.length + 1}`
  const offset = `$${params.length + 2}`
  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT a.*, o.title AS opening_title, o.archived_at AS opening_archived_at
       ${FROM} ${join} WHERE ${whereSql} ${orderBy(f)} LIMIT ${limit} OFFSET ${offset}`,
      [...params, f.page_size, (f.page - 1) * f.page_size],
    ),
    pool.query(`SELECT count(*) AS total ${FROM} ${join} WHERE ${whereSql}`, params),
  ])
  const total = count.rows[0].total
  return {
    rows: rows.rows,
    pagination: { page: f.page, page_size: f.page_size, total, total_pages: Math.ceil(total / f.page_size) },
  }
}

export const EXPORT_ROW_LIMIT = 10000

// All matching open applications, at most limit + 1 rows so the caller can tell the limit was exceeded.
export async function exportApplications(user, f) {
  const { join, whereSql, params } = buildScope(user, f, 'export')
  const { rows } = await pool.query(
    `SELECT a.id, a.candidate_name, a.candidate_email, a.source, a.stage, a.created_at, a.stage_entered_at, a.updated_at,
            o.title AS opening_title, o.department AS opening_department
     ${FROM} ${join} WHERE ${whereSql} ${orderBy(f)} LIMIT ${EXPORT_ROW_LIMIT + 1}`,
    params,
  )
  return rows
}

// Values for the filter drop-downs, limited to what this viewer may see.
export async function filterOptions(user) {
  const { join, params } = buildScope(user, {})
  const base = `${FROM} ${join} WHERE o.archived_at IS NULL`
  const [openings, sources] = await Promise.all([
    pool.query(`SELECT DISTINCT o.id, o.title ${base} ORDER BY o.title, o.id`, params),
    pool.query(`SELECT DISTINCT a.source ${base} ORDER BY a.source`, params),
  ])
  return { openings: openings.rows, sources: sources.rows.map((r) => r.source) }
}
