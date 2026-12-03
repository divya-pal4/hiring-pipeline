import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from './api.js'
import { useAuth } from './AuthContext.jsx'
import { Avatar, RejectedBadge, StageBadge } from './components.jsx'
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
  const [notice, setNotice] = useState('')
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

  // Runs one action, then confirms it (or shows the server's refusal) and reloads everything.
  const act = async (fn, message) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
      setConfirmReject(false)
      if (message) setNotice(message)
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const post = (path, body) => api(`/applications/${id}${path}`, { method: 'POST', body })

  if (loadError) return <main><p role="alert" className="banner error">{loadError}</p><Link to="/applications">Back</Link></main>
  if (!data) return <main><p className="loading">Loading...</p></main>

  const { application: a, panel, events } = data
  const frozen = a.opening_archived

  return (
    <main>
      <Link className="back-link" to="/applications">← {isRecruiter ? 'Applications' : 'My applications'}</Link>
      <div className="card candidate-card">
        <Avatar name={a.candidate_name} />
        <div className="candidate-main">
          <h1>{a.candidate_name}</h1>
          <p className="candidate-meta">{a.candidate_email} · {a.source} · applied {date(a.created_at)}</p>
          <p className="candidate-meta">
            Opening: {isRecruiter ? <Link to={`/openings/${a.job_opening_id}`}>{a.opening_title}</Link> : a.opening_title}
            {frozen && ' (archived)'}
          </p>
          {a.notes && <p className="candidate-notes">Notes: {a.notes}</p>}
        </div>
        <div className="candidate-side">
          <span className="badges"><StageBadge stage={a.stage} />{a.is_rejected && <RejectedBadge />}</span>
          {isRecruiter && <Link className="btn small" to={`/applications/${a.id}/edit`}>Edit details</Link>}
        </div>
      </div>

      {error && <p role="alert" className="banner error">{error}</p>}
      {notice && <p role="status" className="banner success">{notice}</p>}

      <h2>Stage</h2>
      <ol className="stepper" aria-label="pipeline">
        {STAGES.map((s, i) => (
          <li key={s} className={['stage', s === a.stage ? 'current' : '', i < STAGES.indexOf(a.stage) ? 'done' : ''].filter(Boolean).join(' ')}>
            <span className="stage-dot" aria-hidden="true" />{label(s)}
          </li>
        ))}
      </ol>
      <p>Current stage: <strong>{label(a.stage)}</strong>{a.is_rejected ? ' — rejected, not progressing' : ''} (since {dateTime(a.stage_entered_at)})</p>

      {isRecruiter && (
        <div className="actions">
          {frozen && <p className="banner info">The opening is archived, so this application is read-only. Restore the opening to change it.</p>}
          {!a.is_rejected && a.next_stage && (
            <button className="primary" disabled={busy || frozen} onClick={() => act(() => post('/stage', { stage: a.next_stage }), `Moved ${a.candidate_name} to ${label(a.next_stage)}.`)}>
              Move to {label(a.next_stage)}
            </button>
          )}
          {!a.is_rejected && !a.next_stage && <span>Final stage reached.</span>}{' '}
          {a.is_rejected ? (
            <button className="primary" disabled={busy || frozen} onClick={() => act(() => post('/reinstate'), `Reinstated ${a.candidate_name} to ${label(a.stage)}.`)}>Reinstate to {label(a.stage)}</button>
          ) : confirmReject ? (
            <>
              Reject {a.candidate_name}?{' '}
              <button className="danger" disabled={busy} onClick={() => act(() => post('/reject'), `Rejected ${a.candidate_name}. They can be reinstated to ${label(a.stage)}.`)}>Yes, reject</button>{' '}
              <button onClick={() => setConfirmReject(false)}>Cancel</button>
            </>
          ) : (
            <button className="danger" disabled={busy || frozen} onClick={() => setConfirmReject(true)}>Reject</button>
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
      {panel.length === 0 ? <p className="muted">No interviewers assigned.</p> : (
        <ul className="panel-list">
          {panel.map((p) => (
            <li key={p.id}>
              {p.name}{' '}
              {isRecruiter && (
                <button className="small" disabled={busy} onClick={() => act(() => api(`/applications/${id}/panel/${p.id}`, { method: 'DELETE' }), `Removed ${p.name} from the panel.`)}>Remove</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {isRecruiter && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const picked = available.find((u) => String(u.id) === pickedInterviewer)
            act(async () => {
              await post('/panel', { interviewer_id: Number(pickedInterviewer) })
              setPickedInterviewer('')
            }, `Added ${picked ? picked.name : 'the interviewer'} to the panel.`)
          }}
        >
          <select value={pickedInterviewer} onChange={(e) => setPickedInterviewer(e.target.value)} aria-label="Interviewer to add" required>
            <option value="">Add an interviewer...</option>
            {available.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>{' '}
          <button type="submit" className="primary" disabled={busy || !pickedInterviewer}>Assign</button>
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
              }, 'Feedback submitted. It is now part of the timeline and cannot be changed.')
            }}
          >
            <textarea value={feedback} onChange={(e) => setFeedback(e.target.value)} rows={3} maxLength={5000} required aria-label="Feedback" />
            <div><button type="submit" className="primary" disabled={busy}>Submit feedback</button> <small>Feedback cannot be edited or deleted afterwards.</small></div>
          </form>
        </>
      )}

      <h2>Timeline</h2>
      <ol className="timeline">
        {events.map((e) => (
          <li key={e.id} className={`event event-${e.event_type}`}>
            <small>{dateTime(e.created_at)}</small> — <strong>{e.actor_name}</strong> ({e.actor_role}): {describeEvent(e)}
          </li>
        ))}
      </ol>
    </main>
  )
}
