import test from 'node:test'
import assert from 'node:assert/strict'
import {
  filterEndpoints,
  formatManualCheckNotice,
  formatUptime,
  getActiveAnomalies,
  getCheckFailureDetail,
  getHistoricalAnomalies,
  getIssueCount,
  getLatencyTone,
  normalizeApiBaseUrl,
  paginateItems,
} from './monitoring.ts'
import { extractErrorMessage, parseJsonSafely } from './api.ts'
import type { Check, Endpoint, Summary } from '../types.ts'

const baseEndpoint: Endpoint = {
  _id: '507f1f77bcf86cd799439011',
  path: '/health',
  method: 'GET',
  project: 'p1',
  projectName: 'Core API',
  url: 'https://api.example.com/health',
}

test('normalizeApiBaseUrl trims whitespace, trailing slashes, and falls back to localhost', () => {
  assert.equal(normalizeApiBaseUrl('https://api.example.com/api///'), 'https://api.example.com/api')
  assert.equal(normalizeApiBaseUrl('  https://api.example.com/api/  '), 'https://api.example.com/api')
  assert.equal(normalizeApiBaseUrl(undefined), 'http://localhost:5000/api')
  assert.equal(normalizeApiBaseUrl(''), 'http://localhost:5000/api')
})

test('getIssueCount prefers backend summary.issues and avoids double-counting on fallback', () => {
  const downAndAnomalous: Endpoint = {
    ...baseEndpoint,
    latest: {
      _id: 'c1',
      status: 503,
      latency: 200,
      success: false,
      anomaly: true,
      checkedAt: '2027-01-01T00:00:00.000Z',
    },
  }
  const summaryWithIssues: Summary = {
    projects: 1,
    endpoints: 1,
    up: 0,
    down: 1,
    anomalies: 1,
    issues: 1,
    averageLatencyMs: 200,
  }
  assert.equal(getIssueCount(summaryWithIssues, [downAndAnomalous]), 1)

  const legacySummary: Summary = {
    projects: 1,
    endpoints: 1,
    up: 0,
    down: 1,
    anomalies: 1,
    averageLatencyMs: 200,
  }
  assert.equal(getIssueCount(legacySummary, [downAndAnomalous]), 1)
})

test('getActiveAnomalies matches latest anomalous endpoints while getHistoricalAnomalies filters history', () => {
  const activeEndpoint: Endpoint = {
    ...baseEndpoint,
    latest: {
      _id: 'c-active',
      status: 503,
      latency: 150,
      success: false,
      anomaly: true,
      checkedAt: '2027-01-01T01:00:00.000Z',
    },
  }
  const healthyEndpoint: Endpoint = {
    ...baseEndpoint,
    _id: 'e2',
    latest: {
      _id: 'c-ok',
      status: 200,
      latency: 40,
      success: true,
      anomaly: false,
      checkedAt: '2027-01-01T01:05:00.000Z',
    },
  }
  const history: Check[] = [
    activeEndpoint.latest!,
    { _id: 'c-old', status: 500, latency: 100, success: false, anomaly: true, checkedAt: '2026-12-31T00:00:00.000Z' },
    healthyEndpoint.latest!,
  ]

  assert.equal(getActiveAnomalies([activeEndpoint, healthyEndpoint]).length, 1)
  assert.equal(getActiveAnomalies([activeEndpoint, healthyEndpoint])[0].endpoint, baseEndpoint._id)
  assert.equal(getHistoricalAnomalies(history).length, 2)
})

test('formatManualCheckNotice renders human-readable endpoint labels and error details', () => {
  const result = formatManualCheckNotice(
    [
      { endpointId: baseEndpoint._id, success: false, status: 0, error: 'DNS lookup timed out after 5000ms' },
      { endpointId: 'e2', success: true, status: 200 },
    ],
    [baseEndpoint],
  )
  assert.equal(result.tone, 'warning')
  assert.match(result.message, /1 healthy, 1 failed, 0 skipped/)
  assert.match(result.message, /GET \/health: DNS lookup timed out after 5000ms/)
  assert.doesNotMatch(result.message, /507f1f77bcf86cd799439011/)
})

