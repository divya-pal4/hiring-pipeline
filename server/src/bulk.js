import { pool } from './db.js'
import { advanceApplication, label, rejectApplication, STAGES } from './pipeline.js'
import { HttpError } from './tx.js'

export const BULK_MAX_IDS = 100

// What to run for each action. Both are the SAME functions the single-application endpoints use,
// so every rule (one step only, rejected cannot advance, archived opening, event per change) applies unchanged.
const ACTIONS = {
  advance: {
    run: advanceApplication,
    // worded from the row the transaction returned, not from the earlier read, so it is always accurate
    success: (after) => `Moved from ${label(STAGES[STAGES.indexOf(after.stage) - 1])} to ${label(after.stage)}.`,
  },
  reject: {
    run: rejectApplication,
    success: (after) => `Rejected (was in ${label(after.stage)}).`, // rejecting leaves the stage untouched
  },
}

// Runs the action for each id on its own, one after another. Each application is its own transaction,
// so a refusal (or even a crash) for one candidate never undoes or blocks the others.
// Returns one result per unique id, in the order given.
export async function runBulkAction(action, ids, actorId) {
  const { run, success } = ACTIONS[action]
  const uniqueIds = [...new Set(ids)]

  // Names up front, only to make the report readable (the real checks happen inside each transaction).
  const { rows } = await pool.query('SELECT id, candidate_name FROM applications WHERE id = ANY($1::bigint[])', [uniqueIds])
  const before = new Map(rows.map((r) => [r.id, r]))

  const results = []
  for (const id of uniqueIds) {
    const known = before.get(id)
    try {
      const after = await run(id, actorId)
      results.push({ id, candidate_name: known.candidate_name, status: 'succeeded', stage: after.stage, message: success(after) })
    } catch (err) {
      if (err instanceof HttpError) {
        results.push({ id, candidate_name: known?.candidate_name ?? null, status: 'refused', code: err.code, message: err.message })
      } else {
        console.error(`bulk ${action} failed for application ${id}`, err)
        results.push({
          id, candidate_name: known?.candidate_name ?? null, status: 'error', code: 'INTERNAL_ERROR',
          message: 'Something went wrong; this application was not changed.',
        })
      }
    }
  }

  const count = (status) => results.filter((r) => r.status === status).length
  return {
    action,
    summary: { requested: results.length, succeeded: count('succeeded'), refused: count('refused'), errors: count('error') },
    results,
  }
}
