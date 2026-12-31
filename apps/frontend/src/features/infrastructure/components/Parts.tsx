import type { WorkloadState } from '../api/infrastructure'
import { WORKLOAD_LOOK } from '../shared'

export function WorkloadBadge({ state }: { state: WorkloadState | 'absent' }) {
  const look = WORKLOAD_LOOK[state]
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-[11px] font-semibold ${look.text}`} data-testid="workload-badge">
      <span className={`h-2 w-2 rounded-full ${look.dot}`} aria-hidden="true" />
      {look.label}
    </span>
  )
}
