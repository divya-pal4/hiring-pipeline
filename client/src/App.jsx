import { useEffect, useState } from 'react'
import { Navigate, NavLink, Outlet, Route, Routes } from 'react-router-dom'
import { api } from './api.js'
import { AlertsProvider, useAlerts } from './AlertsContext.jsx'
import { useAuth } from './AuthContext.jsx'
import { Avatar, Icon, PageHeader } from './components.jsx'
import Login from './Login.jsx'
import Alerts from './Alerts.jsx'
import ApplicationDetail from './ApplicationDetail.jsx'
import ApplicationForm from './ApplicationForm.jsx'
import ApplicationsList from './ApplicationsList.jsx'
import Dashboard from './Dashboard.jsx'
import OpeningDetail from './OpeningDetail.jsx'
import Openings from './Openings.jsx'

// Everything except /login requires a signed-in user.
// Layout: a sidebar on wide screens; on narrow screens a top bar whose menu button opens the sidebar.
function ProtectedLayout() {
  const { user, loading, logout } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  if (loading) return <p className="loading">Loading...</p>
  if (!user) return <Navigate to="/login" replace />
  const isRecruiter = user.role === 'recruiter'
  const closeMenu = () => setMenuOpen(false)
  const layout = (
    <div className="app-shell">
      <header className="topbar">
        <span className="brand"><span className="brand-mark" aria-hidden="true" />Hiring Pipeline</span>
        <button className="ghost" aria-expanded={menuOpen} aria-controls="sidebar" aria-label={menuOpen ? 'Close menu' : 'Open menu'} onClick={() => setMenuOpen(!menuOpen)}>
          <Icon name={menuOpen ? 'close' : 'menu'} />
        </button>
      </header>
      <aside id="sidebar" className={menuOpen ? 'sidebar open' : 'sidebar'}>
        <span className="brand"><span className="brand-mark" aria-hidden="true" />Hiring Pipeline</span>
        <nav aria-label="Main" onClick={closeMenu}>
          <NavLink to="/" end><Icon name="dashboard" />{isRecruiter ? 'Dashboard' : 'Home'}</NavLink>
          {isRecruiter && <NavLink to="/openings"><Icon name="openings" />Openings</NavLink>}
          <NavLink to="/applications"><Icon name="applications" />{isRecruiter ? 'Applications' : 'My applications'}</NavLink>
          {isRecruiter && <AlertsLink />}
        </nav>
        <div className="user-block">
          <Avatar name={user.name} />
          <div className="user-info">
            <span className="user-name">{user.name}</span>
            <span className="pill role">{user.role}</span>
          </div>
          <button className="ghost" onClick={logout} aria-label="Sign out" title="Sign out"><Icon name="logout" /></button>
        </div>
      </aside>
      {menuOpen && <div className="scrim" onClick={closeMenu} aria-hidden="true" />}
      <div className="content"><Outlet /></div>
    </div>
  )
  // the alert count (badge) is only fetched for recruiters: the endpoint refuses everyone else
  return isRecruiter ? <AlertsProvider>{layout}</AlertsProvider> : layout
}

// Navigation link with the number of stalled alerts.
function AlertsLink() {
  const { count } = useAlerts()
  return (
    <NavLink to="/alerts">
      <Icon name="alerts" />Alerts{count > 0 && <span className="badge" aria-label={`${count} stalled alerts`}>{count}</span>}
    </NavLink>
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
      <PageHeader title={`Welcome, ${user.name}`} description="Your assigned candidates are under My applications." />
      <p className="muted">API health: {health}</p>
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
