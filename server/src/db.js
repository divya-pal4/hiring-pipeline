import pg from 'pg'

// pg returns BIGINT (ids, counts) as strings by default. Our ids will never approach 2^53,
// so return real numbers: JSON ids stay numeric and COUNT(*) needs no casting.
pg.types.setTypeParser(pg.types.builtins.INT8, Number)

// DATABASE_SSL controls TLS to the database (DATABASE_URL itself comes from the environment, never from the repo):
//   unset / "false" : no TLS (local development)
//   "true"          : encrypted connection, certificate not verified (works with Neon out of the box)
//   "verify"        : encrypted AND the server certificate is verified against the system CAs (stricter; Neon's certificates are publicly trusted)
const sslMode = process.env.DATABASE_SSL
const ssl = sslMode === 'verify' ? { rejectUnauthorized: true } : sslMode === 'true' ? { rejectUnauthorized: false } : undefined

// In production a missing DATABASE_URL must be a clear startup error, not a silent fallback to "localhost".
if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be set in production (the Neon connection string)')
}

// One shared connection pool.
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl })

// A managed database (Neon) closes idle connections when it suspends. Without this listener, pg re-throws that
// as an uncaught 'error' event and the whole server process crashes. With it, the dead connection is dropped
// and the pool opens a new one on the next query.
pool.on('error', (err) => {
  console.error('Idle database connection lost (it will be replaced):', err.message)
})
