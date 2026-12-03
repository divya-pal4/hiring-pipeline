import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from './api.js'
import { ApplicationsTable } from './ApplicationsList.jsx'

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

  if (error) return <main><p role="alert" className="error">{error}</p><Link to="/openings">Back to openings</Link></main>
  if (!opening || !applications) return <main><p>Loading...</p></main>
  return (
    <main>
      <p><Link to="/openings">← Openings</Link></p>
      <h1>{opening.title}</h1>
      <p>{opening.department} · {opening.status}{opening.archived_at && ' · ARCHIVED'}</p>
      <p>{opening.description}</p>
      {opening.archived_at ? (
        <p>This opening is archived. Restore it to add applications or move candidates.</p>
      ) : (
        <p><Link to={`/applications/new?opening=${opening.id}`}>Add application</Link></p>
      )}
      <h2>Applications ({total})</h2>
      {applications.length === 0 ? <p>No applications yet.</p> : <ApplicationsTable applications={applications} />}
      {total > applications.length && (
        <p>Showing the latest {applications.length} of {total}. <Link to={`/applications?job_opening_id=${opening.id}`}>Open the full list with search and filters</Link></p>
      )}
    </main>
  )
}
