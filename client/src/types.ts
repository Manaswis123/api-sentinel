export type UserProfile = {
  id: string
  email: string
  role?: string
  createdAt?: string
}

export type Check = {
  _id: string
  status: number
  latency: number
  success: boolean
  anomaly: boolean
  anomalyReasons?: string[]
  error?: string | null
  checkedAt: string
  endpoint?: string
}

export type Endpoint = {
  _id: string
  path: string
  method: string
  project: string
  projectName: string
  url: string
  latest?: Check
  headers?: Record<string, string>
  headerNames?: string[]
  headerCount?: number
  totalChecks?: number
  uptimePercent?: number | null
}

export type Project = {
  _id: string
  name: string
  description?: string
  baseUrl: string
  expectedStatus: number
  active: boolean
  createdAt: string
}

export type Summary = {
  projects: number
  endpoints: number
  up: number
  down: number
  anomalies: number
  issues?: number
  averageLatencyMs: number
  uptimePercent?: number | null
  totalChecks?: number
}

export type Pagination = {
  page: number
  limit: number
  total: number
  totalPages: number
}

export type Dashboard = {
  summary: Summary
  projects: Project[]
  endpoints: Endpoint[]
}

export type ManualCheckResult = {
  endpointId: string
  success: boolean
  skipped?: boolean
  status?: number
  latency?: number
  error?: string | null
  anomaly?: boolean
}

export type EndpointStatusFilter = 'all' | 'up' | 'down' | 'anomaly' | 'waiting'
export type HistoryStatusFilter = 'all' | 'up' | 'down' | 'anomaly'
export type View = 'overview' | 'projects' | 'endpoints' | 'history' | 'alerts'

export type RequestFn = <T = unknown>(path: string, options?: RequestInit) => Promise<T>
