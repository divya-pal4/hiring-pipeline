import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { csvCell, toCsv } from '../src/csv.js'
import { pool } from '../src/db.js'
import { seedUsers } from '../src/seed.js'
import { apiApplication, apiOpening, loginAs, TEST_PASSWORD } from './helpers.js'

const app = createApp()
let recruiter, interviewer

// A small RFC 4180 reader, so the tests check what a spreadsheet would actually see.
function parseCsv(text) {
  const rows = []
  let row = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++ }
    else cell += ch
  }
  return rows
}

const exportCsv = async (qs = '', agent = recruiter) => {
  const res = await agent.get(`/api/applications/export.csv${qs ? `?${qs}` : ''}`).buffer(true)
  const text = res.text ?? ''
  const rows = res.status === 200 ? parseCsv(text.replace(/^﻿/, '')) : []
  return { res, text, header: rows[0], data: rows.slice(1) }
}
const tag = () => `Ex${Math.random().toString(36).slice(2, 8)}`

beforeAll(async () => {
  await seedUsers(pool, TEST_PASSWORD)
  recruiter = await loginAs(app, 'recruiter1@demo.test')
  interviewer = await loginAs(app, 'interviewer1@demo.test')
})
afterAll(() => pool.end())

describe('csv helpers', () => {
  it('quotes cells containing commas, quotes or line breaks and doubles inner quotes', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"')
    expect(csvCell('line1\r\nline2')).toBe('"line1\r\nline2"')
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(42)).toBe('42')
  })

  it('neutralises spreadsheet formulas with a leading apostrophe', () => {
    for (const evil of ['=1+1', '+1+1', '-1+1', '@SUM(A1)', '\t=1', '\r=1', '=HYPERLINK("http://x","y")']) {
      expect(csvCell(evil).replace(/^"/, '')[0]).toBe("'")
    }
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('=A,B')).toBe(`"'=A,B"`) // neutralised first, then quoted
    expect(csvCell('safe=value')).toBe('safe=value') // only a LEADING character matters
    expect(csvCell('a-b')).toBe('a-b')
  })

  it('builds header plus rows with CRLF line endings', () => {
    const csv = toCsv([{ n: 'x' }, { n: 'y,z' }], [{ header: 'Name', value: (r) => r.n }])
    expect(csv).toBe('Name\r\nx\r\n"y,z"\r\n')
  })
})

