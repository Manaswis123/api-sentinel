import type {
  Check,
  Endpoint,
  EndpointStatusFilter,
  ManualCheckResult,
  Summary,
} from '../types.ts'

export const MASKED_HEADER_VALUE = '••••••••'

export function normalizeApiBaseUrl(rawUrl: string | undefined): string {
  const value = (rawUrl ?? '').trim()
  const base = value || 'http://localhost:5000/api'
  return base.replace(/\/+$/, '')
}

/**
 * Returns the unique count of endpoints currently down or anomalous.
 * Prefers backend `summary.issues`; falls back to deduplicated endpoint evaluation
 * for older summary payloads that lack `issues`.
 */
export function getIssueCount(summary: Summary, endpoints: Endpoint[]): number {
  if (typeof summary.issues === 'number' && Number.isFinite(summary.issues)) {
    return summary.issues
  }
  return endpoints.filter(
    (endpoint) => endpoint.latest && (!endpoint.latest.success || endpoint.latest.anomaly),
  ).length
}

/**
 * Returns active anomalies (endpoints whose latest check is flagged as anomalous).
 * Matches the sidebar badge (`summary.anomalies`).
 */
export function getActiveAnomalies(endpoints: Endpoint[]): Check[] {
  return endpoints
    .filter((endpoint) => endpoint.latest?.anomaly)
    .map((endpoint) => ({
      ...endpoint.latest!,
      endpoint: endpoint.latest?.endpoint ?? endpoint._id,
    }))
    .sort((a, b) => new Date(b.checkedAt).getTime() - new Date(a.checkedAt).getTime())
}

/**
 * Returns recent historical anomalies from `/dashboard/history`.
 */
export function getHistoricalAnomalies(history: Check[]): Check[] {
  return history.filter((row) => row.anomaly)
}

export function getCheckFailureDetail(check: Check | undefined): string | null {
  if (!check || check.success) return null
  if (check.error && check.error.trim()) return check.error.trim()
  if (check.status > 0) return `HTTP ${check.status}`
  return 'No response'
}

export function formatEndpointLabel(endpoint: Endpoint | undefined, fallbackId: string): string {
  if (!endpoint) return `Endpoint ${fallbackId.slice(-6)}`
  return `${endpoint.method} ${endpoint.path}`
}

export function formatUptime(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${value.toFixed(1)}%`
}

export function getLatencyTone(latency: number | undefined): 'fast' | 'moderate' | 'slow' | '' {
  if (typeof latency !== 'number' || !Number.isFinite(latency)) return ''
  if (latency < 300) return 'fast'
  if (latency <= 1000) return 'moderate'
  return 'slow'
}

export function filterEndpoints(
  endpoints: Endpoint[],
  projectId: string,
  status: EndpointStatusFilter,
): Endpoint[] {
  return endpoints.filter((endpoint) => {
    if (projectId && endpoint.project !== projectId) return false
    if (status === 'all') return true
    if (status === 'waiting') return !endpoint.latest
    if (status === 'up') return Boolean(endpoint.latest?.success)
    if (status === 'down') return Boolean(endpoint.latest && !endpoint.latest.success)
    if (status === 'anomaly') return Boolean(endpoint.latest?.anomaly)
    return true
  })
}

export function paginateItems<T>(
  items: T[],
  page: number,
  pageSize: number,
): { items: T[]; page: number; totalPages: number; total: number } {
  const safeSize = Math.max(1, pageSize)
  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / safeSize))
  const currentPage = Math.min(Math.max(1, page), totalPages)
  const start = (currentPage - 1) * safeSize
  return {
    items: items.slice(start, start + safeSize),
    page: currentPage,
    totalPages,
    total,
  }
}

export function formatManualCheckNotice(
  checks: ManualCheckResult[],
  endpoints: Endpoint[],
): { tone: 'success' | 'warning'; message: string } {
  if (!checks.length) {
    return { tone: 'warning', message: 'This project has no endpoints to check.' }
  }

  const endpointById = new Map(endpoints.map((endpoint) => [endpoint._id, endpoint]))
  const failed = checks.filter((check) => !check.success && !check.skipped)
  const healthy = checks.filter((check) => check.success).length
  const skipped = checks.filter((check) => check.skipped).length

  const summary = `Run finished: ${healthy} healthy, ${failed.length} failed, ${skipped} skipped.`
  if (!failed.length) {
    return { tone: 'success', message: summary }
  }

  const details = failed
    .map((check) => {
      const label = formatEndpointLabel(endpointById.get(check.endpointId), check.endpointId)
      const reason = check.error?.trim() || (check.status ? `HTTP ${check.status}` : 'check failed')
      return `${label}: ${reason}`
    })
    .join(' · ')

  return { tone: 'warning', message: `${summary} ${details}` }
}
