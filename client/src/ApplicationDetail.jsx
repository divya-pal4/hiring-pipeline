import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from './api.js'
import { useAuth } from './AuthContext.jsx'
import Interviews from './Interviews.jsx'
import { dateTime, date, describeEvent, label, STAGES } from './format.js'

export default function ApplicationDetail() {
  const { id } = useParams()
  const { user } = useAuth()
  const isRecruiter = user.role === 'recruiter'

  const [data, setData] = useState(null) // { application, panel, events }
  const [interviews, setInterviews] = useState([])
  const [available, setAvailable] = useState([])
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [confirmReject, setConfirmReject] = useState(false)
  const [pickedInterviewer, setPickedInterviewer] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setData(await api(`/applications/${id}`))
      setInterviews((await api(`/applications/${id}/interviews`)).interviews)
      if (isRecruiter) setAvailable((await api(`/applications/${id}/available-interviewers`)).interviewers)
    } catch (e) {
      setLoadError(e.message)
    }
  }, [id, isRecruiter])

  useEffect(() => {
    load()
  }, [load])

  // Runs one action, shows the server's message if it refuses, then reloads everything.
  const act = async (fn) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      setConfirmReject(false)
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const post = (path, body) => api(`/applications/${id}${path}`, { method: 'POST', body })

  if (loadError) return <main><p role="alert" className="error">{loadError}</p><Link to="/applications">Back</Link></main>
  if (!data) return <main><p>Loading...</p></main>

  const { application: a, panel, events } = data
  const frozen = a.opening_archived

  return (
    <main>
      <Link className="back-link" to="/applications">← {isRecruiter ? 'Applications' : 'My applications'}</Link>
      <h1>{a.candidate_name}{a.is_rejected && <span className="error"> (Rejected)</span>}</h1>
      <p>{a.candidate_email} · {a.source} · applied {date(a.created_at)}</p>
      <p>Opening: <Link to={isRecruiter ? `/openings/${a.job_opening_id}` : '#'}>{a.opening_title}</Link>{frozen && ' (archived)'}</p>
      {a.notes && <p>Notes: {a.notes}</p>}
      {isRecruiter && <p><Link to={`/applications/${a.id}/edit`}>Edit details</Link></p>}

      {error && <p role="alert" className="error">{error}</p>}

      <h2>Stage</h2>
      <p aria-label="pipeline">
        {STAGES.map((s) => (
          <span key={s} className={s === a.stage ? 'stage current' : 'stage'}>{label(s)}</span>
        ))}
      </p>
      <p>Current stage: <strong>{label(a.stage)}</strong>{a.is_rejected ? ' — rejected, not progressing' : ''} (since {dateTime(a.stage_entered_at)})</p>

      {isRecruiter && (
        <div className="actions">
          {frozen && <p>The opening is archived, so this application is read-only. Restore the opening to change it.</p>}
          {!a.is_rejected && a.next_stage && (
            <button disabled={busy || frozen} onClick={() => act(() => post('/stage', { stage: a.next_stage }))}>
              Move to {label(a.next_stage)}
            </button>
          )}
          {!a.is_rejected && !a.next_stage && <span>Final stage reached.</span>}{' '}
          {a.is_rejected ? (
            <button disabled={busy || frozen} onClick={() => act(() => post('/reinstate'))}>Reinstate to {label(a.stage)}</button>
          ) : confirmReject ? (
            <>
              Reject {a.candidate_name}?{' '}
              <button disabled={busy} onClick={() => act(() => post('/reject'))}>Yes, reject</button>{' '}
              <button onClick={() => setConfirmReject(false)}>Cancel</button>
            </>
          ) : (
            <button disabled={busy || frozen} onClick={() => setConfirmReject(true)}>Reject</button>
          )}
        </div>
      )}

      <Interviews
        applicationId={a.id}
        interviews={interviews}
        panel={panel}
        isRecruiter={isRecruiter}
        busy={busy}
        act={act}
        blockedReason={
          frozen ? 'The opening is archived: restore it to schedule interviews.'
            : a.is_rejected ? 'This application is rejected: reinstate it to schedule interviews.' : ''
        }
      />

      <h2>Interview panel</h2>
      {panel.length === 0 ? <p>No interviewers assigned.</p> : (
        <ul>
          {panel.map((p) => (
            <li key={p.id}>
              {p.name}{' '}
              {isRecruiter && (
                <button disabled={busy} onClick={() => act(() => api(`/applications/${id}/panel/${p.id}`, { method: 'DELETE' }))}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {isRecruiter && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            act(async () => {
              await post('/panel', { interviewer_id: Number(pickedInterviewer) })
              setPickedInterviewer('')
            })
          }}
        >
          <select value={pickedInterviewer} onChange={(e) => setPickedInterviewer(e.target.value)} aria-label="Interviewer to add" required>
            <option value="">Add an interviewer...</option>
            {available.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>{' '}
          <button type="submit" disabled={busy || !pickedInterviewer}>Assign</button>
        </form>
      )}

      {!isRecruiter && (
        <>
          <h2>Leave feedback</h2>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              act(async () => {
                await post('/feedback', { body: feedback })
                setFeedback('')
              })
            }}
          >
            <textarea value={feedback} onChange={(e) => setFeedback(e.target.value)} rows={3} maxLength={5000} required aria-label="Feedback" />
            <div><button type="submit" disabled={busy}>Submit feedback</button> <small>Feedback cannot be edited or deleted afterwards.</small></div>
          </form>
        </>
      )}

      <h2>Timeline</h2>
      <ol className="timeline">
        {events.map((e) => (
          <li key={e.id}>
            <small>{dateTime(e.created_at)}</small> — <strong>{e.actor_name}</strong> ({e.actor_role}): {describeEvent(e)}
          </li>
        ))}
      </ol>
    </main>
  )
}
