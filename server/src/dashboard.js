import { pool } from './db.js'
import { STAGES } from './pipeline.js'

export const WEEKS_IN_TREND = 13

// All dates on the dashboard use ONE clock: UTC.
//   week  = Monday 00:00:00 UTC (inclusive) to the next Monday 00:00:00 UTC (exclusive)
//   month = the 1st at 00:00:00 UTC (inclusive) to the 1st of the next month (exclusive)
// `now` is a parameter so tests can use a fixed date; the route passes the real time.
export async function periodFor(now) {
  const { rows } = await pool.query(
    `SELECT (ws AT TIME ZONE 'UTC')                          AS week_start,
            ((ws + interval '7 days') AT TIME ZONE 'UTC')    AS week_end,
            (ms AT TIME ZONE 'UTC')                          AS month_start,
            ((ms + interval '1 month') AT TIME ZONE 'UTC')   AS month_end
     FROM (SELECT date_trunc('week',  $1::timestamptz AT TIME ZONE 'UTC') AS ws,
                  date_trunc('month', $1::timestamptz AT TIME ZONE 'UTC') AS ms) t`,
    [now],
  )
  return rows[0]
}

export async function getDashboard(now = new Date()) {
  const period = await periodFor(now)

  const [open, active, interviews, hires, byOpening, byStage, weekly] = await Promise.all([
    // 1. Open positions: openings that are not archived.
    pool.query('SELECT count(*) AS n FROM job_openings WHERE archived_at IS NULL'),

    // 2. Active applications: not rejected, and the opening is not archived (Hired still counts: they are in the pipeline, not rejected).
    pool.query(
      `SELECT count(*) AS n FROM applications a JOIN job_openings o ON o.id = a.job_opening_id
       WHERE a.rejected_at IS NULL AND o.archived_at IS NULL`,
    ),

    // 3. Interviews scheduled this week: real interview rows whose time falls in the current week,
    //    not cancelled, for an application that is still active (a rejected candidate's interview will not happen).
    pool.query(
      `SELECT count(*) AS n FROM interviews i
       JOIN applications a ON a.id = i.application_id
       JOIN job_openings o ON o.id = a.job_opening_id
       WHERE i.cancelled_at IS NULL AND a.rejected_at IS NULL AND o.archived_at IS NULL
         AND i.scheduled_at >= $1 AND i.scheduled_at < $2`,
      [period.week_start, period.week_end],
    ),

    // 4. Hires this month: applications that moved to Hired during this month (the stage_changed event is the
    //    proof of WHEN) and are still hired and not rejected. EXISTS counts each application once however many
    //    events match. The opening may be archived: filling a role and archiving it is the normal ending.
    pool.query(
      `SELECT count(*) AS n FROM applications a
       WHERE a.stage = 'hired' AND a.rejected_at IS NULL
         AND EXISTS (SELECT 1 FROM application_events e
                     WHERE e.application_id = a.id AND e.event_type = 'stage_changed' AND e.to_stage = 'hired'
                       AND e.created_at >= $1 AND e.created_at < $2)`,
      [period.month_start, period.month_end],
    ),

    // Active applications per non-archived opening (openings with none show 0). The `active` column sums to KPI 2.
    pool.query(
      `SELECT o.id, o.title, o.department, o.status,
              count(a.id) FILTER (WHERE a.rejected_at IS NULL)     AS active,
              count(a.id) FILTER (WHERE a.rejected_at IS NOT NULL) AS rejected
       FROM job_openings o LEFT JOIN applications a ON a.job_opening_id = o.id
       WHERE o.archived_at IS NULL
       GROUP BY o.id ORDER BY active DESC, o.title, o.id`,
    ),

    // Active applications per stage, all five stages in pipeline order, zeros included. Sums to KPI 2.
    pool.query(
      `SELECT s.stage, count(x.stage) AS count
       FROM unnest($1::text[]) WITH ORDINALITY AS s(stage, ord)
       LEFT JOIN (SELECT a.stage FROM applications a JOIN job_openings o ON o.id = a.job_opening_id
                  WHERE a.rejected_at IS NULL AND o.archived_at IS NULL) x ON x.stage = s.stage
       GROUP BY s.stage, s.ord ORDER BY s.ord`,
      [STAGES],
    ),

    // Applications RECEIVED per week for the last 13 weeks (this week included), every application whatever its
    // state later became. generate_series makes the 13 week starts, so weeks with no applications come back as 0.
    pool.query(
      `SELECT to_char(w.week, 'YYYY-MM-DD') AS week_start, count(a.id) AS count
       FROM generate_series(($1::timestamptz AT TIME ZONE 'UTC') - make_interval(weeks => $2),
                            ($1::timestamptz AT TIME ZONE 'UTC'), interval '1 week') AS w(week)
       LEFT JOIN applications a ON a.created_at >= (w.week AT TIME ZONE 'UTC')
                               AND a.created_at <  ((w.week + interval '7 days') AT TIME ZONE 'UTC')
       GROUP BY w.week ORDER BY w.week`,
      [period.week_start, WEEKS_IN_TREND - 1],
    ),
  ])

  return {
    as_of: now,
    period: { timezone: 'UTC', ...period },
    kpis: {
      open_positions: open.rows[0].n,
      active_applications: active.rows[0].n,
      interviews_this_week: interviews.rows[0].n,
      hires_this_month: hires.rows[0].n,
    },
    by_opening: byOpening.rows,
    by_stage: byStage.rows,
    weekly_applications: weekly.rows,
  }
}
