import { getCheckFailureDetail } from '../lib/monitoring.ts'
import type { Check } from '../types.ts'

export function StatusBadge({ check, showError = false }: { check?: Check; showError?: boolean }) {
  const errorDetail = showError ? getCheckFailureDetail(check) : null

  return (
    <div className="status-cell">
      <div className="status-badges">
        <span className={`badge ${check?.success ? 'ok' : check ? 'bad' : 'pending'}`}>
          <i />
          {check ? (check.success ? 'Operational' : 'Down') : 'Waiting'}
        </span>
        {check?.anomaly && <span className="anomaly">Anomaly</span>}
      </div>
      {errorDetail && (
        <span className="status-error" title={errorDetail}>
          {errorDetail}
        </span>
      )}
    </div>
  )
}
