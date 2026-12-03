import request from 'supertest'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { pool } from '../src/db.js'

afterAll(() => pool.end())

describe('GET /api/health', () => {
  it('reports ok when the database is reachable', async () => {
    const res = await request(createApp()).get('/api/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok', db: 'up' })
  })

  it('actually queries the database, and answers 503 when it cannot (so the host marks the service unhealthy)', async () => {
    const spy = vi.spyOn(pool, 'query').mockRejectedValueOnce(new Error('connection refused'))
    const res = await request(createApp()).get('/api/health')
    expect(spy).toHaveBeenCalledWith('SELECT 1')
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ status: 'degraded', db: 'down' })
    expect(JSON.stringify(res.body)).not.toContain('refused') // no internals in the response
    spy.mockRestore()
    expect((await request(createApp()).get('/api/health')).status).toBe(200) // recovers
  })

  it('needs no login', async () => {
    expect((await request(createApp()).get('/api/health')).status).toBe(200)
  })
})
