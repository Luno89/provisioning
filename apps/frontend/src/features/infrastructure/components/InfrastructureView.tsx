import { useParams } from '@tanstack/react-router'
import { Server } from 'lucide-react'
import { Overview } from './Overview'
import { isSection } from '../shared'

export function InfrastructureView() {
  const params = useParams({ strict: false }) as { tab?: string }

  return (
    <div className="h-full overflow-y-auto p-6" data-testid="infrastructure-view">
      <div className="mx-auto max-w-6xl space-y-6">
        <h1 className="text-lg font-semibold text-slate-100">
          <span className="flex items-center gap-2"><Server size={17} className="text-[var(--leaf)]" /> Infrastructure</span>
        </h1>
        <Overview {...(isSection(params.tab) ? { focus: params.tab } : {})} />
      </div>
    </div>
  )
}

export default InfrastructureView
