import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from './api.js'
import { useAuth } from './AuthContext.jsx'
import { Avatar, PageHeader, RejectedBadge, StageBadge } from './components.jsx'
import { date, label, STAGES } from './format.js'

const FILTER_KEYS = ['q', 'job_opening_id', 'stage', 'source', 'rejected', 'sort', 'order', 'page', 'page_size']
const EXPORT_KEYS = ['q', 'job_opening_id', 'stage', 'source', 'sort', 'order'] // the CSV takes no paging and no rejected filter

// The URL holds the filters, so a refresh or the back button keeps your place.
// Searching, sorting and paging all happen on the server; this page only sends parameters and shows the answer.
export default function ApplicationsList() {
  const { user } = useAuth()
  const isRecruiter = user.role === 'recruiter'
  const [params, setParams] = useSearchParams()
  const query = Object.fromEntries(FILTER_KEYS.filter((k) => params.get(k)).map((k) => [k, params.get(k)]))
  const queryString = new URLSearchParams(query).toString()

  const [data, setData] = useState(null) // { applications, pagination }
  const [options, setOptions] = useState({ openings: [], sources: [] })
  const [error, setError] = useState('')
  const [search, setSearch] = useState(query.q ?? '')
  const [selected, setSelected] = useState(new Set())
  const [confirmReject, setConfirmReject] = useState(false)
  const [bulkResult, setBulkResult] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setError('')
      setData(await api(`/applications${queryString ? `?${queryString}` : ''}`))
    } catch (e) {
      setError(e.message)
    }
  }, [queryString])

  useEffect(() => {
    load()
    setSelected(new Set()) // a new page or filter starts with nothing selected, so you never act on rows you cannot see
    setConfirmReject(false)
  }, [load])

  useEffect(() => {
    api('/applications/filter-options').then(setOptions).catch(() => {})
  }, [])

  // Changing any filter goes back to page 1.
  const update = (changes) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries({ page: '', ...changes })) {
      if (v === '' || v == null) next.delete(k)
      else next.set(k, v)
    }
    setParams(next)
  }
  const clearFilters = () => {
    setSearch('')
    setParams(new URLSearchParams())
  }
  const hasFilters = FILTER_KEYS.some((k) => !['sort', 'order', 'page', 'page_size'].includes(k) && params.get(k))

  const applications = data?.applications ?? []
  const pagination = data?.pagination
  const allSelected = applications.length > 0 && applications.every((a) => selected.has(a.id))
  const toggle = (id) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
  }
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(applications.map((a) => a.id)))

  const runBulk = async (action) => {
    setBusy(true)
    setBulkResult(null)
    setError('')
    try {
      const result = await api('/applications/bulk', { method: 'POST', body: { action, ids: [...selected] } })
      setBulkResult(result)
      setConfirmReject(false)
      setSelected(new Set())
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const exportQuery = new URLSearchParams(Object.fromEntries(EXPORT_KEYS.filter((k) => query[k]).map((k) => [k, query[k]]))).toString()
  const first = pagination && pagination.total > 0 ? (pagination.page - 1) * pagination.page_size + 1 : 0
  const last = pagination ? Math.min(pagination.page * pagination.page_size, pagination.total) : 0

  return (
    <main>
      <PageHeader
        title={isRecruiter ? 'Applications' : 'My applications'}
        description={isRecruiter ? 'Search, filter and move candidates across every opening.' : 'The candidates you are on the interview panel for.'}
      >
        {isRecruiter && <a className="btn" href={`/api/applications/export.csv${exportQuery ? `?${exportQuery}` : ''}`} download>Export CSV</a>}
        {isRecruiter && <Link className="btn primary" to="/applications/new">New application</Link>}
      </PageHeader>

      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault()
          update({ q: search.trim() })
        }}
      >
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or email" aria-label="Search name or email" maxLength={100} />
        <button type="submit" className="primary">Search</button>
        <select value={query.job_opening_id ?? ''} onChange={(e) => update({ job_opening_id: e.target.value })} aria-label="Filter by opening">
          <option value="">All openings</option>
          {options.openings.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
        </select>
        <select value={query.stage ?? ''} onChange={(e) => update({ stage: e.target.value })} aria-label="Filter by stage">
          <option value="">All stages</option>
          {STAGES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </select>
        <select value={query.source ?? ''} onChange={(e) => update({ source: e.target.value })} aria-label="Filter by source">
          <option value="">All sources</option>
          {options.sources.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={query.rejected ?? ''} onChange={(e) => update({ rejected: e.target.value })} aria-label="Filter by rejection">
          <option value="">All applications</option>
          <option value="false">Active only</option>
          <option value="true">Rejected only</option>
        </select>
        <select value={query.sort ?? 'created_at'} onChange={(e) => update({ sort: e.target.value })} aria-label="Sort by">
          <option value="created_at">Sort: applied date</option>
          <option value="stage">Sort: stage</option>
          <option value="updated_at">Sort: last update</option>
        </select>
        <select value={query.order ?? 'desc'} onChange={(e) => update({ order: e.target.value })} aria-label="Sort order">
          <option value="desc">Descending</option>
          <option value="asc">Ascending</option>
        </select>
        {(hasFilters || params.get('sort') || params.get('order')) && (
          <button type="button" className="ghost" onClick={clearFilters}>Clear filters</button>
        )}
      </form>
      {isRecruiter && <p className="hint"><small>CSV export lists open applications only (not rejected, opening not archived) and uses the search, opening, stage, source and sort above.</small></p>}

      {error && <p role="alert" className="banner error">{error}</p>}

      {isRecruiter && selected.size > 0 && (
        <div className="actions bulk-bar" role="group" aria-label="Bulk actions">
          <strong>{selected.size} selected</strong>
          <button className="primary" disabled={busy} onClick={() => runBulk('advance')}>Advance selected</button>
          {confirmReject ? (
            <>
              Reject {selected.size} application{selected.size === 1 ? '' : 's'}?
              <button className="danger" disabled={busy} onClick={() => runBulk('reject')}>Yes, reject</button>
              <button onClick={() => setConfirmReject(false)}>Cancel</button>
            </>
          ) : (
            <button className="danger" disabled={busy} onClick={() => setConfirmReject(true)}>Reject selected</button>
          )}
          <button className="ghost" onClick={() => setSelected(new Set())}>Clear selection</button>
        </div>
      )}

      {bulkResult && <BulkResult result={bulkResult} onClose={() => setBulkResult(null)} />}

      {!data && !error && <p className="loading">Loading...</p>}
      {data && applications.length === 0 && (
        <p className="empty">
          {pagination.total === 0 && hasFilters
            ? 'No applications match these filters.'
            : pagination.total > 0
              ? 'No applications on this page.'
              : isRecruiter ? 'No applications yet.' : 'No applications are assigned to you yet.'}
        </p>
      )}
      {applications.length > 0 && (
        <ApplicationsTable
          applications={applications}
          selectable={isRecruiter}
          selected={selected}
          onToggle={toggle}
          allSelected={allSelected}
          onToggleAll={toggleAll}
        />
      )}

      {pagination && (
        <p className="pager">
          {pagination.total === 0 ? '0 results' : `Showing ${first}–${last} of ${pagination.total}`}
          {' · '}
          <button disabled={pagination.page <= 1} onClick={() => update({ page: String(pagination.page - 1) })}>Previous</button>{' '}
          Page {pagination.page} of {Math.max(pagination.total_pages, 1)}{' '}
          <button disabled={pagination.page >= pagination.total_pages} onClick={() => update({ page: String(pagination.page + 1) })}>Next</button>
          {' · '}
          <select value={pagination.page_size} onChange={(e) => update({ page_size: e.target.value })} aria-label="Rows per page">
            {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
          </select>
        </p>
      )}
    </main>
  )
}

// Per-candidate outcome of a bulk action: what worked and what was refused, and why.
function BulkResult({ result, onClose }) {
  const { summary, results, action } = result
  return (
    <section className="bulk-result" aria-label="Bulk action result">
      <p>
        <strong>{action === 'advance' ? 'Advance' : 'Reject'}:</strong> {summary.succeeded} succeeded, {summary.refused} refused
        {summary.errors > 0 && `, ${summary.errors} failed`} (of {summary.requested}). <button className="small" onClick={onClose}>Dismiss</button>
      </p>
      <ul>
        {results.map((r) => (
          <li key={r.id} className={r.status === 'succeeded' ? 'success' : 'error'}>
            {r.status === 'succeeded' ? '✔' : '✖'} <strong>{r.candidate_name ?? `Application ${r.id}`}</strong>: {r.message}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ApplicationsTable({ applications, selectable = false, selected, onToggle, allSelected, onToggleAll }) {
  return (
    <div className="table-wrap">
      <table className="cards">
        <thead>
          <tr>
            {selectable && <th><input type="checkbox" checked={allSelected} onChange={onToggleAll} aria-label="Select all on this page" /></th>}
            <th>Candidate</th><th>Opening</th><th>Source</th><th>Stage</th><th>Applied</th>
          </tr>
        </thead>
        <tbody>
          {applications.map((a) => (
            <tr key={a.id}>
              {selectable && (
                <td className="cell-select"><input type="checkbox" checked={selected.has(a.id)} onChange={() => onToggle(a.id)} aria-label={`Select ${a.candidate_name}`} /></td>
              )}
              <td className="cell-person">
                <div className="person">
                  <Avatar name={a.candidate_name} />
                  <div><Link to={`/applications/${a.id}`}>{a.candidate_name}</Link><br /><small>{a.candidate_email}</small></div>
                </div>
              </td>
              <td data-label="Opening" className="muted">{a.opening_title}</td>
              <td data-label="Source" className="muted">{a.source}</td>
              <td data-label="Stage"><span className="badges"><StageBadge stage={a.stage} />{a.is_rejected && <RejectedBadge />}</span></td>
              <td data-label="Applied" className="muted">{date(a.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
