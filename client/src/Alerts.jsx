import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from './api.js'
import { useAlerts } from './AlertsContext.jsx'
import { PageHeader } from './components.jsx'
import { date, label } from './format.js'

// Applications that have been in the same stage for more than 10 days, longest first.
export default function Alerts() {
  const { refresh: refreshBadge } = useAlerts()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busyId, setBusyId] = useState(null)

  const load = useCallback(async () => {
    try {
      setData(await api('/alerts'))
    } catch (e) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const dismiss = async (alert) => {
    setBusyId(alert.application_id)
    setError('')
    setMessage('')
    try {
      await api(`/alerts/${alert.application_id}/dismiss`, { method: 'POST' })
      setMessage(`Dismissed the alert for ${alert.candidate_name}. It returns only if the candidate moves to a new stage and stalls there.`)
      await Promise.all([load(), refreshBadge()]) // the list and the navigation badge update immediately
    } catch (e) {
      setError(e.message)
      await Promise.all([load(), refreshBadge()]) // e.g. someone else already moved or dismissed it
    } finally {
      setBusyId(null)
    }
  }

  return (
    <main>
      <PageHeader
        title={`Stalled applications${data ? ` (${data.count})` : ''}`}
        description="Not rejected, opening not archived, not yet Hired, and in the same stage for more than 10 days."
      />
      {message && <p role="status" className="banner success">{message}</p>}
      {error && <p role="alert" className="banner error">{error}</p>}
      {!data && !error && <p className="loading">Loading...</p>}
      {data && data.count === 0 && <p className="empty">All clear. No stalled applications, nothing needs attention.</p>}
      {data && data.count > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Candidate</th><th>Opening</th><th>Stage</th><th>In stage since</th><th>Days stalled</th><th /></tr>
            </thead>
            <tbody>
              {data.alerts.map((a) => (
                <tr key={a.application_id}>
                  <td><Link to={`/applications/${a.application_id}`}>{a.candidate_name}</Link></td>
                  <td>{a.opening_title}</td>
                  <td>{label(a.stage)}</td>
                  <td>{date(a.stage_entered_at)}</td>
                  <td><span className={a.days_stalled > 14 ? 'pill days critical' : 'pill days'}>{a.days_stalled} days</span></td>
                  <td><button className="small" disabled={busyId === a.application_id} onClick={() => dismiss(a)}>Dismiss</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  )
}