test('getCheckFailureDetail surfaces error text before status code', () => {
  assert.equal(
    getCheckFailureDetail({
      _id: 'c1',
      status: 0,
      latency: 10,
      success: false,
      anomaly: true,
      error: 'Request timed out after 10000ms',
      checkedAt: '2027-01-01T00:00:00.000Z',
    }),
    'Request timed out after 10000ms',
  )
  assert.equal(
    getCheckFailureDetail({
      _id: 'c2',
      status: 502,
      latency: 10,
      success: false,
      anomaly: true,
      checkedAt: '2027-01-01T00:00:00.000Z',
    }),
    'HTTP 502',
  )
  assert.equal(
    getCheckFailureDetail({
      _id: 'c3',
      status: 200,
      latency: 10,
      success: true,
      anomaly: false,
      checkedAt: '2027-01-01T00:00:00.000Z',
    }),
    null,
  )
})

test('parseJsonSafely handles HTML 502 responses and empty bodies without throwing', async () => {
  const htmlResult = await parseJsonSafely({
    status: 502,
    statusText: 'Bad Gateway',
    headers: new Headers({ 'content-type': 'text/html' }),
    text: async () => '<html><body>502 Bad Gateway</body></html>',
  })
  assert.equal(htmlResult.data, null)
  assert.equal(
    extractErrorMessage({ status: 502, statusText: 'Bad Gateway' }, htmlResult.data),
    'Server returned HTTP 502 (Bad Gateway). Please try again.',
  )

  const emptyResult = await parseJsonSafely({
    status: 204,
    statusText: 'No Content',
    headers: new Headers(),
    text: async () => '   ',
  })
  assert.equal(emptyResult.data, null)

  const jsonResult = await parseJsonSafely({
    status: 400,
    statusText: 'Bad Request',
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify({ success: false, message: 'Invalid base URL' }),
  })
  assert.equal(
    extractErrorMessage({ status: 400, statusText: 'Bad Request' }, jsonResult.data),
    'Invalid base URL',
  )
})

test('formatUptime, getLatencyTone, filterEndpoints, and paginateItems work on real data', () => {
  assert.equal(formatUptime(99.234), '99.2%')
  assert.equal(formatUptime(null), '—')
  assert.equal(formatUptime(undefined), '—')

  assert.equal(getLatencyTone(120), 'fast')
  assert.equal(getLatencyTone(500), 'moderate')
  assert.equal(getLatencyTone(1500), 'slow')
  assert.equal(getLatencyTone(undefined), '')

  const items: Endpoint[] = [
    { ...baseEndpoint, _id: 'e1', project: 'p1', latest: { _id: 'c1', status: 200, latency: 50, success: true, anomaly: false, checkedAt: '2027-01-01T00:00:00.000Z' } },
    { ...baseEndpoint, _id: 'e2', project: 'p1', latest: { _id: 'c2', status: 503, latency: 500, success: false, anomaly: true, checkedAt: '2027-01-01T00:00:00.000Z' } },
    { ...baseEndpoint, _id: 'e3', project: 'p2' },
  ]
  assert.equal(filterEndpoints(items, 'p1', 'all').length, 2)
  assert.equal(filterEndpoints(items, 'p1', 'down').length, 1)
  assert.equal(filterEndpoints(items, '', 'waiting').length, 1)
  assert.equal(filterEndpoints(items, '', 'anomaly').length, 1)

  const paged = paginateItems(['a', 'b', 'c', 'd', 'e'], 2, 2)
  assert.deepEqual(paged, { items: ['c', 'd'], page: 2, totalPages: 3, total: 5 })
  const clamped = paginateItems(['a', 'b'], 9, 2)
  assert.deepEqual(clamped, { items: ['a', 'b'], page: 1, totalPages: 1, total: 2 })
})
