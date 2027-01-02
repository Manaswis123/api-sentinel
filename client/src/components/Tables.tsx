import type { ReactNode } from 'react'
import { formatUptime, getLatencyTone } from '../lib/monitoring.ts'
import type { Check, Endpoint } from '../types.ts'
import { StatusBadge } from './StatusBadge.tsx'

export function Stat({
  label,
  value,
  icon,
  tone = '',
}: {
  label: string
  value: string | number
  icon: string
  tone?: string
}) {
  return (
    <article className="stat">
      <div className={`stat-icon ${tone}`}>{icon}</div>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  )
}

export function PanelHead({
  title,
  subtitle,
  action,
}: {
  title: string
  subtitle: string
  action?: ReactNode
}) {
  return (
    <div className="panel-head">
      <div>
        <h2>{title}</h2>
        <p className="muted">{subtitle}</p>
      </div>
      {action}
    </div>
  )
}

export function Empty({
  title,
  description,
  action,
}: {
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <div className="empty-icon">⌁</div>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  )
}

export function PaginationControls({
  page,
  totalPages,
  total,
  label,
  onChange,
}: {
  page: number
  totalPages: number
  total: number
  label: string
  onChange: (nextPage: number) => void
}) {
  if (totalPages <= 1 && total <= 10) return null

  return (
    <div className="pagination">
      <span className="pagination-meta">
        Page {page} of {totalPages} · {total} {label}
      </span>
      <div className="pagination-actions">
        <button
          type="button"
          className="subtle"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          ← Previous
        </button>
        <button
          type="button"
          className="subtle"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
        >
          Next →
        </button>
      </div>
    </div>
  )
}

export function EndpointTable({
  endpoints,
  onEdit,
  onDelete,
}: {
  endpoints: Endpoint[]
  onEdit?: (endpoint: Endpoint) => void
  onDelete?: (endpoint: Endpoint) => void
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>ENDPOINT</th>
            <th>STATUS</th>
            <th>UPTIME</th>
            <th>RESPONSE</th>
            <th>LAST CHECK</th>
            {onEdit && <th>ACTIONS</th>}
          </tr>
        </thead>
        <tbody>
          {endpoints.map((endpoint) => {
            const latencyTone = getLatencyTone(endpoint.latest?.latency)
            const headerCount = endpoint.headerCount ?? endpoint.headerNames?.length ?? 0

            return (
              <tr key={endpoint._id}>
                <td>
                  <strong>
                    {endpoint.projectName}
                    {headerCount > 0 && (
                      <span
                        className="header-pill"
                        title="Custom headers are encrypted at rest"
                      >
                        {headerCount} header{headerCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </strong>
                  <span className="endpoint-url">
                    {endpoint.method} · {endpoint.url}
                  </span>
                </td>
                <td>
                  <StatusBadge check={endpoint.latest} showError />
                </td>
                <td>
                  <span className="uptime-value">
                    {formatUptime(endpoint.uptimePercent)}
                  </span>
                </td>
                <td>
                  {endpoint.latest ? (
                    <span className={`latency-pill ${latencyTone}`}>
                      {endpoint.latest.latency} ms
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  {endpoint.latest
                    ? new Date(endpoint.latest.checkedAt).toLocaleString()
                    : 'Waiting for first check'}
                </td>
                {onEdit && (
                  <td className="row-actions">
                    <button type="button" className="link-button" onClick={() => onEdit(endpoint)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="link-button danger-link"
                      onClick={() => onDelete?.(endpoint)}
                    >
                      Delete
                    </button>
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function HistoryTable({ rows, endpoints }: { rows: Check[]; endpoints: Endpoint[] }) {
  const endpointNames = new Map(
    endpoints.map((endpoint) => [
      endpoint._id,
      `${endpoint.projectName} ${endpoint.method} ${endpoint.path}`,
    ]),
  )

  if (!rows.length) {
    return (
      <div className="empty compact">
        <p>No monitoring checks match the current selection.</p>
      </div>
    )
  }

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>TIME</th>
            <th>ENDPOINT</th>
            <th>RESULT</th>
            <th>STATUS CODE</th>
            <th>LATENCY</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row._id}>
              <td>{new Date(row.checkedAt).toLocaleString()}</td>
              <td>{endpointNames.get(row.endpoint ?? '') ?? 'Monitored endpoint'}</td>
              <td>
                <StatusBadge check={row} showError />
              </td>
              <td>{row.status || 'No response'}</td>
              <td>
                <span className={`latency-pill ${getLatencyTone(row.latency)}`}>
                  {row.latency} ms
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