describe('GET /api/applications/export.csv', () => {
  let opening, plain, hired, marker
  beforeAll(async () => {
    marker = tag()
    opening = await apiOpening(recruiter, { title: `Export ${marker}`, department: 'Ops' })
    plain = await apiApplication(recruiter, opening.id, {
      candidate_name: `${marker} Plain`, candidate_email: `${marker}.plain@mail.test`, source: 'LinkedIn', notes: 'PRIVATE-NOTE-SHOULD-NOT-EXPORT',
    })
    hired = await apiApplication(recruiter, opening.id, { candidate_name: `${marker} Hired`, candidate_email: `${marker}.hired@mail.test`, source: 'Referral' })
    for (const s of ['screening', 'interview', 'offer', 'hired']) await recruiter.post(`/api/applications/${hired.id}/stage`).send({ stage: s })
  })

  it('sends a CSV attachment with the right headers, BOM and CRLF line endings', async () => {
    const { res, text } = await exportCsv(`q=${marker}`)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/)
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="pipeline-\d{4}-\d{2}-\d{2}\.csv"$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(text.startsWith('﻿')).toBe(true)
    expect(text.endsWith('\r\n')).toBe(true)
    expect(text.replace(/\r\n/g, '').includes('\n')).toBe(false)
  })

  it('has the expected columns and values for each application', async () => {
    const { header, data } = await exportCsv(`job_opening_id=${opening.id}&sort=created_at&order=asc`)
    expect(header).toEqual(['Candidate', 'Email', 'Job opening', 'Department', 'Source', 'Stage', 'Applied', 'In stage since', 'Last updated'])
    expect(data).toHaveLength(2)
    expect(data[0].slice(0, 6)).toEqual([`${marker} Plain`, `${marker}.plain@mail.test`, `Export ${marker}`, 'Ops', 'LinkedIn', 'applied'])
    expect(data[1].slice(0, 6)).toEqual([`${marker} Hired`, `${marker}.hired@mail.test`, `Export ${marker}`, 'Ops', 'Referral', 'hired'])
    for (const cell of data[0].slice(6)) expect(cell).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    const row = (await pool.query('SELECT created_at, stage_entered_at, updated_at FROM applications WHERE id = $1', [plain.id])).rows[0]
    expect(data[0].slice(6)).toEqual([row.created_at, row.stage_entered_at, row.updated_at].map((d) => d.toISOString()))
  })

  it('leaves out notes, ids and anything secret', async () => {
    const { text } = await exportCsv(`q=${marker}`)
    expect(text).not.toContain('PRIVATE-NOTE')
    expect(text).not.toMatch(/password|hash|session|\$2[aby]\$/i)
  })

  it('escapes commas, quotes and newlines so a spreadsheet reads each value back exactly', async () => {
    const o = await apiOpening(recruiter, { title: `Comma, "Quoted" ${marker}` })
    const name = `Doe, "Jane"\nSecond line ${marker}`
    await apiApplication(recruiter, o.id, { candidate_name: name, source: 'Job board, "premium"' })
    const { data } = await exportCsv(`job_opening_id=${o.id}`)
    expect(data).toHaveLength(1)
    expect(data[0][0]).toBe(name)
    expect(data[0][2]).toBe(`Comma, "Quoted" ${marker}`)
    expect(data[0][4]).toBe('Job board, "premium"')
    expect(data[0]).toHaveLength(9) // the embedded commas/newlines did not create extra columns or rows
  })

  it('neutralises formula injection in every user-controlled column', async () => {
    const o = await apiOpening(recruiter, { title: `=HYPERLINK("http://evil.test","Open")` })
    const evil = ['=1+1', '+SUM(A1:A9)', '-2+3', '@cmd', '=cmd|calc!A0']
    for (const [i, v] of evil.entries()) {
      await apiApplication(recruiter, o.id, { candidate_name: v, candidate_email: `${i}+${marker}@mail.test`, source: v })
    }
    await apiApplication(recruiter, o.id, { candidate_name: 'Plus Email', candidate_email: `+${marker}@mail.test`, source: 'other' })
    const { data } = await exportCsv(`job_opening_id=${o.id}&sort=created_at&order=asc`)
    expect(data).toHaveLength(6)
    for (const row of data.slice(0, 5)) {
      expect(row[0].startsWith("'")).toBe(true) // name
      expect(row[4].startsWith("'")).toBe(true) // source
      expect(row[2].startsWith("'=HYPERLINK")).toBe(true) // opening title
    }
    expect(data[5][1]).toBe(`'+${marker}@mail.test`) // an email starting with + is neutralised too
    expect(data[0][0]).toBe("'=1+1")
  })

  it('follows the documented rule: not rejected and opening not archived, Hired included', async () => {
    const o = await apiOpening(recruiter, { title: `Rules ${marker}` })
    const open = await apiApplication(recruiter, o.id, { candidate_name: `${marker} Open` })
    const rejected = await apiApplication(recruiter, o.id, { candidate_name: `${marker} Rejected` })
    const done = await apiApplication(recruiter, o.id, { candidate_name: `${marker} Done` })
    for (const s of ['screening', 'interview', 'offer', 'hired']) await recruiter.post(`/api/applications/${done.id}/stage`).send({ stage: s })
    await recruiter.post(`/api/applications/${rejected.id}/reject`)
    const names = async () => (await exportCsv(`job_opening_id=${o.id}`)).data.map((r) => r[0].replace(`${marker} `, '')).sort()

    expect(await names()).toEqual(['Done', 'Open'])
    await recruiter.post(`/api/applications/${rejected.id}/reinstate`)
    expect(await names()).toEqual(['Done', 'Open', 'Rejected'])

    await recruiter.post(`/api/openings/${o.id}/archive`)
    expect(await names()).toEqual([]) // an archived opening is never exported, even when asked for by id
    expect((await exportCsv(`q=${marker}%20Open`)).data.map((r) => r[0])).not.toContain(`${marker} Open`)
    await recruiter.post(`/api/openings/${o.id}/restore`)
    expect(await names()).toEqual(['Done', 'Open', 'Rejected'])
  })

  it('applies the same search, filters and sorting as the list', async () => {
    const o = await apiOpening(recruiter, { title: `Filters ${marker}` })
    await apiApplication(recruiter, o.id, { candidate_name: `${marker} Xavier`, source: 'LinkedIn' })
    await apiApplication(recruiter, o.id, { candidate_name: `${marker} Yara`, source: 'Referral' })
    const z = await apiApplication(recruiter, o.id, { candidate_name: `${marker} Zed`, source: 'LinkedIn' })
    await recruiter.post(`/api/applications/${z.id}/stage`).send({ stage: 'screening' })
    const names = async (qs) => (await exportCsv(`job_opening_id=${o.id}&${qs}`)).data.map((r) => r[0].replace(`${marker} `, ''))

    expect(await names('q=xavier')).toEqual(['Xavier'])
    expect((await names('source=linkedin')).sort()).toEqual(['Xavier', 'Zed'])
    expect(await names('stage=screening')).toEqual(['Zed'])
    expect(await names('source=LinkedIn&stage=screening&q=zed')).toEqual(['Zed'])
    expect(await names('source=Nope')).toEqual([])
    expect(await names('sort=created_at&order=asc')).toEqual(['Xavier', 'Yara', 'Zed'])
    expect(await names('sort=created_at&order=desc')).toEqual(['Zed', 'Yara', 'Xavier'])
    // by stage, latest stage first; ties (both Applied) fall back to newest application first
    expect(await names('sort=stage&order=desc')).toEqual(['Zed', 'Yara', 'Xavier'])
    expect(await names('sort=stage&order=asc')).toEqual(['Yara', 'Xavier', 'Zed'])
    // no match still returns a valid CSV: just the header
    const empty = await exportCsv(`q=${tag()}zzz`)
    expect(empty.res.status).toBe(200)
    expect(empty.data).toEqual([])
    expect(empty.header).toHaveLength(9)
  })

  it('rejects paging, the rejected filter, and unknown or invalid parameters (400)', async () => {
    for (const qs of ['page=1', 'page_size=10', 'rejected=true', 'rejected=false', 'sort=password_hash', 'order=sideways', 'stage=rejected', 'format=xml']) {
      expect((await exportCsv(qs)).res.status, qs).toBe(400)
    }
  })

  it('is recruiter-only: interviewers get 403, signed-out users 401', async () => {
    const res = await interviewer.get('/api/applications/export.csv')
    expect(res.status).toBe(403)
    expect(res.text).not.toContain('Candidate')
    expect((await request(app).get('/api/applications/export.csv')).status).toBe(401)
  })
})
