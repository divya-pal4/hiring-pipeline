import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from './db.js'
import { createApplicationsRouter } from './routes/applications.js'
import { createAuthRouter } from './routes/auth.js'
import { createDashboardRouter } from './routes/dashboard.js'
import { createInterviewsRouter } from './routes/interviews.js'
import { createOpeningsRouter } from './routes/openings.js'
import { createSessionMiddleware } from './session.js'
import { HttpError } from './tx.js'

const clientDist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist')

// Built separately from listen() so tests can use Supertest without opening a port.
// Options exist for tests: `production` (cookie flags), `loginLimit`, and `extraRoutes(app)`
// to mount throw-away routes that exercise the middleware.
export function createApp({
  production = process.env.NODE_ENV === 'production',
  loginLimit = 10,
  extraRoutes,
} = {}) {
  const app = express()
  app.set('trust proxy', 1) // Render terminates TLS in front of us; needed for Secure cookies
  app.use(express.json())
  app.use(createSessionMiddleware(pool, production))

  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1')
      res.json({ status: 'ok', db: 'up' })
    } catch {
      res.status(503).json({ status: 'degraded', db: 'down' })
    }
  })

  app.use('/api/auth', createAuthRouter({ production, loginLimit }))
  app.use('/api/openings', createOpeningsRouter())
  app.use('/api/applications', createApplicationsRouter())
  app.use('/api/applications', createInterviewsRouter())
  app.use('/api', createDashboardRouter())
  extraRoutes?.(app)

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }))

  // Production: Express serves the React build from the same origin (no CORS, simple cookies).
  app.use(express.static(clientDist))
  app.get(/^\/(?!api\/).*/, (_req, res, next) =>
    res.sendFile(path.join(clientDist, 'index.html'), (err) => err && next()),
  )

  // Last resort: never leak stack traces to clients.
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code })
    console.error(err)
    res.status(500).json({ error: 'Internal server error' })
  })

  return app
}
