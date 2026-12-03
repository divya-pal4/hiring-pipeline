import { useState } from 'react'
import { api } from './api.js'
import { dateTime } from './format.js'

// A value for <input type="datetime-local"> (local time, no seconds)
const localInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)

// Interview section of the application page.
// Recruiters get schedule / reschedule / cancel; interviewers just see the list.
// (The server enforces this; hiding the controls is only a convenience.)
export default function Interviews({ applicationId, interviews, panel, isRecruiter, blockedReason, busy, act }) {
  const [when, setWhen] = useState('')
  const [who, setWho] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [newWhen, setNewWhen] = useState('')
  const [cancelingId, setCancelingId] = useState(null)

  const base = `/applications/${applicationId}/interviews`
  const upcoming = interviews.filter((i) => i.status === 'upcoming')
  const past = interviews.filter((i) => i.status === 'past').reverse() // most recent first
  const cancelled = interviews.filter((i) => i.status === 'cancelled')
  const now = localInput(new Date())

  const submitSchedule = (e) => {
    e.preventDefault()
    act(async () => {
      await api(base, { method: 'POST', body: { scheduled_at: new Date(when).toISOString(), interviewer_id: Number(who) } })
      setWhen('')
      setWho('')
    }, 'Interview scheduled.')
  }

  const submitReschedule = (e, i) => {
    e.preventDefault()
    act(async () => {
      await api(`${base}/${i.id}`, { method: 'PATCH', body: { scheduled_at: new Date(newWhen).toISOString() } })
      setEditingId(null)
    }, 'Interview rescheduled.')
  }

  const row = (i, canChange) => (
    <li key={i.id}>
      <strong>{dateTime(i.scheduled_at)}</strong> with {i.interviewer_name} <span className={`pill interview-${i.status}`}>{i.status[0].toUpperCase() + i.status.slice(1)}</span>
      {isRecruiter && canChange && editingId !== i.id && cancelingId !== i.id && (
        <>
          {' '}
          <button className="small" disabled={busy} onClick={() => { setEditingId(i.id); setNewWhen(localInput(new Date(i.scheduled_at))); setCancelingId(null) }}>Reschedule</button>{' '}
          <button className="small" disabled={busy} onClick={() => { setCancelingId(i.id); setEditingId(null) }}>Cancel</button>
        </>
      )}
      {editingId === i.id && (
        <form onSubmit={(e) => submitReschedule(e, i)} className="inline">
          <input type="datetime-local" value={newWhen} min={now} onChange={(e) => setNewWhen(e.target.value)} required aria-label="New date and time" />{' '}
          <button type="submit" className="small primary" disabled={busy}>Save</button>{' '}
          <button type="button" className="small" onClick={() => setEditingId(null)}>Cancel</button>
        </form>
      )}
      {cancelingId === i.id && (
        <> Cancel this interview? <button className="small danger" disabled={busy} onClick={() => act(async () => { await api(`${base}/${i.id}/cancel`, { method: 'POST' }); setCancelingId(null) }, 'Interview cancelled.')}>Yes, cancel it</button>{' '}
        <button className="small" onClick={() => setCancelingId(null)}>Keep</button></>
      )}
    </li>
  )

  return (
    <section>
      <h2>Interviews</h2>
      {interviews.length === 0 && <p className="muted">No interviews scheduled.</p>}
      {upcoming.length > 0 && <><h3>Upcoming</h3><ul className="interview-list">{upcoming.map((i) => row(i, true))}</ul></>}
      {past.length > 0 && <><h3>Past</h3><ul className="interview-list">{past.map((i) => row(i, false))}</ul></>}
      {cancelled.length > 0 && <><h3>Cancelled</h3><ul className="interview-list">{cancelled.map((i) => row(i, false))}</ul></>}

      {isRecruiter && (
        blockedReason ? <p className="banner info">{blockedReason}</p> : panel.length === 0 ? (
          <p className="muted">Assign an interviewer to the panel before scheduling an interview.</p>
        ) : (
          <form onSubmit={submitSchedule} className="stack">
            <h3>Schedule an interview</h3>
            <label>
              Date and time
              <input type="datetime-local" value={when} min={now} onChange={(e) => setWhen(e.target.value)} required />
            </label>
            <label>
              Interviewer
              <select value={who} onChange={(e) => setWho(e.target.value)} required>
                <option value="">Choose from the panel...</option>
                {panel.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <div><button type="submit" className="primary" disabled={busy}>Schedule</button></div>
          </form>
        )
      )}
    </section>
  )
}
