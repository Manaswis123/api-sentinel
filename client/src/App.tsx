import { useCallback, useEffect, useState, type FormEvent } from 'react'
import './App.css'

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:5000/api'
type Endpoint = { _id: string; path: string; method: string; projectName: string; url: string; latest?: { status: number; latency: number; success: boolean; anomaly: boolean; checkedAt: string } }
type Summary = { projects: number; endpoints: number; up: number; down: number; anomalies: number; averageLatencyMs: number }
type Dashboard = { summary: Summary; endpoints: Endpoint[] }

function App() {
  const [token, setToken] = useState(() => localStorage.getItem('sentinel-token') ?? '')
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(false)

  const request = useCallback(async (path: string, options: RequestInit = {}) => {
    const response = await fetch(`${API}${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers } })
    const data = await response.json()
    if (!response.ok) throw new Error(data.message || 'Request failed')
    return data
  }, [token])
  const refresh = useCallback(async () => {
    if (!token) return
    try { setDashboard(await request('/projects/dashboard/summary')) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load dashboard') }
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
      localStorage.setItem('sentinel-token', data.token); setToken(data.token)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Authentication failed') }
    finally { setBusy(false) }
  }
  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('')
    const form = new FormData(event.currentTarget)
    try {
      await request('/projects', { method: 'POST', body: JSON.stringify({ name: form.get('name'), baseUrl: form.get('baseUrl'), description: form.get('description') }) })
      setShowCreate(false); await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not add monitor') }
    finally { setBusy(false) }
  }
  function logout() { localStorage.removeItem('sentinel-token'); setToken(''); setDashboard(null) }

  if (!token) return <main className="auth-page"><section className="auth-card"><a className="brand" href="/">◈ API Sentinel</a><span className="eyebrow">API RELIABILITY, AT A GLANCE</span><h1>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1><p className="muted">Monitor your endpoints and catch failures early.</p><form onSubmit={authenticate} className="stack"><label>Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label><label>Password<input type="password" minLength={8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>{error && <p className="error">{error}</p>}<button className="primary" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button></form><p className="switch">{mode === 'login' ? 'New to Sentinel?' : 'Already have an account?'} <button className="text-button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError('') }}>{mode === 'login' ? 'Create an account' : 'Sign in'}</button></p></section></main>

  const summary = dashboard?.summary
  return <main className="app-shell"><aside className="sidebar"><a className="brand" href="/">◈ API Sentinel</a><div className="nav-label">WORKSPACE</div><a className="nav-item active" href="#overview">▦ <span>Overview</span></a><a className="nav-item" href="#monitors">◎ <span>Monitors</span></a><div className="sidebar-bottom"><span className="pulse" /> All systems monitoring <button className="logout" onClick={logout}>Sign out</button></div></aside><section className="content"><header className="topbar"><div><span className="eyebrow">MONITORING</span><h1>Overview</h1></div><button className="primary" onClick={() => { setError(''); setShowCreate(true) }}>＋ Add monitor</button></header>{error && <p className="error banner">{error}</p>}<section className="welcome"><div><span className="eyebrow">YOUR API HEALTH</span><h2>Everything in one place.</h2><p>Checks run automatically every 30 seconds.</p></div><div className="welcome-mark">◈</div></section><section className="stats"><Stat label="MONITORS" value={summary?.endpoints ?? 0} icon="◎" /><Stat label="OPERATIONAL" value={summary?.up ?? 0} icon="✓" tone="green" /><Stat label="ISSUES" value={(summary?.down ?? 0) + (summary?.anomalies ?? 0)} icon="!" tone="orange" /><Stat label="AVG. RESPONSE" value={`${summary?.averageLatencyMs ?? 0} ms`} icon="↗" /></section><section id="monitors" className="panel"><div className="panel-head"><div><h2>Your monitors</h2><p className="muted">Live status of tracked API endpoints</p></div><button className="subtle" onClick={() => void refresh()}>↻ Refresh</button></div>{!dashboard?.endpoints.length ? <div className="empty"><div className="empty-icon">◎</div><h3>No monitors yet</h3><p>Add an API URL to start checking its availability.</p><button className="primary" onClick={() => setShowCreate(true)}>Add your first monitor</button></div> : <div className="table-wrap"><table><thead><tr><th>ENDPOINT</th><th>STATUS</th><th>RESPONSE</th><th>LAST CHECK</th></tr></thead><tbody>{dashboard.endpoints.map((endpoint) => <tr key={endpoint._id}><td><strong>{endpoint.projectName}</strong><span className="endpoint-url">{endpoint.method} · {endpoint.url}</span></td><td><span className={`badge ${endpoint.latest?.success ? 'ok' : endpoint.latest ? 'bad' : 'pending'}`}><i />{endpoint.latest ? endpoint.latest.success ? 'Operational' : 'Down' : 'Waiting'}</span>{endpoint.latest?.anomaly && <span className="anomaly">Anomaly</span>}</td><td>{endpoint.latest ? `${endpoint.latest.latency} ms` : '—'}</td><td>{endpoint.latest ? new Date(endpoint.latest.checkedAt).toLocaleTimeString() : 'Waiting for first check'}</td></tr>)}</tbody></table></div>}</section><footer>API Sentinel <span>·</span> Automatic checks every 30 seconds</footer></section>{showCreate && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCreate(false) }}><section className="modal"><button className="close" aria-label="Close" onClick={() => setShowCreate(false)}>×</button><span className="eyebrow">NEW MONITOR</span><h2>Track an API</h2><p className="muted">We’ll check the URL every 30 seconds and expect an HTTP 200 response.</p><form className="stack" onSubmit={createProject}><label>Monitor name<input name="name" placeholder="Production API" required maxLength={100} /></label><label>Base URL<input name="baseUrl" type="url" placeholder="https://api.example.com/health" required /></label><label>Description <span className="optional">(optional)</span><input name="description" placeholder="What does this endpoint do?" maxLength={500} /></label>{error && <p className="error">{error}</p>}<button className="primary" disabled={busy}>{busy ? 'Adding…' : 'Start monitoring'}</button></form></section></div>}</main>
}

function Stat({ label, value, icon, tone = '' }: { label: string; value: string | number; icon: string; tone?: string }) { return <article className="stat"><div className={`stat-icon ${tone}`}>{icon}</div><span>{label}</span><strong>{value}</strong></article> }
export default App
