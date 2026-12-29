import type { ReactNode } from 'react'
import Reading from '../Reading'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { nothingRead } from '../../../../shared/lib/unread'
import { AutoModeSwitch, ProjectMcpServers } from '../../../engine'
import { useTreeAutoMode } from '../../../engine'
import { useProjectWork } from '../../hooks/useProjectWork'
import { NO_REPOSITORY, hasRepository } from '../../shared'
import { TreeModels } from '../Workspace/TreeModels'
import { ProjectRelease } from '../../../releases'
import { LiveCustomizations } from '../../../releases'
import { ClientImport } from '../../../releases'
import { useClientImport } from '../../../releases'
import { TreeDeletePanel } from '../Workspace/TreeDeletePanel'
import { ProjectDeletePanel } from '../Workspace/ProjectDeletePanel'
import { TreeWorkspaceFilePanel } from '../Workspace/TreeWorkspaceFilePanel'
import { TreeSandboxPanel } from '../Workspace/TreeSandboxPanel'
import { ExecutionTarget } from '../Workspace/ExecutionTarget'
import { PointsSwitch } from '../Board/Points'
import { canOn } from '../../../platform'

function Section({ title, children, danger = false }: { title: string; children: ReactNode; danger?: boolean }) {
  return (
    <section className={`rounded-lg border ${danger ? 'border-red-900/50' : 'border-[var(--bark-700)]'} bg-[var(--bark-900)]/40`}>
      <h2 className={`px-3 py-2 text-[10px] font-black uppercase tracking-widest border-b ${danger ? 'text-red-400 border-red-900/50' : 'text-slate-500 border-[var(--bark-700)]'}`}>{title}</h2>
      <div className="p-3 text-[12px]">{children}</div>
    </section>
  )
}

export function TreeAutoMode({ treeId }: { treeId: string }) {
  return (
    <AutoModeSwitch
      state={useTreeAutoMode(treeId)}
      label="Auto mode"
      explain="Runs working on this tree never stop to ask you before a call. Calls inside its sandbox never ask anyway."
    />
  )
}

export default function ProjectSettings({ treeId, projectId, onDeleted }: {
  treeId?: string | undefined
  projectId?: string | undefined
  onDeleted: () => void
}) {
  const { tree, project, reading, unread } = useProjectWork({ treeId, projectId })
  const imported = useClientImport(project?.id)

  if (nothingRead(unread)) return <ReadFailed unread={unread} className="px-3 py-6" />
  if (reading) return <Reading label="Reading its settings…" className="px-3 py-6" />
  const stale = unread && <ReadFailed unread={unread} className="px-3 py-2" />
  if (!tree && !project) return <>{stale}<p className="px-3 py-6 text-[12px] text-slate-400">There is nothing here: it may have been deleted.</p></>

  return (
    <div className="h-full min-h-0 overflow-y-auto" data-testid="project-settings">
      {stale}
      <div className="max-w-3xl mx-auto flex flex-col gap-3 pb-6">
        {tree && (
          <Section title="Models">
            <TreeModels treeId={tree.id} />
          </Section>
        )}
        {tree && (
          <Section title="Auto mode">
            <TreeAutoMode treeId={tree.id} />
          </Section>
        )}
        {tree && (
          <Section title="Workspace">
            <TreeWorkspaceFilePanel treeId={tree.id} />
          </Section>
        )}
        {tree && (
          <Section title="Sandbox">
            <TreeSandboxPanel treeId={tree.id} />
          </Section>
        )}
        {project && (
          <Section title="Points on stories">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-slate-400">{project.usesPoints
                ? 'On: each story can carry points, and the board, the backlog and the epics show them and their totals.'
                : 'Off: the board, the backlog and the epics count stories and show no points.'}</p>
              <PointsSwitch project={project} />
            </div>
          </Section>
        )}
        {project && canOn(project, 'change') && (
          <Section title="Where its work runs">
            <ExecutionTarget project={project} />
          </Section>
        )}
        {project && (
          <Section title="MCP servers">
            <ProjectMcpServers projectId={project.id} />
          </Section>
        )}
        {project && (
          <Section title="Releases">
            {hasRepository(project) ? <ProjectRelease projectId={project.id} /> : <p className="text-slate-400" data-testid="no-repository">{NO_REPOSITORY}</p>}
          </Section>
        )}
        {project && imported.unread && (
          <Section title="Start from a client's database">
            <ReadFailed unread={imported.unread} />
          </Section>
        )}
        {project && imported.view && (imported.view.open || imported.view.import) && (
          <Section title="Start from a client's database">
            <ClientImport projectId={project.id} view={imported.view} />
          </Section>
        )}
        {project && hasRepository(project) && (
          <Section title="Made in the live app">
            <LiveCustomizations projectId={project.id} />
          </Section>
        )}
        {tree && (
          <Section title="Delete the tree" danger>
            <TreeDeletePanel treeId={tree.id} treeName={tree.name} onDeleted={onDeleted} />
          </Section>
        )}
        {project && (
          <Section title="Delete the project" danger>
            <ProjectDeletePanel projectId={project.id} onDeleted={onDeleted} />
          </Section>
        )}
      </div>
    </div>
  )
}
