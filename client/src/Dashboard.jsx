import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from './api.js'
import { PageHeader } from './components.jsx'
import { dateUTC, label } from './format.js'

const shortDate = (yyyyMmDd) =>
  new Date(`${yyyyMmDd}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

// Recruiter landing page. Every number comes from GET /api/dashboard (PostgreSQL does the counting).
export default function Dashboard() {
  const [data, setData] = useState(null)
  const [alerts, setAlerts] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    Promise.all([api('/dashboard'), api('/alerts?limit=5')])
      .then(([d, a]) => {
        setData(d)
        setAlerts(a)
      })
      .catch((e) => setError(e.message))
  }, [])

  if (error) return <main><p role="alert" className="banner error">{error}</p></main>
  if (!data || !alerts) return <main><p className="loading">Loading...</p></main>

  const { kpis, by_opening, by_stage, weekly_applications, period } = data
  const cards = [
    ['Open positions', kpis.open_positions],
    ['Active applications', kpis.active_applications],
    ['Interviews scheduled this week', kpis.interviews_this_week],
    ['Hires this month', kpis.hires_this_month],
  ]
  const chartData = weekly_applications.map((w) => ({ week: shortDate(w.week_start), applications: w.count }))

  return (
    <main>
      <PageHeader title="Dashboard" description="Where the pipeline stands right now." />

      <section className="kpis" aria-label="Key numbers">
        {cards.map(([name, value]) => (
          <div className="kpi" key={name}>
            <div className="kpi-value">{value}</div>
            <div className="kpi-name">{name}</div>
          </div>
        ))}
      </section>
      <p className="hint">
        <small>
          Week: Monday {dateUTC(period.week_start)} to Sunday {dateUTC(new Date(new Date(period.week_end).getTime() - 1))}, month starting {dateUTC(period.month_start)}. Weeks and months are counted in UTC; other times on this site are shown in your local time.
          Active = not rejected and the opening is not archived. Hires = moved to Hired this month and still hired.
        </small>
      </p>

      <h2>Stalled applications</h2>
      {alerts.count === 0 ? (
        <p className="empty">Nothing is stalled.</p>
      ) : (
        <>
          <ul className="card stalled-list">
            {alerts.alerts.map((a) => (
              <li key={a.application_id}>
                <span><Link to={`/applications/${a.application_id}`}>{a.candidate_name}</Link> · {a.opening_title} · {label(a.stage)}</span>
                <span className={a.days_stalled > 14 ? 'pill days critical' : 'pill days'}>{a.days_stalled} days</span>
              </li>
            ))}
          </ul>
          <p><Link to="/alerts">View all {alerts.count} stalled alert{alerts.count === 1 ? '' : 's'}</Link></p>
        </>
      )}

      <h2>Applications received per week (last 13 weeks)</h2>
      <div className="chart" role="img" aria-label="Bar chart of applications received per week">
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={chartData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="week" interval={0} tick={{ fontSize: 11 }} />
            <YAxis allowDecimals={false} />
            <Tooltip />
            <Bar dataKey="applications" fill="#2457c5" isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p><small>Weeks start on Monday (UTC); the last bar is the current week. Every application counts when it was received.</small></p>

      <div className="two-col">
        <section>
          <h2>Active applications by stage</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Stage</th><th>Applications</th></tr></thead>
            <tbody>
              {by_stage.map((s) => <tr key={s.stage}><td>{label(s.stage)}</td><td>{s.count}</td></tr>)}
            </tbody>
          </table></div>
        </section>
        <section>
          <h2>By job opening</h2>
          {by_opening.length === 0 ? <p className="empty">No open job openings.</p> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Opening</th><th>Active</th><th>Rejected</th></tr></thead>
              <tbody>
                {by_opening.map((o) => (
                  <tr key={o.id}>
                    <td><Link to={`/openings/${o.id}`}>{o.title}</Link><br /><small>{o.department}</small></td>
                    <td>{o.active}</td>
                    <td>{o.rejected}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </section>
      </div>
    </main>
  )
}
