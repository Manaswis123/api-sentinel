import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import './App.css'

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:5000/api'
type Check = { _id: string; status: number; latency: number; success: boolean; anomaly: boolean; anomalyReasons?: string[]; checkedAt: string; endpoint?: string }
type Endpoint = { _id: string; path: string; method: string; project: string; projectName: string; url: string; latest?: Check }
type Project = { _id: string; name: string; description?: string; baseUrl: string; expectedStatus: number; active: boolean; createdAt: string }
type Summary = { projects: number; endpoints: number; up: number; down: number; anomalies: number; averageLatencyMs: number }
type Dashboard = { summary: Summary; projects: Project[]; endpoints: Endpoint[] }
type View = 'overview' | 'projects' | 'endpoints' | 'history' | 'alerts'

function App() {
  const [token, setToken] = useState(() => localStorage.getItem('sentinel-token') ?? '')
  const [dashboardLoading, setDashboardLoading] = useState(() => Boolean(localStorage.getItem('sentinel-token')))
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [history, setHistory] = useState<Check[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'success' | 'warning'>('success')
  const [busy, setBusy] = useState(false)
  const [runningProject, setRunningProject] = useState('')
  const [view, setView] = useState<View>('overview')

  const request = useCallback(async (path: string, options: RequestInit = {}) => {
    const response = await fetch(`${API}${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers } })
    const data = await response.json()
    if (!response.ok) {
      if (token && response.status === 401) {
        localStorage.removeItem('sentinel-token'); setToken(''); setDashboard(null); setHistory([])
      }
      throw new Error(data.message || 'Request failed')
    }
    return data
  }, [token])
  const refresh = useCallback(async () => {
    if (!token) return
    setDashboardLoading(true)
    try {
      const [nextDashboard, nextHistory] = await Promise.all([request('/projects/dashboard/summary'), request('/projects/dashboard/history')])
      setDashboard(nextDashboard)
      setHistory(nextHistory.results ?? [])
      setError('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load dashboard') }
    finally { setDashboardLoading(false) }
  }, [request, token])
  useEffect(() => {
    const initialRefresh = window.setTimeout(() => void refresh(), 0)
    if (!token) return
    const timer = window.setInterval(() => void refresh(), 15_000)
    return () => { window.clearTimeout(initialRefresh); window.clearInterval(timer) }
  }, [refresh, token])

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const data = await request(`/auth/${mode}`, { method: 'POST', body: JSON.stringify({ email, password }) })
      localStorage.setItem('sentinel-token', data.token); setDashboardLoading(true); setToken(data.token)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Authentication failed') }
    finally { setBusy(false) }
  }
  async function runProjectChecks(projectId: string) {
    setRunningProject(projectId); setError(''); setNotice('')
    try {
      const data = await request(`/checks/run/${projectId}`, { method: 'POST' })
      const checks = data.checks as { endpointId: string; success: boolean; skipped?: boolean; status?: number; error?: string | null }[]
      const failed = checks.filter(check => !check.success && !check.skipped)
      const healthy = checks.filter(check => check.success).length
      const skipped = checks.filter(check => check.skipped).length
      const failures = failed.map(check => `${check.endpointId}: ${check.error || `HTTP ${check.status || 'check failed'}`}`).join(' · ')
      setNoticeTone(failed.length ? 'warning' : 'success')
      setNotice(checks.length ? `Run finished: ${healthy} healthy, ${failed.length} failed, ${skipped} skipped.${failures ? ` ${failures}` : ''}` : 'This project has no endpoints to check.')
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not run checks') }
    finally { setRunningProject('') }
  }
  function logout() { localStorage.removeItem('sentinel-token'); setToken(''); setDashboard(null); setHistory([]); setDashboardLoading(false) }

  if (!token) return <main className="auth-page"><section className="auth-card"><a className="brand brand-light" href="/">◈ API Sentinel</a><span className="eyebrow">API RELIABILITY, AT A GLANCE</span><h1>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1><p className="muted">Monitor your endpoints and catch failures early.</p><form onSubmit={authenticate} className="stack"><label>Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label><label>Password<input type="password" minLength={8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>{error && <p className="error">{error}</p>}<button className="primary" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button></form><p className="switch">{mode === 'login' ? 'New to Sentinel?' : 'Already have an account?'} <button className="text-button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError('') }}>{mode === 'login' ? 'Create an account' : 'Sign in'}</button></p></section></main>

  if (!dashboard) return <main className="auth-page"><section className="auth-card dashboard-load"><a className="brand brand-light" href="#overview">◈ API Sentinel</a><h1>{dashboardLoading ? 'Loading your dashboard' : 'Dashboard unavailable'}</h1><p className="muted">{dashboardLoading ? 'Fetching your monitoring data…' : error || 'Your monitoring data could not be loaded.'}</p>{!dashboardLoading && <button className="primary" onClick={() => void refresh()}>Try again</button>}</section></main>

  const summary = dashboard.summary
  const title = { overview: 'Overview', projects: 'Projects', endpoints: 'Endpoints', history: 'Monitoring history', alerts: 'Anomaly alerts' }[view]
  const nav: { key: View; icon: string; label: string }[] = [
    { key: 'overview', icon: '▦', label: 'Overview' }, { key: 'projects', icon: '◫', label: 'Projects' },
    { key: 'endpoints', icon: '⌁', label: 'Endpoints' }, { key: 'history', icon: '◷', label: 'History' }, { key: 'alerts', icon: '△', label: 'Anomalies' },
  ]
  return <main className="app-shell"><aside className="sidebar"><a className="brand" href="#overview" onClick={() => setView('overview')}>◈ API Sentinel</a><div className="nav-label">WORKSPACE</div><nav>{nav.map(item => <button key={item.key} className={`nav-item ${view === item.key ? 'active' : ''}`} onClick={() => setView(item.key)}><span className="nav-icon">{item.icon}</span><span>{item.label}</span>{item.key === 'alerts' && (summary?.anomalies ?? 0) > 0 && <b className="nav-count">{summary?.anomalies}</b>}</button>)}</nav><div className="sidebar-bottom"><span className="pulse" /> Monitoring active<button className="logout" onClick={logout}>Sign out</button></div></aside><section className="content"><header className="topbar"><div><span className="eyebrow">MONITORING</span><h1>{title}</h1></div><button className="primary" onClick={() => setView('projects')}>＋ Add project</button></header>{error && <p className="error banner">{error}</p>}{notice && <p className={`result banner ${noticeTone}`}>{notice}</p>}
    {view === 'overview' && <><section className="welcome"><div><span className="eyebrow">YOUR API HEALTH</span><h2>Everything in one place.</h2><p>Checks run automatically every 30 seconds.</p></div><div className="welcome-mark">◈</div></section><section className="stats"><Stat label="PROJECTS" value={summary.projects} icon="◫" /><Stat label="ENDPOINTS" value={summary.endpoints} icon="⌁" /><Stat label="OPERATIONAL" value={summary.up} icon="✓" tone="green" /><Stat label="ISSUES & ANOMALIES" value={summary.down + summary.anomalies} icon="!" tone="orange" /><Stat label="AVG. RESPONSE" value={`${summary.averageLatencyMs} ms`} icon="↗" /></section><section className="panel"><PanelHead title="Endpoint health" subtitle="Latest status from your monitored APIs" action={<button className="subtle" onClick={() => void refresh()}>↻ Refresh</button>} />{!dashboard.endpoints.length ? <Empty title="No endpoints yet" description="Add a project and endpoint to begin monitoring." action={<button className="primary" onClick={() => setView('projects')}>Add your first project</button>} /> : <EndpointTable endpoints={dashboard.endpoints.slice(0, 8)} />}</section><section className="panel lower-panel"><PanelHead title="Recent activity" subtitle="The latest monitoring checks" action={<button className="link-button" onClick={() => setView('history')}>View history →</button>} /><HistoryTable rows={history.slice(0, 5)} endpoints={dashboard.endpoints} /></section></>}
    {view === 'projects' && <ProjectView projects={dashboard.projects} endpoints={dashboard.endpoints} request={request} refresh={refresh} busy={busy} setBusy={setBusy} setError={setError} onRunChecks={runProjectChecks} runningProject={runningProject} />}
    {view === 'endpoints' && <section className="panel"><PanelHead title="All endpoints" subtitle="Live status across every project" action={<button className="subtle" onClick={() => void refresh()}>↻ Refresh</button>} />{!dashboard.endpoints.length ? <Empty title="No endpoints yet" description="Create a project to add your first endpoint." action={<button className="primary" onClick={() => setView('projects')}>Manage projects</button>} /> : <EndpointTable endpoints={dashboard.endpoints} />}</section>}
    {view === 'history' && <HistoryView rows={history} endpoints={dashboard.endpoints} />}
    {view === 'alerts' && <AlertsView rows={history.filter(row => row.anomaly)} endpoints={dashboard.endpoints} />}
    <footer>API Sentinel <span>·</span> Automatic checks every 30 seconds</footer></section></main>
}

function Stat({ label, value, icon, tone = '' }: { label: string; value: string | number; icon: string; tone?: string }) { return <article className="stat"><div className={`stat-icon ${tone}`}>{icon}</div><span>{label}</span><strong>{value}</strong></article> }
function PanelHead({ title, subtitle, action }: { title: string; subtitle: string; action?: ReactNode }) { return <div className="panel-head"><div><h2>{title}</h2><p className="muted">{subtitle}</p></div>{action}</div> }
function Empty({ title, description, action }: { title: string; description: string; action: ReactNode }) { return <div className="empty"><div className="empty-icon">⌁</div><h3>{title}</h3><p>{description}</p>{action}</div> }
function EndpointTable({ endpoints, onEdit, onDelete }: { endpoints: Endpoint[]; onEdit?: (endpoint: Endpoint) => void; onDelete?: (endpoint: Endpoint) => void }) { return <div className="table-wrap"><table><thead><tr><th>ENDPOINT</th><th>STATUS</th><th>RESPONSE</th><th>LAST CHECK</th>{onEdit && <th>ACTIONS</th>}</tr></thead><tbody>{endpoints.map(endpoint => <tr key={endpoint._id}><td><strong>{endpoint.projectName}</strong><span className="endpoint-url">{endpoint.method} · {endpoint.url}</span></td><td><StatusBadge check={endpoint.latest} /></td><td>{endpoint.latest ? `${endpoint.latest.latency} ms` : '—'}</td><td>{endpoint.latest ? new Date(endpoint.latest.checkedAt).toLocaleString() : 'Waiting for first check'}</td>{onEdit && <td className="row-actions"><button className="link-button" onClick={() => onEdit(endpoint)}>Edit</button><button className="link-button danger-link" onClick={() => onDelete?.(endpoint)}>Delete</button></td>}</tr>)}</tbody></table></div> }
function StatusBadge({ check }: { check?: Check }) { return <><span className={`badge ${check?.success ? 'ok' : check ? 'bad' : 'pending'}`}><i />{check ? check.success ? 'Operational' : 'Down' : 'Waiting'}</span>{check?.anomaly && <span className="anomaly">Anomaly</span>}</> }
function HistoryTable({ rows, endpoints }: { rows: Check[]; endpoints: Endpoint[] }) { const endpointNames = new Map(endpoints.map(endpoint => [endpoint._id, `${endpoint.projectName} ${endpoint.method} ${endpoint.path}`])); return !rows.length ? <div className="empty compact"><p>No monitoring checks have been recorded yet.</p></div> : <div className="table-wrap"><table><thead><tr><th>TIME</th><th>ENDPOINT</th><th>RESULT</th><th>STATUS CODE</th><th>LATENCY</th></tr></thead><tbody>{rows.map(row => <tr key={row._id}><td>{new Date(row.checkedAt).toLocaleString()}</td><td>{endpointNames.get(row.endpoint ?? '') ?? 'Monitored endpoint'}</td><td><StatusBadge check={row} /></td><td>{row.status || 'No response'}</td><td>{row.latency} ms</td></tr>)}</tbody></table></div> }

function ProjectView({ projects, endpoints, request, refresh, busy, setBusy, setError, onRunChecks, runningProject }: { projects: Project[]; endpoints: Endpoint[]; request: (path: string, options?: RequestInit) => Promise<unknown>; refresh: () => Promise<void>; busy: boolean; setBusy: (value: boolean) => void; setError: (value: string) => void; onRunChecks: (projectId: string) => Promise<void>; runningProject: string }) {
  const [selectedProject, setSelectedProject] = useState('')
  const [projectToEdit, setProjectToEdit] = useState<Project | null>(null)
  const [endpointToEdit, setEndpointToEdit] = useState<Endpoint | null>(null)
  const [addingEndpoint, setAddingEndpoint] = useState(false)

  async function saveProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('')
    const form = new FormData(event.currentTarget)
    const body = { name: form.get('name'), baseUrl: form.get('baseUrl'), description: form.get('description'), expectedStatus: Number(form.get('expectedStatus')), active: form.get('active') === 'true' }
    try {
      await request(projectToEdit?._id ? `/projects/${projectToEdit._id}` : '/projects', { method: projectToEdit?._id ? 'PATCH' : 'POST', body: JSON.stringify(body) })
      setProjectToEdit(null); await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save project') }
    finally { setBusy(false) }
  }
  async function deleteProject(project: Project) {
    if (!window.confirm(`Delete ${project.name} and its monitoring history?`)) return
    setBusy(true); setError('')
    try { await request(`/projects/${project._id}`, { method: 'DELETE' }); await refresh() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not delete project') }
    finally { setBusy(false) }
  }
  async function saveEndpoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('')
    const form = new FormData(event.currentTarget)
    const body = { path: form.get('path'), method: form.get('method') }
    const path = endpointToEdit ? `/projects/endpoints/${endpointToEdit._id}` : `/projects/${selectedProject}/endpoints`
    try {
      await request(path, { method: endpointToEdit ? 'PATCH' : 'POST', body: JSON.stringify(body) })
      setAddingEndpoint(false); setEndpointToEdit(null); await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save endpoint') }
    finally { setBusy(false) }
  }
  async function deleteEndpoint(endpoint: Endpoint) {
    if (!window.confirm(`Delete ${endpoint.method} ${endpoint.path} and its monitoring history?`)) return
    setBusy(true); setError('')
    try { await request(`/projects/endpoints/${endpoint._id}`, { method: 'DELETE' }); await refresh() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not delete endpoint') }
    finally { setBusy(false) }
  }

  return <>
    <section className="panel"><PanelHead title="Your projects" subtitle="Group API endpoints by service or environment" action={<button className="primary small-button" onClick={() => { setError(''); setProjectToEdit(null); setProjectToEdit({ _id: '', name: '', baseUrl: '', expectedStatus: 200, active: true, createdAt: '' }) }}>＋ New project</button>} />
      {!projects.length ? <Empty title="No projects yet" description="Create a project to start monitoring an API." action={<button className="primary" onClick={() => setProjectToEdit({ _id: '', name: '', baseUrl: '', expectedStatus: 200, active: true, createdAt: '' })}>Create project</button>} /> : <div className="project-grid">{projects.map(project => {
        const projectEndpoints = endpoints.filter(endpoint => endpoint.project === project._id)
        return <article className="project-card" key={project._id}><div className="project-card-top"><span className="project-symbol">◫</span><span className={`project-state ${project.active ? 'enabled' : ''}`}>{project.active ? 'Active' : 'Paused'}</span></div><h3>{project.name}</h3><p className="project-url">{project.baseUrl}</p>{project.description && <p className="project-description">{project.description}</p>}<div className="project-card-meta"><span>{projectEndpoints.length} endpoint{projectEndpoints.length === 1 ? '' : 's'}</span><span>Expected HTTP {project.expectedStatus}</span></div><div className="project-actions"><button className="outline" onClick={() => { setSelectedProject(project._id); setEndpointToEdit(null); setAddingEndpoint(true) }}>＋ Add endpoint</button><button className="primary" disabled={runningProject === project._id || !projectEndpoints.length} onClick={() => void onRunChecks(project._id)}>{runningProject === project._id ? 'Checking…' : 'Run checks'}</button></div><div className="project-actions project-actions-secondary"><button className="link-button" onClick={() => setProjectToEdit(project)}>Edit project</button><button className="link-button danger-link" onClick={() => void deleteProject(project)}>Delete project</button></div></article>
      })}</div>}
    </section>
    <section className="panel lower-panel"><PanelHead title="Endpoints by project" subtitle="Configured paths and current health" />{endpoints.length ? <EndpointTable endpoints={endpoints} onEdit={setEndpointToEdit} onDelete={endpoint => void deleteEndpoint(endpoint)} /> : <div className="empty compact"><p>Add an endpoint to a project to see it here.</p></div>}</section>
    {projectToEdit && <Modal title={projectToEdit._id ? 'Edit project' : 'Create a project'} eyebrow="PROJECT SETTINGS" onClose={() => setProjectToEdit(null)}><p className="muted modal-copy">{projectToEdit._id ? 'Update project details and its monitored base URL.' : 'A GET check for / will be created automatically.'}</p><form className="stack" onSubmit={saveProject}><label>Project name<input name="name" defaultValue={projectToEdit.name} placeholder="Production API" required maxLength={100} /></label><label>Base URL<input name="baseUrl" type="url" defaultValue={projectToEdit.baseUrl} placeholder="https://api.example.com" required /></label><label>Description <span className="optional">(optional)</span><input name="description" defaultValue={projectToEdit.description ?? ''} placeholder="What does this service do?" maxLength={500} /></label><label>Expected HTTP status<input name="expectedStatus" type="number" defaultValue={projectToEdit.expectedStatus} min={100} max={599} required /></label><label>Monitoring status<select name="active" defaultValue={String(projectToEdit.active)}><option value="true">Active</option><option value="false">Paused</option></select></label><button className="primary" disabled={busy}>{busy ? 'Saving…' : projectToEdit._id ? 'Save project' : 'Create project'}</button></form></Modal>}
    {(addingEndpoint || endpointToEdit) && <Modal title={endpointToEdit ? 'Edit endpoint' : 'Add an endpoint'} eyebrow="ENDPOINT SETTINGS" onClose={() => { setAddingEndpoint(false); setEndpointToEdit(null) }}><p className="muted modal-copy">Configure a path to check every 30 seconds.</p><form className="stack" onSubmit={saveEndpoint}><label>Path<input name="path" placeholder="/health" defaultValue={endpointToEdit?.path ?? '/health'} required maxLength={500} /></label><label>HTTP method<select name="method" defaultValue={endpointToEdit?.method ?? 'GET'}><option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option></select></label><button className="primary" disabled={busy}>{busy ? 'Saving…' : endpointToEdit ? 'Save endpoint' : 'Add endpoint'}</button></form></Modal>}
  </>
}
function Modal({ title, eyebrow, onClose, children }: { title: string; eyebrow: string; onClose: () => void; children: ReactNode }) { return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}><section className="modal"><button className="close" aria-label="Close" onClick={onClose}>×</button><span className="eyebrow">{eyebrow}</span><h2>{title}</h2>{children}</section></div> }
function HistoryView({ rows, endpoints }: { rows: Check[]; endpoints: Endpoint[] }) { return <section className="panel"><PanelHead title="Monitoring history" subtitle="Up to 100 most recent checks across your endpoints" />{rows.length ? <><LatencyChart rows={rows.slice(0, 30).reverse()} /><HistoryTable rows={rows} endpoints={endpoints} /></> : <Empty title="No history yet" description="Monitoring results will appear after your first scheduled check." action={<span />} />}</section> }
function LatencyChart({ rows }: { rows: Check[] }) { const max = Math.max(...rows.map(row => row.latency), 1); return <div className="chart-section"><div className="chart-title"><div><strong>Response time</strong><span>Recent checks · milliseconds</span></div><span className="chart-key"><i /> Latency</span></div><div className="chart" role="img" aria-label="Response time chart for recent checks">{rows.map((row, index) => <div className="chart-column" key={row._id} title={`${new Date(row.checkedAt).toLocaleString()}: ${row.latency} ms`}><i className={row.anomaly || !row.success ? 'chart-alert' : ''} style={{ height: `${Math.max(5, (row.latency / max) * 100)}%` }} /><span>{index % Math.ceil(rows.length / 8) === 0 ? new Date(row.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span></div>)}</div></div> }
function AlertsView({ rows, endpoints }: { rows: Check[]; endpoints: Endpoint[] }) { const endpointNames = new Map(endpoints.map(endpoint => [endpoint._id, `${endpoint.projectName} ${endpoint.method} ${endpoint.path}`])); return <section className="panel"><PanelHead title="Anomaly alerts" subtitle="Checks flagged for unexpected status or slow response" />{rows.length ? <div className="alerts-list">{rows.map(row => <article className="alert-card" key={row._id}><span className="alert-icon">!</span><div className="alert-main"><strong>{endpointNames.get(row.endpoint ?? '') ?? 'Monitored endpoint'}</strong><span>{(row.anomalyReasons?.length ? row.anomalyReasons : [row.success ? 'Unusual response time detected' : `Unexpected HTTP status ${row.status || 'no response'}`]).join(' · ')}</span></div><div className="alert-meta"><b>{row.latency} ms</b><time>{new Date(row.checkedAt).toLocaleString()}</time></div></article>)}</div> : <Empty title="No anomalies detected" description="Your monitoring checks have not reported any anomalies." action={<span />} />}</section> }
export default App
