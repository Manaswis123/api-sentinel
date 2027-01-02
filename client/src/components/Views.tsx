import { useEffect, useState } from 'react'
import {
  filterEndpoints,
  getActiveAnomalies,
  getHistoricalAnomalies,
  paginateItems,
} from '../lib/monitoring.ts'
import type {
  Check,
  Endpoint,
  EndpointStatusFilter,
  HistoryStatusFilter,
  Pagination,
  Project,
  RequestFn,
} from '../types.ts'
import { Empty, EndpointTable, HistoryTable, PaginationControls, PanelHead } from './Tables.tsx'

const ENDPOINTS_PAGE_SIZE = 10
const HISTORY_PAGE_SIZE = 15

export function EndpointsView({
  projects,
  endpoints,
  isRefreshing,
  onRefresh,
  onManageProjects,
}: {
  projects: Project[]
  endpoints: Endpoint[]
  isRefreshing: boolean
  onRefresh: () => void
  onManageProjects: () => void
}) {
  const [projectFilter, setProjectFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<EndpointStatusFilter>('all')
  const [page, setPage] = useState(1)

  const filtered = filterEndpoints(endpoints, projectFilter, statusFilter)
  const paged = paginateItems(filtered, page, ENDPOINTS_PAGE_SIZE)

  return (
    <section className="panel">
      <PanelHead
        title="All endpoints"
        subtitle="Live status, uptime, and response time across every project"
        action={
          <button
            type="button"
            className="subtle"
            disabled={isRefreshing}
            onClick={onRefresh}
          >
            {isRefreshing ? 'Refreshing…' : '↻ Refresh'}
          </button>
        }
      />
      {!endpoints.length ? (
        <Empty
          title="No endpoints yet"
          description="Create a project to add your first endpoint."
          action={
            <button type="button" className="primary" onClick={onManageProjects}>
              Manage projects
            </button>
          }
        />
      ) : (
        <>
          <div className="filter-bar">
            <label>
              Project
              <select
                value={projectFilter}
                onChange={(event) => {
                  setProjectFilter(event.target.value)
                  setPage(1)
                }}
              >
                <option value="">All projects</option>
                {projects.map((project) => (
                  <option key={project._id} value={project._id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Status
              <select
                value={statusFilter}
                onChange={(event) => {
                  setStatusFilter(event.target.value as EndpointStatusFilter)
                  setPage(1)
                }}
              >
                <option value="all">All statuses</option>
                <option value="up">Operational</option>
                <option value="down">Down</option>
                <option value="anomaly">Anomaly</option>
                <option value="waiting">Waiting</option>
              </select>
            </label>
          </div>

          {paged.items.length ? (
            <>
              <EndpointTable endpoints={paged.items} />
              <PaginationControls
                page={paged.page}
                totalPages={paged.totalPages}
                total={paged.total}
                label="endpoints"
                onChange={setPage}
              />
            </>
          ) : (
            <div className="empty compact">
              <p>No endpoints match the selected filters.</p>
            </div>
          )}
        </>
      )}
    </section>
  )
}

export function HistoryView({
  projects,
  endpoints,
  request,
  refreshKey,
}: {
  projects: Project[]
  endpoints: Endpoint[]
  request: RequestFn
  refreshKey: number
}) {
  const [projectFilter, setProjectFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>('all')
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState<Check[]>([])
  const [pagination, setPagination] = useState<Pagination>({
    page: 1,
    limit: HISTORY_PAGE_SIZE,
    total: 0,
    totalPages: 1,
  })
  const [loading, setLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')

  useEffect(() => {
    let active = true
    const params = new URLSearchParams({
      page: String(page),
      limit: String(HISTORY_PAGE_SIZE),
      status: statusFilter,
    })
    if (projectFilter) params.set('projectId', projectFilter)

    const timer = window.setTimeout(() => {
      setLoading(true)
      setHistoryError('')
      void request<{ results?: Check[]; pagination?: Pagination }>(
        `/projects/dashboard/history?${params.toString()}`,
      )
        .then((data) => {
          if (!active) return
          setRows(data.results ?? [])
          setPagination(
            data.pagination ?? {
              page,
              limit: HISTORY_PAGE_SIZE,
              total: (data.results ?? []).length,
              totalPages: 1,
            },
          )
        })
        .catch((cause) => {
          if (!active) return
          setHistoryError(cause instanceof Error ? cause.message : 'Could not load history')
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }, 0)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [page, projectFilter, refreshKey, request, statusFilter])

  return (
    <section className="panel">
      <PanelHead
        title="Monitoring history"
        subtitle="Paginated monitoring checks from stored history"
      />
      <div className="filter-bar">
        <label>
          Project
          <select
            value={projectFilter}
            onChange={(event) => {
              setProjectFilter(event.target.value)
              setPage(1)
            }}
          >
            <option value="">All projects</option>
            {projects.map((project) => (
              <option key={project._id} value={project._id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Result
          <select
            value={statusFilter}
            onChange={(event) => {
              setStatusFilter(event.target.value as HistoryStatusFilter)
              setPage(1)
            }}
          >
            <option value="all">All results</option>
            <option value="up">Operational</option>
            <option value="down">Down</option>
            <option value="anomaly">Anomaly</option>
          </select>
        </label>
        {loading && <span className="filter-loading">Loading…</span>}
      </div>

      {historyError && (
        <p className="error banner" style={{ margin: '12px 20px 0' }} role="alert">
          {historyError}
        </p>
      )}

      {rows.length ? (
        <>
          <LatencyChart rows={[...rows].reverse()} />
          <HistoryTable rows={rows} endpoints={endpoints} />
          <PaginationControls
            page={pagination.page}
            totalPages={pagination.totalPages}
            total={pagination.total}
            label="checks"
            onChange={setPage}
          />
        </>
      ) : !loading ? (
        <Empty
          title={projectFilter || statusFilter !== 'all' ? 'No matching checks' : 'No history yet'}
          description={
            projectFilter || statusFilter !== 'all'
              ? 'Try clearing the project or result filter.'
              : 'Monitoring results will appear after your first scheduled check.'
          }
        />
      ) : null}
    </section>
  )
}

function LatencyChart({ rows }: { rows: Check[] }) {
  const max = Math.max(...rows.map((row) => row.latency), 1)
  const labelStep = Math.max(1, Math.ceil(rows.length / 8))

  return (
    <div className="chart-section">
      <div className="chart-title">
        <div>
          <strong>Response time</strong>
          <span>Current page checks · milliseconds (peak {max} ms)</span>
        </div>
        <span className="chart-key">
          <i /> Latency
        </span>
      </div>
      <div className="chart" role="img" aria-label="Response time chart for recent checks">
        {rows.map((row, index) => (
          <div
            className="chart-column"
            key={row._id}
            title={`${new Date(row.checkedAt).toLocaleString()}: ${row.latency} ms${row.error ? ` — ${row.error}` : ''}`}
          >
            <i
              className={row.anomaly || !row.success ? 'chart-alert' : ''}
              style={{ height: `${Math.max(5, (row.latency / max) * 100)}%` }}
            />
            <span>
              {index % labelStep === 0
                ? new Date(row.checkedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function AlertList({
  rows,
  endpointNames,
}: {
  rows: Check[]
  endpointNames: Map<string, string>
}) {
  return (
    <div className="alerts-list">
      {rows.map((row) => {
        const detail = row.anomalyReasons?.length
          ? row.anomalyReasons.join(' · ')
          : row.error?.trim()
            ? row.error.trim()
            : row.success
              ? 'Unusual response time detected'
              : `Unexpected HTTP status ${row.status || 'no response'}`

        return (
          <article className="alert-card" key={row._id}>
            <span className="alert-icon">!</span>
            <div className="alert-main">
              <strong>{endpointNames.get(row.endpoint ?? '') ?? 'Monitored endpoint'}</strong>
              <span>{detail}</span>
            </div>
            <div className="alert-meta">
              <b>{row.latency} ms</b>
              <time>{new Date(row.checkedAt).toLocaleString()}</time>
            </div>
          </article>
        )
      })}
    </div>
  )
}

export function AlertsView({
  projects,
  history,
  endpoints,
}: {
  projects: Project[]
  history: Check[]
  endpoints: Endpoint[]
}) {
  const [projectFilter, setProjectFilter] = useState('')
  const scopedEndpoints = projectFilter
    ? endpoints.filter((endpoint) => endpoint.project === projectFilter)
    : endpoints
  const scopedEndpointIds = new Set(scopedEndpoints.map((endpoint) => endpoint._id))
  const endpointNames = new Map(
    endpoints.map((endpoint) => [
      endpoint._id,
      `${endpoint.projectName} ${endpoint.method} ${endpoint.path}`,
    ]),
  )
  const activeAnomalies = getActiveAnomalies(scopedEndpoints)
  const historicalAnomalies = getHistoricalAnomalies(
    projectFilter ? history.filter((row) => scopedEndpointIds.has(row.endpoint ?? '')) : history,
  )

  return (
    <>
      <section className="panel">
        <PanelHead
          title="Active anomalies"
          subtitle={`${activeAnomalies.length} endpoint${activeAnomalies.length === 1 ? '' : 's'} currently flagged on latest check`}
        />
        <div className="filter-bar">
          <label>
            Project
            <select
              value={projectFilter}
              onChange={(event) => setProjectFilter(event.target.value)}
            >
              <option value="">All projects</option>
              {projects.map((project) => (
                <option key={project._id} value={project._id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {activeAnomalies.length ? (
          <AlertList rows={activeAnomalies} endpointNames={endpointNames} />
        ) : (
          <Empty
            title="No active anomalies"
            description="All endpoints matching this selection look healthy on their latest check."
          />
        )}
      </section>

      <section className="panel lower-panel">
        <PanelHead
          title="Recent historical anomalies"
          subtitle={`${historicalAnomalies.length} flagged check${historicalAnomalies.length === 1 ? '' : 's'} in the latest 100 monitoring results`}
        />
        {historicalAnomalies.length ? (
          <AlertList rows={historicalAnomalies} endpointNames={endpointNames} />
        ) : (
          <div className="empty compact">
            <p>No anomalies recorded in recent monitoring history.</p>
          </div>
        )}
      </section>
    </>
  )
}
