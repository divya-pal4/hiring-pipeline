import { periodFor } from './dashboard.js'
import { pool } from './db.js'
import { cancelledText, rescheduledText, scheduledText } from './interviews.js'
import { nextStage } from './pipeline.js'
import { withTransaction } from './tx.js'

// Demo data for a live demo or review: a small, believable hiring pipeline whose dates are RELATIVE TO NOW
// (the database clock), so the dashboard, the 13-week chart, the interviews-this-week and hires-this-month
// numbers and the stalled alerts all have something to show.
//
// How it stays safe and repeatable
//  * It only INSERTS. It never updates or deletes anything that already exists, and never touches users.
//  * Every demo candidate has an email at DEMO_EMAIL_DOMAIN (a reserved ".test" domain). The unique rule
//    "one application per opening and email" is the stable identifier: if the application already exists, the
//    candidate and everything that belongs to the candidate (timeline, panel, interviews) is skipped, so a later
//    change by a real user (a rejection, a stage move) is never undone by running the seed again.
//  * Openings are found by (title, department, created by the demo recruiter) and created only if missing.
//  * Everything runs in ONE transaction behind an advisory lock: all or nothing, and two seeds cannot overlap.
//  * Rows are written with explicit past timestamps (the normal services always stamp "now"), but every
//    database constraint and trigger stays on, and each history is replayed through the same stage rules the
//    application uses (nextStage) before it is written, so an inconsistent script fails instead of being stored.

export const DEMO_EMAIL_DOMAIN = 'candidates.demo.test'
export const DEMO_USER_EMAILS = [
  'recruiter1@demo.test', 'recruiter2@demo.test', 'interviewer1@demo.test', 'interviewer2@demo.test', 'interviewer3@demo.test',
]
const LOCK_ID = 727002 // arbitrary number, different from the migration lock
const DAY = 86_400_000

// ---- time -----------------------------------------------------------------------------------
const plus = (date, days) => new Date(date.getTime() + days * DAY)
const lerp = (a, b, fraction) => new Date(Math.round(a.getTime() + (b.getTime() - a.getTime()) * fraction))

// All the moments the plan is built from. Week and month boundaries come from the dashboard's own function
// (UTC, weeks start on Monday), so "this week" and "this month" mean exactly what the dashboard means.
function clock(now, period) {
  return {
    now,
    ago: (days) => plus(now, -days),
    // a moment guaranteed to lie inside the current UTC month, in the past (fraction 0 = month start, 1 = now)
    thisMonth: (fraction) => lerp(period.month_start, now, fraction),
    // inside the current UTC week and already past / still to come
    thisWeekPast: (fraction) => lerp(period.week_start, now, fraction),
    thisWeekAhead: (fraction) => lerp(now, period.week_end, fraction),
    nextWeek: (days) => plus(period.week_end, days),
  }
}

