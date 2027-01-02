import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import './App.css'
import { ProjectView } from './components/ProjectView.tsx'
import { Empty, EndpointTable, HistoryTable, PanelHead, Stat } from './components/Tables.tsx'
import { AlertsView, EndpointsView, HistoryView } from './components/Views.tsx'
import { ApiError, apiRequest } from './lib/api.ts'
import { formatManualCheckNotice, formatUptime, getIssueCount } from './lib/monitoring.ts'
import type { Check, Dashboard, ManualCheckResult, RequestFn, UserProfile, View } from './types.ts'

const TOKEN_STORAGE_KEY = 'sentinel-token'
const POLL_INTERVAL_MS = 30_000
const SLOW_LOAD_HINT_MS = 3_000

const NAV_ITEMS: { key: View; icon: string; label: string }[] = [
  { key: 'overview', icon: '▦', label: 'Overview' },
  { key: 'projects', icon: '◫', label: 'Projects' },
  { key: 'endpoints', icon: '⌁', label: 'Endpoints' },
  { key: 'history', icon: '◷', label: 'History' },
  { key: 'alerts', icon: '△', label: 'Anomalies' },
]

const VIEW_TITLES: Record<View, string> = {
  overview: 'Overview',
  projects: 'Projects',
  endpoints: 'Endpoints',
  history: 'Monitoring history',
  alerts: 'Anomaly alerts',
}

