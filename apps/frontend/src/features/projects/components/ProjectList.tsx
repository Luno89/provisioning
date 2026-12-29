import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { GitBranch, Loader2 } from 'lucide-react'
import { Button } from '../../../shared/components/Button'
import { listTrees, groveKeys } from '../api/grove.js'
import { listProjects, projectKeys } from '../api/projects.js'
import { listLocalAgentDevices, localAgentKeys, type LocalAgentDevice } from '../../machines'
import { joinProjectRows, type ProjectListTree, type ProjectListProject, type ProjectRow } from '../shared.js'
import { ProjectCard } from './ProjectCard.js'
import { useTalk } from '../hooks/useTalk.js'
import { useWorkSource } from '../lib/work-source.js'
import { placeIdOfTree } from '../lib/project-place.js'
import { nothingRead, unreadOf } from '../../../shared/lib/unread.js'
import ReadFailed from '../../../shared/components/ReadFailed.js'

export function ProjectList({ onOpen, onNew }: {
  onOpen: (id: string) => void
  onNew?: (() => void) | undefined
}) {
  const owners = useWorkSource().can('see-owners-records')
  const treesRead = useQuery<ProjectListTree[]>({
    queryKey: groveKeys.trees(),
    queryFn: () => listTrees() as Promise<ProjectListTree[]>,
  })
  const projectsRead = useQuery<ProjectListProject[]>({
    queryKey: projectKeys.list(),
    queryFn: () => listProjects<ProjectListProject>(),
    refetchInterval: 5000,
  })
  const machinesRead = useQuery<LocalAgentDevice[]>({
    queryKey: localAgentKeys.list(),
    queryFn: listLocalAgentDevices,
    enabled: owners,
  })
  const localAgents = machinesRead.data ?? []
  const talk = useTalk()
  const machinesUnread =unreadOf({ machines: machinesRead })

  const rows = useMemo(() => joinProjectRows(treesRead.data ?? [], projectsRead.data ?? []), [treesRead.data, projectsRead.data])
  const unread = unreadOf({ trees: treesRead, projects: projectsRead })
  const isLoading = treesRead.isLoading || projectsRead.isLoading
  const alone = rows.filter((row) => !row.project)
  const card = (row: ProjectRow) => (
    <ProjectCard key={row.id} row={row} localAgents={localAgents} talk={talk.of(row.project?.id)} onOpen={() => onOpen(row.tree ? placeIdOfTree(row.tree) : row.id)} />
  )

  return (
    <div className="max-w-6xl mx-auto py-8 px-6 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--bark-800)]/60">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-100 flex items-center gap-2.5">
            <GitBranch size={20} className="text-blue-400" />
            Projects
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Everything Koala is working on, and every repository it builds and deploys.
          </p>
        </div>
        {onNew && <Button look="primary" onClick={onNew}>New project</Button>}
      </header>

      {machinesUnread && <ReadFailed unread={machinesUnread} />}
      {talk.unread && <ReadFailed unread={talk.unread} />}

      {unread && <ReadFailed unread={unread} className={nothingRead(unread) ? 'py-8' : ''} />}
      {nothingRead(unread) ? null : isLoading ? (
        <div className="text-slate-400 text-xs flex items-center gap-2 py-8">
          <Loader2 className="animate-spin text-blue-400" size={16} /> Loading projects…
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-[var(--bark-800)] bg-[var(--bark-900)]/40 p-10 text-center max-w-xl mx-auto">
          <GitBranch className="mx-auto mb-3 text-slate-500" size={32} />
          <h3 className="text-sm font-semibold text-slate-200 mb-1">No projects yet</h3>
          <p className="text-slate-400 text-xs mb-4">
            Make a project to plan work with Koala and the people you bring in.
          </p>
        </div>
      ) : (
        <>
          <section className="space-y-3" aria-label="Projects">
            {rows.filter((row) => row.project).map(card)}
          </section>
          {alone.length > 0 && (
            <section className="space-y-3" aria-label="Plans without a project">
              <h3 className="text-sm font-semibold text-slate-200">Plans without a project</h3>
              <p className="text-xs text-slate-400">Only you see these: a plan gets people and a room for everyone once it is made a project, from its Talk.</p>
              {alone.map(card)}
            </section>
          )}
        </>
      )}
    </div>
  )
}

export default ProjectList