// ---- the plan: 4 openings, 19 candidates ------------------------------------------------------
// A candidate is a script of steps. Steps may be written in any order; they are sorted by time.
//   { at, stage: 'screening' }      moves to the NEXT stage (one step only)
//   { at, reject: true } / { at, reinstate: true }
//   { at, assign: 'interviewer1' }  puts an interviewer on the panel
//   { at, feedback: 'interviewer1', text }
//   { at, details: 'notes' }        candidate details edited
//   { at, interview: { who, when, expect: 'past'|'upcoming'|'cancelled', rescheduledAt?, rescheduledTo?, cancelledAt? } }
function demoPlan(T) {
  const hire = (fraction) => T.thisMonth(fraction)
  const h1 = hire(0.35), h2 = hire(0.7), h3 = hire(0.5)
  const R1 = 'recruiter1', R2 = 'recruiter2'
  const [I1, I2, I3] = ['interviewer1', 'interviewer2', 'interviewer3']

  return [
    {
      title: 'Senior Backend Engineer', department: 'Engineering', status: 'open', archived: false,
      description: 'Own the services behind our hiring product: design APIs, keep PostgreSQL fast and correct, and mentor teammates. Node.js and SQL experience required.',
      candidates: [
        { name: 'Priya Nair', source: 'Referral', by: R1, createdAt: plus(h1, -20), notes: 'Referred by a current engineer. Strong systems background.', steps: [
          { at: plus(h1, -17), stage: 'screening' }, { at: plus(h1, -16), assign: I1 }, { at: plus(h1, -15), assign: I2 },
          { at: plus(h1, -11), stage: 'interview' },
          { at: plus(h1, -14), interview: { who: I1, when: plus(h1, -10), expect: 'past' } },
          { at: plus(h1, -9.5), feedback: I1, text: 'Excellent system design discussion. Clear communicator. Recommend an offer.' },
          { at: plus(h1, -3), stage: 'offer' }, { at: h1, stage: 'hired' },
        ] },
        { name: 'Marcus Chen', source: 'LinkedIn', by: R1, createdAt: T.ago(33), notes: 'Ten years of backend experience, currently a tech lead.', steps: [
          { at: T.ago(30), stage: 'screening' }, { at: T.ago(29), assign: I1 }, { at: T.ago(28), assign: I3 },
          { at: T.ago(22), interview: { who: I1, when: T.ago(18), expect: 'past' } },
          { at: T.ago(20), stage: 'interview' },
          { at: T.ago(17.5), feedback: I1, text: 'Deep PostgreSQL knowledge. Slightly rusty on concurrency, but learns fast.' },
          { at: T.ago(17), feedback: I3, text: 'Great culture fit. Would like to see him on the team.' },
          { at: T.ago(4), stage: 'offer' },
        ] },
        { name: 'Sofia Alvarez', source: 'Job board', by: R2, createdAt: T.ago(9), notes: 'Full-stack background, wants to move toward backend.', steps: [
          { at: T.ago(7), stage: 'screening' }, { at: T.ago(6), assign: I1 }, { at: T.ago(6), assign: I2 },
          { at: T.ago(3), stage: 'interview' },
          { at: T.ago(2.5), feedback: I1, text: 'Good phone screen. Solid fundamentals; technical interview booked.' },
          { at: T.ago(2), interview: { who: I1, when: T.thisWeekAhead(0.5), expect: 'upcoming' } },
        ] },
        { name: "Liam O'Connor", source: 'LinkedIn', by: R1, createdAt: T.ago(21), notes: 'Recruiter screen done; waiting for a hiring-manager slot.', steps: [
          { at: T.ago(15), stage: 'screening' }, { at: T.ago(14), details: 'notes' },
        ] },
        { name: 'Hannah Weber', source: 'Careers site', by: R2, createdAt: T.ago(12), notes: '', steps: [] },
        { name: 'Omar Haddad', source: 'Agency', by: R1, createdAt: T.ago(30), notes: 'Submitted by an agency. Strong CV.', steps: [
          { at: T.ago(26), stage: 'screening' }, { at: T.ago(24), assign: I2 },
          { at: T.ago(20), interview: { who: I2, when: T.ago(14), expect: 'past' } },
          { at: T.ago(15), stage: 'interview' },
          { at: T.ago(13.5), feedback: I2, text: 'Not enough depth in database design for a senior role. Not recommended.' },
          { at: T.ago(12), reject: true },
        ] },
        { name: 'Grace Kim', source: 'Referral', by: R2, createdAt: T.ago(45), notes: 'Rejected earlier on timing, reinstated when the budget was approved.', steps: [
          { at: T.ago(40), stage: 'screening' }, { at: T.ago(20), reject: true }, { at: T.ago(5), reinstate: true }, { at: T.ago(4), assign: I3 },
        ] },
      ],
    },
    {
      title: 'Account Executive', department: 'Sales', status: 'open', archived: false,
      description: 'Run the full sales cycle for mid-market customers: prospect, demo, negotiate and close. Proven quota attainment required.',
      candidates: [
        { name: 'Daniel Okafor', source: 'Agency', by: R2, createdAt: plus(h2, -22), notes: 'Exceeded quota three years running.', steps: [
          { at: plus(h2, -19), stage: 'screening' }, { at: plus(h2, -18), assign: I2 }, { at: plus(h2, -17), assign: I3 },
          { at: plus(h2, -13), stage: 'interview' },
          { at: plus(h2, -15), interview: { who: I2, when: plus(h2, -12), expect: 'past' } },
          { at: plus(h2, -11.5), feedback: I2, text: 'Confident, structured, great discovery questions. Strong hire.' },
          { at: plus(h2, -4), stage: 'offer' }, { at: h2, stage: 'hired' },
        ] },
        { name: 'Elena Petrova', source: 'LinkedIn', by: R1, createdAt: T.ago(27), notes: 'Enterprise background; negotiating compensation.', steps: [
          { at: T.ago(24), stage: 'screening' }, { at: T.ago(23), assign: I2 }, { at: T.ago(22), assign: I3 },
          { at: T.ago(19), interview: { who: I2, when: T.ago(13), expect: 'past' } },
          { at: T.ago(18), stage: 'interview' },
          { at: T.ago(12.5), feedback: I2, text: 'Very strong. Compensation expectations are above the band.' },
          { at: T.ago(11), stage: 'offer' },
        ] },
        { name: 'Tom Becker', source: 'Job board', by: R1, createdAt: T.ago(14), notes: 'Two years in SaaS sales.', steps: [
          { at: T.ago(10), stage: 'screening' }, { at: T.ago(9), assign: I3 },
          { at: T.ago(8), interview: { who: I3, when: T.thisWeekPast(0.5), expect: 'past' } },
          { at: T.ago(2), stage: 'interview' },
          { at: T.thisWeekPast(0.75), feedback: I3, text: 'Likeable and coachable. Needs a second round on pricing conversations.' },
          { at: T.ago(1), interview: { who: I3, when: plus(T.nextWeek(1), 0), expect: 'upcoming', rescheduledAt: T.ago(0.5), rescheduledTo: plus(T.nextWeek(2), 0.25) } },
        ] },
        { name: 'Aisha Rahman', source: 'Careers site', by: R2, createdAt: T.ago(1), notes: '', steps: [
          { at: T.ago(0.5), details: 'notes' },
        ] },
        { name: 'Victor Lopez', source: 'Job board', by: R1, createdAt: T.ago(62), notes: 'Did not meet the minimum experience requirement.', steps: [
          { at: T.ago(55), reject: true },
        ] },
      ],
    },
    {
      title: 'Customer Support Specialist', department: 'Support', status: 'open', archived: false,
      description: 'First-line help for our customers by chat and email. Empathy, clear writing and curiosity about how software works.',
      candidates: [
        { name: 'Mei Tanaka', source: 'Referral', by: R1, createdAt: T.ago(58), notes: 'Previously on the support team of a payments startup.', steps: [
          { at: T.ago(54), stage: 'screening' }, { at: T.ago(53), assign: I1 }, { at: T.ago(52), assign: I2 },
          { at: T.ago(50), interview: { who: I1, when: T.ago(46), expect: 'past' } },
          { at: T.ago(48), stage: 'interview' },
          { at: T.ago(45.5), feedback: I1, text: 'Warm and precise. Handled the difficult-customer role-play very well.' },
          { at: T.ago(43), stage: 'offer' }, { at: T.ago(40), stage: 'hired' },
        ] },
        { name: 'Jack Murphy', source: 'Job board', by: R2, createdAt: T.ago(11), notes: 'Career changer from hospitality.', steps: [
          { at: T.ago(7), stage: 'screening' }, { at: T.ago(6), assign: I2 },
          { at: T.ago(1), interview: { who: I2, when: T.thisWeekAhead(0.8), expect: 'upcoming' } },
        ] },
        { name: 'Nia Johnson', source: 'LinkedIn', by: R1, createdAt: T.ago(78), notes: 'Withdrew after the screening call.', steps: [
          { at: T.ago(72), stage: 'screening' }, { at: T.ago(60), reject: true },
        ] },
        { name: 'Ravi Shah', source: 'Agency', by: R2, createdAt: T.ago(20), notes: 'Bilingual (English and Hindi).', steps: [
          { at: T.ago(16), stage: 'screening' }, { at: T.ago(15), assign: I2 }, { at: T.ago(15), assign: I3 },
          { at: T.ago(9.5), stage: 'interview' },
          { at: T.ago(9), interview: { who: I2, when: T.ago(8), expect: 'past' } },
          { at: T.ago(7.5), feedback: I2, text: 'Calm under pressure. Second interview with the team lead requested.' },
          { at: T.ago(6), interview: { who: I3, when: T.thisWeekAhead(0.3), expect: 'cancelled', cancelledAt: T.ago(2) } },
        ] },
      ],
    },
    {
      // An opening that was filled and then archived: its history is kept, it is hidden from the default views,
      // and it can no longer receive applications.
      title: 'Marketing Coordinator', department: 'Marketing', status: 'closed', archived: true,
      description: 'Support campaigns, events and the content calendar. This position has been filled.',
      candidates: [
        { name: 'Chloe Dubois', source: 'Referral', by: R1, createdAt: plus(h3, -18), notes: 'Hired; the opening was archived afterwards.', steps: [
          { at: plus(h3, -15), stage: 'screening' }, { at: plus(h3, -14), assign: I3 },
          { at: plus(h3, -12), interview: { who: I3, when: plus(h3, -9), expect: 'past' } },
          { at: plus(h3, -10), stage: 'interview' },
          { at: plus(h3, -8.5), feedback: I3, text: 'Creative, organised, and great examples of past campaigns.' },
          { at: plus(h3, -3), stage: 'offer' }, { at: h3, stage: 'hired' },
        ] },
        { name: 'Ben Foster', source: 'Job board', by: R2, createdAt: T.ago(70), notes: '', steps: [
          { at: T.ago(66), stage: 'screening' }, { at: T.ago(65), assign: I1 },
          { at: T.ago(62), interview: { who: I1, when: T.ago(57), expect: 'past' } },
          { at: T.ago(58), stage: 'interview' },
          { at: T.ago(56.5), feedback: I1, text: 'Friendly but limited analytics experience for this role.' },
          { at: T.ago(50), reject: true },
        ] },
        { name: 'Zara Ahmed', source: 'LinkedIn', by: R1, createdAt: T.ago(30), notes: 'Applied shortly before the role was filled.', steps: [] },
      ],
      archivedAt: (T_) => lerp(h3, T_.now, 0.5),
    },
  ]
}

