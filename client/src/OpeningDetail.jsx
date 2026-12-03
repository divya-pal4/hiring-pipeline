import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from './api.js'
import { ApplicationsTable } from './ApplicationsList.jsx'
import { PageHeader } from './components.jsx'

// "Opening a job opening shows its applications."
export default function OpeningDetail() {
  const { id } = useParams()
  const [opening, setOpening] = useState(null)
  const [applications, setApplications] = useState(null)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    Promise.all([api(`/openings/${id}`), api(`/applications?job_opening_id=${id}&page_size=100`)])
      .then(([o, a]) => {
        setOpening(o.opening)
        setApplications(a.applications)
        setTotal(a.pagination.total)
      })
      .catch((e) => setError(e.message))
  }, [id])

  if (error) return <main><p role="alert" className="banner error">{error}</p><Link to="/openings">Back to openings</Link></main>
  if (!opening || !applications) return <main><p className="loading">Loading...</p></main>
  return (
    <main>
      <Link className="back-link" to="/openings">← Openings</Link>
      <PageHeader title={opening.title} description={opening.department}>
        {opening.archived_at
          ? <span className="pill archived">Archived</span>
          : <span className={`pill ${opening.status}`}>{opening.status === 'open' ? 'Open' : 'Closed'}</span>}
        {!opening.archived_at && <Link className="btn primary" to={`/applications/new?opening=${opening.id}`}>Add application</Link>}
      </PageHeader>
      {opening.description && <p className="card description">{opening.description}</p>}
      {opening.archived_at && <p className="banner info">This opening is archived. Restore it to add applications or move candidates.</p>}
      <h2>Applications ({total})</h2>
      {applications.length === 0 ? <p className="empty">No applications yet.</p> : <ApplicationsTable applications={applications} />}
      {total > applications.length && (
        <p>Showing the latest {applications.length} of {total}. <Link to={`/applications?job_opening_id=${opening.id}`}>Open the full list with search and filters</Link></p>
      )}
    </main>
  )
}
