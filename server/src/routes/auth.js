import bcrypt from 'bcrypt'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { pool } from '../db.js'
import { requireAuth } from '../middleware/auth.js'
import { validateBody } from '../middleware/validate.js'
import { COOKIE_NAME, cookieOptions } from '../session.js'

const loginSchema = z.object({
  email: z.string().trim().min(1, 'Email is required').max(254),
  password: z.string().min(1, 'Password is required').max(200),
})

// Compared against when the email is unknown, so "no such user" takes as long as "wrong password".
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10)

const promisify = (fn) => new Promise((resolve, reject) => fn((err) => (err ? reject(err) : resolve())))

export function createAuthRouter({ production, loginLimit }) {
  const router = Router()

  // Only failed attempts count; a successful login does not use up the allowance.
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: loginLimit,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many failed login attempts. Try again later.' },
  })

  router.post('/login', loginLimiter, validateBody(loginSchema), async (req, res) => {
    const { email, password } = req.body
    const { rows } = await pool.query(
      'SELECT id, email, name, role, password_hash FROM users WHERE LOWER(email) = LOWER($1)',
      [email],
    )
    const user = rows[0]
    const passwordOk = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH)
    if (!user || !passwordOk) {
      // Same message and status whether the email exists or not.
      return res.status(401).json({ error: 'Invalid email or password' })
    }

    // New session id after login: a session id planted before login (fixation) becomes useless.
    await promisify((cb) => req.session.regenerate(cb))
    req.session.userId = user.id // the only thing stored: never the password or its hash
    await promisify((cb) => req.session.save(cb))

    res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } })
  })

  router.post('/logout', async (req, res) => {
    if (req.session) await promisify((cb) => req.session.destroy(cb))
    res.clearCookie(COOKIE_NAME, cookieOptions(production))
    res.json({ ok: true })
  })

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user })
  })

  return router
}
