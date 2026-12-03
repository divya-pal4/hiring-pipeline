import connectPgSimple from 'connect-pg-simple'
import session from 'express-session'

export const COOKIE_NAME = 'sid'
const EIGHT_HOURS = 8 * 60 * 60 * 1000

export function getSessionSecret(production) {
  const secret = process.env.SESSION_SECRET
  if (secret) return secret
  // Never fall back to a known secret in production: refuse to start instead.
  if (production) throw new Error('SESSION_SECRET must be set in production')
  return 'dev-only-insecure-secret'
}

// Cookie flags in one place so logout can clear the cookie with exactly the same attributes.
export function cookieOptions(production) {
  return {
    httpOnly: true, // JavaScript in the page cannot read the cookie
    sameSite: 'lax', // not sent on cross-site POSTs (basic CSRF protection)
    secure: production, // HTTPS only in production (relies on `trust proxy` behind Render)
    path: '/',
  }
}

// Sessions live in the Postgres "session" table (created by migration 007).
export function createSessionMiddleware(pool, production) {
  const PgStore = connectPgSimple(session)
  return session({
    name: COOKIE_NAME,
    secret: getSessionSecret(production),
    store: new PgStore({
      pool,
      tableName: 'session',
      createTableIfMissing: false,
      pruneSessionInterval: production ? 60 * 15 : false, // delete expired rows every 15 min
    }),
    resave: false,
    saveUninitialized: false, // no cookie until someone logs in
    cookie: { ...cookieOptions(production), maxAge: EIGHT_HOURS },
  })
}
