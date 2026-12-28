import { useParams } from '@tanstack/react-router'
import { Server } from 'lucide-react'
import { formatHash } from '../../platform'
import { ClusterPage } from './ClusterPage'
import { Overview } from './Overview'
import { isSection } from '../shared'

export function InfrastructureView() {
  const params = useParams({ strict: false }) as { tab?: string; kind?: string; id?: string }
  const detail = params.kind === 'cluster' && params.id ? { kind: params.kind, id: params.id } : undefined
  const title = <><Server size={17} className="text-[var(--leaf)]" /> Infrastructure</>

  return (
    <div className="h-full overflow-y-auto p-6" data-testid="infrastructure-view">
      <div className="mx-auto max-w-6xl space-y-6">
        <h1 className="text-lg font-semibold text-slate-100">
          {detail ? <a href={formatHash('infrastructure', [])} className="flex items-center gap-2 hover:underline">{title}</a> : <span className="flex items-center gap-2">{title}</span>}
        </h1>
        {detail ? <ClusterPage clusterId={detail.id} />
          : <Overview {...(isSection(params.tab) ? { focus: params.tab } : {})} />}
      </div>
    </div>
  )
}

export default InfrastructureView
