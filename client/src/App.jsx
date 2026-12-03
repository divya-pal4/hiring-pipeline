import { useEffect, useState } from 'react'
import { Link, Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { api } from './api.js'
import { AlertsProvider, useAlerts } from './AlertsContext.jsx'
import { useAuth } from './AuthContext.jsx'
import Login from './Login.jsx'
import Alerts from './Alerts.jsx'
import ApplicationDetail from './ApplicationDetail.jsx'
import ApplicationForm from './ApplicationForm.jsx'
import ApplicationsList from './ApplicationsList.jsx'
import Dashboard from './Dashboard.jsx'
import OpeningDetail from './OpeningDetail.jsx'
import Openings from './Openings.jsx'

// Everything except /login requires a signed-in user.
function ProtectedLayout() {
  const { user, loading, logout } = useAuth()
  if (loading) return <p>Loading...</p>
  if (!user) return <Navigate to="/login" replace />
  const layout = (
    <>
      <header className="topbar">
        <span>
          <strong>Hiring Pipeline</strong>{' '}
          <Link to="/">{user.role === 'recruiter' ? 'Dashboard' : 'Home'}</Link>
          {user.role === 'recruiter' && <>{' '}<Link to="/openings">Openings</Link></>}
          {' '}<Link to="/applications">{user.role === 'recruiter' ? 'Applications' : 'My applications'}</Link>
          {user.role === 'recruiter' && <>{' '}<AlertsLink /></>}
        </span>
        <span>
          {user.name} ({user.role}){' '}
          <button onClick={logout}>Sign out</button>
        </span>
      </header>
      <Outlet />
    </>
  )
  // the alert count (badge) is only fetched for recruiters: the endpoint refuses everyone else
  return user.role === 'recruiter' ? <AlertsProvider>{layout}</AlertsProvider> : layout
}

// Navigation link with the number of stalled alerts.
function AlertsLink() {
  const { count } = useAlerts()
  return (
    <Link to="/alerts">
      Alerts{count > 0 && <span className="badge" aria-label={`${count} stalled alerts`}>{count}</span>}
    </Link>
  )
}

// Only a convenience: the server already refuses interviewers on /api/openings.
function RecruiterOnly({ children }) {
  const { user } = useAuth()
  return user.role === 'recruiter' ? children : <main><p>This page is for recruiters only.</p></main>
}

// Interviewers land here (the dashboard is recruiter-only).
function Home() {
  const { user } = useAuth()
  const [health, setHealth] = useState('checking...')
  useEffect(() => {
    api('/health').then((d) => setHealth(JSON.stringify(d))).catch(() => setHealth('server unreachable'))
  }, [])
  return (
    <main>
      <h1>Welcome, {user.name}</h1>
      <p>API health: {health}</p>
    </main>
  )
}

// Recruiters get the dashboard; interviewers a plain welcome page.
function Landing() {
  const { user } = useAuth()
  return user.role === 'recruiter' ? <Dashboard /> : <Home />
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<ProtectedLayout />}>
        <Route path="/" element={<Landing />} />
        <Route path="/alerts" element={<RecruiterOnly><Alerts /></RecruiterOnly>} />
        <Route path="/openings" element={<RecruiterOnly><Openings /></RecruiterOnly>} />
        <Route path="/openings/:id" element={<RecruiterOnly><OpeningDetail /></RecruiterOnly>} />
        <Route path="/applications" element={<ApplicationsList />} />
        <Route path="/applications/new" element={<RecruiterOnly><ApplicationForm /></RecruiterOnly>} />
        <Route path="/applications/:id" element={<ApplicationDetail />} />
        <Route path="/applications/:id/edit" element={<RecruiterOnly><ApplicationForm /></RecruiterOnly>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}
