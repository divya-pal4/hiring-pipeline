import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from './api.js'
import { PageHeader } from './components.jsx'

const SOURCES = ['LinkedIn', 'Referral', 'Job board', 'Careers site', 'Agency', 'Other']

// Used for both /applications/new (optionally ?opening=ID) and /applications/:id/edit.
export default function ApplicationForm() {
  const { id } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const editing = Boolean(id)

  const [openings, setOpenings] = useState([])
  const [form, setForm] = useState({
    job_opening_id: searchParams.get('opening') || '',
    candidate_name: '', candidate_email: '', source: 'Other', notes: '',
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const load = editing
      ? api(`/applications/${id}`).then((d) => {
          const a = d.application
          setForm({ job_opening_id: a.job_opening_id, candidate_name: a.candidate_name, candidate_email: a.candidate_email, source: a.source, notes: a.notes })
        })
      : api('/openings').then((d) => setOpenings(d.openings))
    load.catch((e) => setError(e.message)).finally(() => setLoading(false))
  }, [editing, id])

  const set = (name) => ({ value: form[name], onChange: (e) => setForm({ ...form, [name]: e.target.value }) })

  const submit = async (e) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      const { job_opening_id, ...details } = form
      const d = editing
        ? await api(`/applications/${id}`, { method: 'PATCH', body: details })
        : await api('/applications', { method: 'POST', body: { ...details, job_opening_id: Number(job_opening_id) } })
      navigate(`/applications/${d.application.id}`)
    } catch (err) {
      setError(err.message)
      setSaving(false)
    }
  }

  if (loading) return <main><p className="loading">Loading...</p></main>
  return (
    <main>
      <PageHeader title={editing ? 'Edit application' : 'New application'} />
      <form onSubmit={submit} className="stack card form-card">
        {!editing && (
          <label>
            Job opening
            <select {...set('job_opening_id')} required>
              <option value="">Choose...</option>
              {openings.map((o) => <option key={o.id} value={o.id}>{o.title} ({o.department})</option>)}
            </select>
          </label>
        )}
        <label>Candidate name <input {...set('candidate_name')} required maxLength={200} /></label>
        <label>Candidate email <input type="email" {...set('candidate_email')} required maxLength={254} /></label>
        <label>
          Source
          <input {...set('source')} list="sources" required maxLength={100} />
          <datalist id="sources">{SOURCES.map((s) => <option key={s} value={s} />)}</datalist>
        </label>
        <label>Notes <textarea {...set('notes')} rows={4} maxLength={5000} /></label>
        {error && <p role="alert" className="banner error">{error}</p>}
        <div className="form-actions">
          <button type="submit" className="primary" disabled={saving}>{saving ? 'Saving...' : 'Save'}</button>{' '}
          <Link className="btn" to={editing ? `/applications/${id}` : '/applications'}>Cancel</Link>
        </div>
      </form>
    </main>
  )
}
