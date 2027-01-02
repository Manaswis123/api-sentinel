import { normalizeApiBaseUrl } from './monitoring.ts'

export const API_BASE_URL = normalizeApiBaseUrl(import.meta.env?.VITE_API_URL)
export const DEFAULT_REQUEST_TIMEOUT_MS = 45_000

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export async function parseJsonSafely(
  response: Pick<Response, 'status' | 'statusText' | 'text' | 'headers'>,
): Promise<{ data: Record<string, unknown> | null; rawText: string }> {
  const rawText = await response.text()
  if (!rawText.trim()) {
    return { data: null, rawText }
  }

  try {
    const parsed: unknown = JSON.parse(rawText)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { data: parsed as Record<string, unknown>, rawText }
    }
    return { data: null, rawText }
  } catch {
    return { data: null, rawText }
  }
}

export function extractErrorMessage(
  response: Pick<Response, 'status' | 'statusText'>,
  data: Record<string, unknown> | null,
): string {
  const message = typeof data?.message === 'string' ? data.message.trim() : ''
  if (message) return message
  const statusLabel = response.statusText ? ` (${response.statusText})` : ''
  return `Server returned HTTP ${response.status}${statusLabel}. Please try again.`
}

type ApiRequestOptions = RequestInit & {
  token?: string
  timeoutMs?: number
  onUnauthorized?: () => void
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const {
    token,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    onUnauthorized,
    headers,
    signal,
    ...rest
  } = options

  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  const normalizedPath = path.startsWith('/') ? path : `/${path}`

  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}${normalizedPath}`, {
      ...rest,
      signal: combinedSignal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new ApiError('Request timed out. The server may be waking up—please try again.', 0)
    }
    if (cause instanceof Error && cause.name === 'AbortError') {
      throw cause
    }
    throw new ApiError('Cannot reach the API server. Check your connection and try again.', 0)
  }

  const { data } = await parseJsonSafely(response)

  if (!response.ok) {
    if (token && response.status === 401) {
      onUnauthorized?.()
    }
    throw new ApiError(extractErrorMessage(response, data), response.status)
  }

  if (!data) {
    throw new ApiError(
      `Unexpected non-JSON response from server (HTTP ${response.status}).`,
      response.status,
    )
  }

  return data as T
}
