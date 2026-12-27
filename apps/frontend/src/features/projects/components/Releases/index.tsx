import Reading from '../Reading'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { nothingRead } from '../../../../shared/lib/unread'
import { useProjectWork } from '../../hooks/useProjectWork'
import { useRouteSync } from '../../hooks/useRouteSync'
import { BuildsDeploysPanel } from '../Workspace/BuildsDeploysPanel'

export default function ProjectReleases({ treeId, projectId }: { treeId?: string | undefined; projectId?: string | undefined }) {
  const { project, reading, unread } = useProjectWork({ treeId, projectId })
  useRouteSync(treeId ? { kind: 'tree', treeId, page: 'releases' } : projectId ? { kind: 'project', projectId, page: 'releases' } : undefined)

  if (nothingRead(unread)) return <ReadFailed unread={unread} className="px-3 py-6" />
  if (reading) return <Reading label="Reading its builds and releases…" className="px-3 py-6" />
  const stale = unread && <ReadFailed unread={unread} className="px-3 py-2" />
  if (!project) {
    return <>{stale}<p className="px-3 py-6 text-[12px] text-slate-400" data-testid="no-releases">This work builds no app, so nothing of it is released.</p></>
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto" data-testid="project-releases">
      {stale}
      <div className="max-w-4xl mx-auto rounded-lg border border-[var(--bark-700)] bg-[var(--bark-900)] p-3 text-[12px]">
        <BuildsDeploysPanel project={project} />
      </div>
    </div>
  )
}