// ---- replaying a candidate's script through the real rules ----------------------------------------
// Returns everything that will be written, or throws if the script contradicts the pipeline rules.
function buildCandidate(c, T, openingTitle, users) {
  const fail = (message) => {
    throw new Error(`Demo plan error for ${c.name} (${openingTitle}): ${message}`)
  }
  const actorId = (key) => users[key] ?? fail(`unknown user ${key}`)
  const createdBy = c.by

  // 1. flatten the steps into time-stamped atoms (an interview becomes 1 to 3 atoms)
  const atoms = []
  let order = 0
  const add = (at, kind, data) => atoms.push({ at, kind, order: order++, ...data })
  for (const s of c.steps) {
    if (s.stage) add(s.at, 'stage', { to: s.stage })
    else if (s.reject) add(s.at, 'reject', {})
    else if (s.reinstate) add(s.at, 'reinstate', {})
    else if (s.assign) add(s.at, 'assign', { who: s.assign })
    else if (s.feedback) add(s.at, 'feedback', { who: s.feedback, text: s.text })
    else if (s.details) add(s.at, 'details', { text: `Updated: ${s.details}` })
    else if (s.interview) {
      const iv = { who: s.interview.who, expect: s.interview.expect, when: s.interview.when, scheduledFor: s.interview.when, cancelledAt: null, createdAt: s.at, updatedAt: s.at }
      add(s.at, 'iv_schedule', { iv })
      if (s.interview.rescheduledAt) add(s.interview.rescheduledAt, 'iv_reschedule', { iv, to: s.interview.rescheduledTo })
      if (s.interview.cancelledAt) add(s.interview.cancelledAt, 'iv_cancel', { iv })
    } else fail(`unknown step ${JSON.stringify(s)}`)
  }
  atoms.sort((a, b) => a.at - b.at || a.order - b.order)

  // 2. replay in time order, producing timeline events and the final state
  const events = [{ at: c.createdAt, type: 'created', actor: actorId(createdBy), to_stage: 'applied' }]
  const state = { stage: 'applied', rejected: false, rejectedAt: null, stageEnteredAt: c.createdAt, panel: new Map(), lastAt: c.createdAt }
  const interviews = []
  let last = c.createdAt
  for (const a of atoms) {
    if (a.at < last) fail('steps are not in chronological order after sorting (internal)')
    if (a.at > T.now) fail(`a step is in the future (${a.kind})`)
    last = a.at
    const actor = actorId(createdBy)
    switch (a.kind) {
      case 'stage':
        if (state.rejected) fail('cannot change stage while rejected')
        if (nextStage(state.stage) !== a.to) fail(`cannot skip from ${state.stage} to ${a.to}`)
        events.push({ at: a.at, type: 'stage_changed', actor, from_stage: state.stage, to_stage: a.to })
        state.stage = a.to
        state.stageEnteredAt = a.at
        break
      case 'reject':
        if (state.rejected) fail('already rejected')
        events.push({ at: a.at, type: 'rejected', actor, from_stage: state.stage })
        state.rejected = true
        state.rejectedAt = a.at
        break
      case 'reinstate':
        if (!state.rejected) fail('not rejected')
        events.push({ at: a.at, type: 'reinstated', actor, to_stage: state.stage })
        state.rejected = false
        state.rejectedAt = null
        state.stageEnteredAt = a.at // like the real reinstate: a fresh stall clock
        break
      case 'assign':
        if (state.panel.has(a.who)) fail(`${a.who} is already on the panel`)
        events.push({ at: a.at, type: 'panel_assigned', actor, subject: actorId(a.who) })
        state.panel.set(a.who, a.at)
        break
      case 'feedback':
        if (!state.panel.has(a.who)) fail(`${a.who} gives feedback but is not on the panel`)
        events.push({ at: a.at, type: 'feedback', actor: actorId(a.who), body: a.text })
        break
      case 'details':
        events.push({ at: a.at, type: 'details_updated', actor, body: a.text })
        break
      case 'iv_schedule':
        if (!state.panel.has(a.iv.who)) fail(`${a.iv.who} is not on the panel when the interview is scheduled`)
        if (state.rejected) fail('interview scheduled while rejected')
        events.push({ at: a.at, type: 'interview_scheduled', actor, subject: actorId(a.iv.who), body: scheduledText(a.iv.scheduledFor) })
        interviews.push(a.iv)
        break
      case 'iv_reschedule':
        events.push({ at: a.at, type: 'interview_rescheduled', actor, subject: actorId(a.iv.who), body: rescheduledText(a.iv.scheduledFor, a.to) })
        a.iv.scheduledFor = a.to
        a.iv.updatedAt = a.at
        break
      case 'iv_cancel':
        events.push({ at: a.at, type: 'interview_cancelled', actor, subject: actorId(a.iv.who), body: cancelledText(a.iv.scheduledFor) })
        a.iv.cancelledAt = a.at
        a.iv.updatedAt = a.at
        break
    }
    state.lastAt = a.at
  }

  // 3. each interview must end up the way the plan says (upcoming / past / cancelled)
  for (const iv of interviews) {
    const actual = iv.cancelledAt ? 'cancelled' : iv.scheduledFor > T.now ? 'upcoming' : 'past'
    if (actual !== iv.expect) fail(`interview with ${iv.who} is ${actual}, plan says ${iv.expect}`)
  }
  return { events, state, interviews }
}