function App() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_STORAGE_KEY) ?? '')
  const [dashboardLoading, setDashboardLoading] = useState(() =>
    Boolean(localStorage.getItem(TOKEN_STORAGE_KEY)),
  )
  const [slowLoad, setSlowLoad] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [user, setUser] = useState<UserProfile | null>(null)
  const [history, setHistory] = useState<Check[]>([])
  const [refreshKey, setRefreshKey] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'success' | 'warning'>('success')
  const [busy, setBusy] = useState(false)
  const [runningProject, setRunningProject] = useState('')
  const [view, setView] = useState<View>('overview')
  const hasDashboardRef = useRef(false)
  useEffect(() => {
    hasDashboardRef.current = Boolean(dashboard)
  }, [dashboard])

  const clearSession = useCallback(() => {
    localStorage.removeItem(TOKEN_STORAGE_KEY)
    setToken('')
    setUser(null)
    setDashboard(null)
    setHistory([])
    setDashboardLoading(false)
    setIsRefreshing(false)
    setSlowLoad(false)
    setRunningProject('')
  }, [])

  const logout = useCallback(() => {
    clearSession()
    setError('')
    setNotice('')
    setView('overview')
  }, [clearSession])

  const request: RequestFn = useCallback(
    async <T = unknown,>(path: string, options: RequestInit = {}) =>
      apiRequest<T>(path, {
        ...options,
        token,
        onUnauthorized: clearSession,
      }),
    [clearSession, token],
  )

  const refresh = useCallback(async () => {
    if (!token) return
    if (!hasDashboardRef.current) setDashboardLoading(true)
    setIsRefreshing(true)
    try {
      const [nextDashboard, nextHistory] = await Promise.all([
        request<Dashboard>('/projects/dashboard/summary'),
        request<{ results?: Check[] }>('/projects/dashboard/history'),
      ])
      setDashboard(nextDashboard)
      setHistory(nextHistory.results ?? [])
      setRefreshKey((value) => value + 1)
      setError('')
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        return
      }
      setError(cause instanceof Error ? cause.message : 'Could not load dashboard')
    } finally {
      setDashboardLoading(false)
      setIsRefreshing(false)
    }
  }, [request, token])

  // Initial load & visibility-aware polling (pauses when tab is hidden, resumes when visible)
  useEffect(() => {
    if (!token) return

    let timerId: number | null = null

    const stopPolling = () => {
      if (timerId !== null) {
        window.clearInterval(timerId)
        timerId = null
      }
    }

    const startPolling = () => {
      stopPolling()
      timerId = window.setInterval(() => {
        if (!document.hidden) {
          void refresh()
        }
      }, POLL_INTERVAL_MS)
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopPolling()
      } else {
        void refresh()
        startPolling()
      }
    }

    const initialTimer = window.setTimeout(() => {
      void refresh()
    }, 0)

    if (!document.hidden) {
      startPolling()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      window.clearTimeout(initialTimer)
      stopPolling()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [refresh, token])

  // Fetch signed-in user profile from /api/auth/me
  useEffect(() => {
    if (!token) return
    let active = true
    const timer = window.setTimeout(() => {
      void request<{ user?: UserProfile }>('/auth/me')
        .then((data) => {
          if (active && data?.user) setUser(data.user)
        })
        .catch(() => {
          // Non-fatal: dashboard already handles 401 session expiry
        })
    }, 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [request, token])

  // Helpful cold-start note when initial dashboard fetch takes longer than a few seconds
  useEffect(() => {
    if (!token || dashboard || !dashboardLoading) {
      return
    }
    const hintTimer = window.setTimeout(() => setSlowLoad(true), SLOW_LOAD_HINT_MS)
    return () => {
      window.clearTimeout(hintTimer)
      setSlowLoad(false)
    }
  }, [dashboard, dashboardLoading, token])

  function switchView(nextView: View) {
    setView(nextView)
    setNotice('')
  }

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const data = await request<{ token: string }>(`/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      localStorage.setItem(TOKEN_STORAGE_KEY, data.token)
      setDashboardLoading(true)
      setToken(data.token)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Authentication failed')
    } finally {
      setBusy(false)
    }
  }

  async function runProjectChecks(projectId: string) {
    setRunningProject(projectId)
    setError('')
    setNotice('')
    try {
      const data = await request<{ checks: ManualCheckResult[] }>(`/checks/run/${projectId}`, {
        method: 'POST',
      })
      const feedback = formatManualCheckNotice(data.checks ?? [], dashboard?.endpoints ?? [])
      setNoticeTone(feedback.tone)
      setNotice(feedback.message)
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not run checks')
    } finally {
      setRunningProject('')
    }
  }

  if (!token) {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <a className="brand brand-light" href="/">
            ◈ API Sentinel
          </a>
          <span className="eyebrow">API RELIABILITY, AT A GLANCE</span>
          <h1>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
          <p className="muted">Monitor your endpoints and catch failures early.</p>
          <form onSubmit={authenticate} className="stack">
            <label>
              Email
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label>
              Password
              <input
                type="password"
                minLength={8}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>
          <p className="switch">
            {mode === 'login' ? 'New to Sentinel?' : 'Already have an account?'}{' '}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setMode(mode === 'login' ? 'register' : 'login')
                setError('')
              }}
            >
              {mode === 'login' ? 'Create an account' : 'Sign in'}
            </button>
          </p>
        </section>
      </main>
    )
  }

  if (!dashboard) {
    return (
      <main className="auth-page">
        <section className="auth-card dashboard-load">
          <a className="brand brand-light" href="#overview" onClick={(e) => e.preventDefault()}>
            ◈ API Sentinel
          </a>
          <h1>{dashboardLoading ? 'Loading your dashboard' : 'Dashboard unavailable'}</h1>
          <p className="muted">
            {dashboardLoading
              ? slowLoad
                ? 'Waking up the monitoring server — this can take up to 30 seconds on free hosting.'
                : 'Fetching your monitoring data…'
              : error || 'Your monitoring data could not be loaded.'}
          </p>
          {!dashboardLoading && (
            <div className="dashboard-load-actions">
              <button type="button" className="primary" onClick={() => void refresh()}>
                Try again
              </button>
              <button type="button" className="outline" onClick={logout}>
                Sign out
              </button>
            </div>
          )}
        </section>
      </main>
    )
  }

  const { summary } = dashboard
  const issueCount = getIssueCount(summary, dashboard.endpoints)
  const title = VIEW_TITLES[view]

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-top">
          <a
            className="brand"
            href="#overview"
            onClick={(event) => {
              event.preventDefault()
              switchView('overview')
            }}
          >
            ◈ API Sentinel
          </a>
          <button type="button" className="mobile-logout" onClick={logout}>
            Sign out
          </button>
        </div>

        <div className="nav-label">WORKSPACE</div>
        <nav aria-label="Primary">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-item ${view === item.key ? 'active' : ''}`}
              aria-current={view === item.key ? 'page' : undefined}
              onClick={() => switchView(item.key)}
            >
              <span className="nav-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="nav-text">{item.label}</span>
              {item.key === 'alerts' && summary.anomalies > 0 && (
                <b className="nav-count">{summary.anomalies}</b>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div>
            <span className="pulse" />
            Monitoring active
          </div>
          {user?.email && (
            <div className="sidebar-user" title={user.email}>
              {user.email}
            </div>
          )}
          <button type="button" className="logout" onClick={logout}>
            Sign out
          </button>
        </div>
      </aside>

      <section className="content">
        <header className="topbar">
          <div>
            <span className="eyebrow">MONITORING</span>
            <h1>{title}</h1>
          </div>
          <button type="button" className="primary" onClick={() => switchView('projects')}>
            ＋ Add project
          </button>
        </header>

        {error && (
          <div className="error banner banner-row" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="banner-dismiss"
              aria-label="Dismiss error"
              onClick={() => setError('')}
            >
              ×
            </button>
          </div>
        )}

        {notice && (
          <div className={`result banner banner-row ${noticeTone}`} role="status">
            <span>{notice}</span>
            <button
              type="button"
              className="banner-dismiss"
              aria-label="Dismiss notice"
              onClick={() => setNotice('')}
            >
              ×
            </button>
          </div>
        )}

        {view === 'overview' && (
          <>
            <section className="welcome">
              <div>
                <span className="eyebrow">YOUR API HEALTH</span>
                <h2>Everything in one place.</h2>
                <p>Checks run automatically every 30 seconds.</p>
              </div>
              <div className="welcome-mark" aria-hidden="true">
                ◈
              </div>
            </section>

            <section className="stats stats-six" aria-label="Monitoring summary">
              <Stat label="PROJECTS" value={summary.projects} icon="◫" />
              <Stat label="ENDPOINTS" value={summary.endpoints} icon="⌁" />
              <Stat label="OPERATIONAL" value={summary.up} icon="✓" tone="green" />
              <Stat label="ISSUES & ANOMALIES" value={issueCount} icon="!" tone="orange" />
              <Stat label="UPTIME" value={formatUptime(summary.uptimePercent)} icon="%" tone="green" />
              <Stat label="AVG. RESPONSE" value={`${summary.averageLatencyMs} ms`} icon="↗" />
            </section>

            <section className="panel">
              <PanelHead
                title="Endpoint health"
                subtitle="Latest status from your monitored APIs"
                action={
                  <button
                    type="button"
                    className="subtle"
                    disabled={isRefreshing}
                    onClick={() => void refresh()}
                  >
                    {isRefreshing ? 'Refreshing…' : '↻ Refresh'}
                  </button>
                }
              />
              {!dashboard.endpoints.length ? (
                <Empty
                  title="No endpoints yet"
                  description="Add a project and endpoint to begin monitoring."
                  action={
                    <button
                      type="button"
                      className="primary"
                      onClick={() => switchView('projects')}
                    >
                      Add your first project
                    </button>
                  }
                />
              ) : (
                <EndpointTable endpoints={dashboard.endpoints.slice(0, 8)} />
              )}
            </section>

            <section className="panel lower-panel">
              <PanelHead
                title="Recent activity"
                subtitle="The latest monitoring checks"
                action={
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => switchView('history')}
                  >
                    View history →
                  </button>
                }
              />
              <HistoryTable rows={history.slice(0, 5)} endpoints={dashboard.endpoints} />
            </section>
          </>
        )}

        {view === 'projects' && (
          <ProjectView
            projects={dashboard.projects}
            endpoints={dashboard.endpoints}
            request={request}
            refresh={refresh}
            busy={busy}
            setBusy={setBusy}
            setError={setError}
            onRunChecks={runProjectChecks}
            runningProject={runningProject}
          />
        )}

        {view === 'endpoints' && (
          <EndpointsView
            projects={dashboard.projects}
            endpoints={dashboard.endpoints}
            isRefreshing={isRefreshing}
            onRefresh={() => void refresh()}
            onManageProjects={() => switchView('projects')}
          />
        )}

        {view === 'history' && (
          <HistoryView
            projects={dashboard.projects}
            endpoints={dashboard.endpoints}
            request={request}
            refreshKey={refreshKey}
          />
        )}

        {view === 'alerts' && (
          <AlertsView
            projects={dashboard.projects}
            history={history}
            endpoints={dashboard.endpoints}
          />
        )}

        <footer>
          API Sentinel <span>·</span> Automatic checks every 30 seconds
        </footer>
      </section>
    </main>
  )
}

export default App
