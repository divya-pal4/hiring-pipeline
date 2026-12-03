import { pool } from './db.js'

// An error that carries the HTTP status and a stable machine-readable code.
// The Express error handler in app.js turns it into { error, code }.
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

// Runs fn(client) inside BEGIN ... COMMIT; any thrown error rolls everything back.
// Business changes and their timeline event are written inside one of these, so either both
// are saved or neither is.
export async function withTransaction(fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
