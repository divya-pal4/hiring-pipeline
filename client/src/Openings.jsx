import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from './api.js'
import { PageHeader } from './components.jsx'

const EMPTY_FORM = { title: '', department: '', description: '', status: 'open' }

// Recruiter-only page. The server returns 403 to interviewers regardless of what this page does.
export default function Openings() {
  const [view, setView] = useState('active') // 'active' | 'archived'
  const [openings, setOpenings] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [editing, setEditing] = useState(null) // null = form hidden, 'new', or an opening id
  const [form, setForm] = useState(EMPTY_FORM)
  const [confirmingId, setConfirmingId] = useState(null) // opening awaiting archive confirmation
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const d = await api(`/openings?archived=${view === 'archived'}`)
      setOpenings(d.openings)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [view])

  useEffect(() => {
    load()
  }, [load])

  const switchView = (next) => {
    setView(next)
    setEditing(null)
    setConfirmingId(null)
    setSuccess('')
  }

  const startNew = () => {
    setForm(EMPTY_FORM)
    setEditing('new')
    setSuccess('')
    setError('')
  }

  const startEdit = (o) => {
    setForm({ title: o.title, department: o.department, description: o.description, status: o.status })
    setEditing(o.id)
    setSuccess('')
    setError('')
  }

  // Runs an API call, then shows a message and reloads the list.
  const act = async (fn, message) => {
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      await fn()
      setSuccess(message)
      setEditing(null)
      setConfirmingId(null)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const save = (e) => {
    e.preventDefault()
    if (editing === 'new') return act(() => api('/openings', { method: 'POST', body: form }), 'Opening created.')
    return act(() => api(`/openings/${editing}`, { method: 'PATCH', body: form }), 'Opening updated.')
  }
  const archive = (o) => act(() => api(`/openings/${o.id}/archive`, { method: 'POST' }), `"${o.title}" archived.`)
  const restore = (o) => act(() => api(`/openings/${o.id}/restore`, { method: 'POST' }), `"${o.title}" restored.`)

  const field = (name) => ({ value: form[name], onChange: (e) => setForm({ ...form, [name]: e.target.value }) })

  return (
    <main>
      <PageHeader title="Job openings" description="Open, edit and archive the roles you are hiring for.">
        {view === 'active' && editing === null && <button className="primary" onClick={startNew}>New opening</button>}
      </PageHeader>

      <div className="tabs">
        <button aria-pressed={view === 'active'} onClick={() => switchView('active')}>Active</button>
        <button aria-pressed={view === 'archived'} onClick={() => switchView('archived')}>Archived</button>
      </div>

      {success && <p role="status" className="banner success">{success}</p>}
      {error && <p role="alert" className="banner error">{error}</p>}

      {editing !== null && (
        <form onSubmit={save} className="stack card form-card">
          <h2>{editing === 'new' ? 'New opening' : 'Edit opening'}</h2>
          <label>Title <input {...field('title')} required maxLength={200} /></label>
          <label>Department <input {...field('department')} required maxLength={100} /></label>
          <label>Description <textarea {...field('description')} rows={4} maxLength={5000} /></label>
          <label>
            Status
            <select {...field('status')}>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </select>
          </label>
          <div>
            <button type="submit" className="primary" disabled={saving}>{saving ? 'Saving...' : 'Save'}</button>{' '}
            <button type="button" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="loading">Loading...</p>
      ) : openings.length === 0 ? (
        <p className="empty">{view === 'active' ? 'No active openings yet. Create the first one.' : 'No archived openings.'}</p>
      ) : (
        <div className="table-wrap"><table>
          <thead>
            <tr><th>Title</th><th>Department</th><th>Status</th><th>Applications</th><th>Actions</th></tr>
          </thead>
          <tbody>
            {openings.map((o) => (
              <tr key={o.id}>
                <td><Link to={`/openings/${o.id}`}>{o.title}</Link></td>
                <td>{o.department}</td>
                <td>{o.archived_at ? <span className="pill archived">Archived</span> : <span className={`pill ${o.status}`}>{o.status === 'open' ? 'Open' : 'Closed'}</span>}</td>
                <td>{o.application_count}</td>
                <td>
                  {view === 'archived' ? (
                    <button className="small" onClick={() => restore(o)} disabled={saving}>Restore</button>
                  ) : confirmingId === o.id ? (
                    <>
                      Archive "{o.title}"?{' '}
                      <button className="small danger" onClick={() => archive(o)} disabled={saving}>Yes, archive</button>{' '}
                      <button className="small" onClick={() => setConfirmingId(null)}>Cancel</button>
                    </>
                  ) : (
                    <>
                      <button className="small" onClick={() => startEdit(o)}>Edit</button>{' '}
                      <button className="small" onClick={() => setConfirmingId(o.id)}>Archive</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </main>
  )
}