// ---- writing ---------------------------------------------------------------------------------
export async function loadDemoUsers(client) {
  const { rows } = await client.query('SELECT id, email FROM users WHERE LOWER(email) = ANY($1)', [DEMO_USER_EMAILS])
  const users = Object.fromEntries(rows.map((r) => [r.email.toLowerCase().split('@')[0], r.id]))
  const missing = DEMO_USER_EMAILS.map((e) => e.split('@')[0]).filter((key) => !users[key])
  if (missing.length) {
    throw new Error(`Demo users are missing (${missing.join(', ')}). Create them first: run the user seed (SEED_DEMO_USERS=true) before the demo-data seed.`)
  }
  return users
}

// `now` is only for tests; normally it is the database clock.
export async function seedDemoData({ now } = {}) {
  const dbNow = now ?? (await pool.query('SELECT clock_timestamp() AS now')).rows[0].now
  const T = clock(dbNow, await periodFor(dbNow))
  const plan = demoPlan(T)
  const summary = { openings: { created: 0, existing: 0 }, applications: { created: 0, existing: 0 }, events: 0, panel: 0, interviews: 0 }

  await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID])
    const users = await loadDemoUsers(client)
    const owner = users.recruiter1

    for (const o of plan) {
      // find the opening by its natural key, or create it (an archived one is archived only AFTER its applications exist,
      // because the database refuses new applications on an archived opening)
      const found = await client.query('SELECT id, archived_at FROM job_openings WHERE title = $1 AND department = $2 AND created_by = $3 ORDER BY id LIMIT 1', [o.title, o.department, owner])
      let openingId, openingIsNew = false
      if (found.rows[0]) {
        openingId = found.rows[0].id
        summary.openings.existing++
      } else {
        const created = await client.query(
          `INSERT INTO job_openings (title, department, description, status, created_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
          [o.title, o.department, o.description, o.status, owner, T.ago(100)],
        )
        openingId = created.rows[0].id
        openingIsNew = true
        summary.openings.created++
      }
      const archivedAlready = Boolean(found.rows[0]?.archived_at)

      for (const c of o.candidates) {
        const built = buildCandidate(c, T, o.title, users)
        if (archivedAlready) { summary.applications.existing++; continue } // an archived opening takes no new applications
        const email = `${c.name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '')}@${DEMO_EMAIL_DOMAIN}`
        const { state } = built
        const inserted = await client.query(
          `INSERT INTO applications
             (job_opening_id, candidate_name, candidate_email, source, notes, stage, rejected_at, stage_entered_at, created_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (job_opening_id, (LOWER(candidate_email))) DO NOTHING RETURNING id`,
          [openingId, c.name, email, c.source, c.notes, state.stage, state.rejectedAt, state.stageEnteredAt, users[c.by], c.createdAt, state.lastAt],
        )
        if (!inserted.rows[0]) { summary.applications.existing++; continue } // already seeded (or taken): leave it alone
        const applicationId = inserted.rows[0].id
        summary.applications.created++

        for (const e of built.events) {
          await client.query(
            `INSERT INTO application_events (application_id, event_type, actor_id, from_stage, to_stage, body, subject_user_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [applicationId, e.type, e.actor, e.from_stage ?? null, e.to_stage ?? null, e.body ?? null, e.subject ?? null, e.at],
          )
          summary.events++
        }
        for (const [who, assignedAt] of state.panel) {
          await client.query(
            'INSERT INTO application_panel (application_id, interviewer_id, assigned_by, assigned_at) VALUES ($1, $2, $3, $4)',
            [applicationId, users[who], users[c.by], assignedAt],
          )
          summary.panel++
        }
        for (const iv of built.interviews) {
          await client.query(
            `INSERT INTO interviews (application_id, scheduled_at, interviewer_id, created_by, created_at, cancelled_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [applicationId, iv.scheduledFor, users[iv.who], users[c.by], iv.createdAt, iv.cancelledAt, iv.updatedAt],
          )
          summary.interviews++
        }
      }

      if (o.archived && openingIsNew) {
        await client.query('UPDATE job_openings SET archived_at = $2 WHERE id = $1', [openingId, o.archivedAt(T)])
      }
    }
  })
  return summary
}
