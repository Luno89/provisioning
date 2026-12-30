import { lazy, Suspense, Component, useEffect, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '../../../shared/components/Button'
import { PageHeader } from '../../../shared/components/PageHeader'
import { Tabs } from '../../../shared/components/Tabs'
import ReadFailed from '../../../shared/components/ReadFailed'
import { nothingRead } from '../../../shared/lib/unread'
import { canOn, useCan } from '../../platform'
import { groveKeys } from '../api/grove'
import { projectKeys } from '../api/projects'
import { useProjectPresence } from '../hooks/useProjectPresence'
import { useProjectWork } from '../hooks/useProjectWork'
import { ALONE_TABS, PROJECT_TABS, placeIdOfTree, scopeOfPlace, tabsFor, type ProjectAt } from '../lib/project-place'
import { keyedBy, useWorkSource } from '../lib/work-source'
import { ProjectFaces } from './People/ProjectFaces'
import { ProjectDeletions } from './ProjectDeletions'
import { ProjectWork } from './ProjectWork'
import Reading from './Reading'
import { RestoredNotice } from './RestoredNotice'

const ProjectFiles = lazy(() => import('./Files/index.js'))
const ProjectReleases = lazy(() => import('./Releases/index.js'))
const ProjectStrip = lazy(() => import('./Strip/ProjectStrip.js'))
const ProjectBoard = lazy(() => import('./Board/index.js'))
const ProjectSettings = lazy(() => import('./Settings/index.js'))
const ProjectTalk = lazy(() => import('./Talk/index.js'))
const ProjectPeopleTab = lazy(() => import('./People/index.js'))

class ProjectErrorBoundary extends Component<{ onBack: () => void; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="max-w-xl mx-auto mt-10 bg-[var(--bark-800)] border border-red-900/50 rounded-xl p-5 text-slate-200">
          <p className="text-sm font-semibold text-red-400 mb-2">The project hit a problem</p>
          <p className="text-xs text-slate-400 mb-4 font-mono break-words">{this.state.error.message}</p>
          <Button onClick={this.props.onBack}>Back to Projects</Button>
        </div>
      )
    }
    return this.props.children
  }
}

export function ProjectPage({ at, onGo, onBack }: {
  at: ProjectAt
  onGo: (next: ProjectAt, how?: { replace: boolean }) => void
  onBack: () => void
}) {
  const uses = useCan()('use')
  const client = useQueryClient()
  const source = useWorkSource()
  const all = useProjectWork({})
  const scope = scopeOfPlace(at.id, all.trees, all.projects)
  const missing = !all.reading && !nothingRead(all.unread) && !scope
  const askedAgain = useQuery({
    queryKey: ['project-place', 'asked-again-for', at.id],
    queryFn: async () => {
      await Promise.all([groveKeys.trees(), projectKeys.list()].map((key) => client.refetchQueries({ queryKey: keyedBy(source, key), exact: true })))
      return true
    },
    enabled: missing,
    gcTime: 0,
  })
  const { tree, project } = useProjectWork(scope ?? {})
  useProjectPresence(project?.id)
  const canonical = tree ? placeIdOfTree(tree) : undefined
  useEffect(() => {
    if (canonical && canonical !== at.id) onGo({ ...at, id: canonical }, { replace: true })
  })

  const back = { label: 'Projects', onBack }
  if (nothingRead(all.unread)) return <div className="p-5"><PageHeader title="Project" back={back} /><ReadFailed unread={all.unread} /></div>
  if (all.reading || (missing && askedAgain.isPending)) return <div className="p-5"><PageHeader title="Project" back={back} /><Reading label="Opening the project…" /></div>
  if (!scope) {
    return (
      <div className="p-5">
        <PageHeader title="Project" back={back} />
        <p className="text-[13px] text-slate-400" data-testid="no-project">There is no project here: it may have been deleted, or it is not one you are on.</p>
      </div>
    )
  }

  const alone = Boolean(tree) && !project && !tree?.projectIds?.length
  const tabs = alone ? ALONE_TABS : tabsFor(uses)
  const allowed = tabs.some((tab) => tab.id === at.tab)
  const tab = allowed ? at.tab : 'talk'
  const refused = allowed ? undefined : PROJECT_TABS.find((known) => known.id === at.tab)?.label
  const go = (next: Omit<ProjectAt, 'id'>) => onGo({ id: at.id, ...next })

  return (
    <div className="flex h-full min-h-0 flex-col p-5 max-[760px]:p-3" data-testid="project-page">
      <PageHeader
        title={project?.name ?? tree?.name ?? 'Project'}
        back={back}
        {...(project ? {
          action: (
            <>
              <ProjectFaces projectId={project.id} onOpen={() => go({ tab: 'people' })} />
              {canOn(project, 'invite') && tab !== 'people' && <Button onClick={() => go({ tab: 'people' })}>Invite</Button>}
            </>
          ),
        } : {})}
      />
      <Tabs label="Project view" tabs={tabs} current={tab} onChoose={(id) => go({ tab: id })} />
      <ProjectDeletions />
      {refused && (
        <div role="status" className="mb-3 shrink-0 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">
          {alone ? `${refused} come with a project, and this has none; here is its work.` : `${refused} are only for this project's owner; here is its talk.`}
        </div>
      )}
      {project && <RestoredNotice projectId={project.id} />}
      <ProjectErrorBoundary onBack={onBack}>
        <Suspense fallback={<Reading label="Loading…" className="py-10" />}>
          <ProjectWork {...scope}>
            {tab === 'talk' && (
              <ProjectTalk
                key={`talk-${at.id}`}
                {...scope}
                room={at.room}
                onRoom={(room) => go({ tab: 'talk', room })}
                onBoard={(place) => go({ tab: 'board', ...place })}
              />
            )}
            {tab === 'board' && (
              <>
                <ProjectStrip key={`strip-${at.id}`} {...scope} />
                <ProjectBoard
                  key={`board-${at.id}`}
                  {...scope}
                  branchId={at.branchId}
                  leafId={at.leafId}
                  onOpen={(place) => go({ tab: 'board', ...place })}
                  onRoom={(room) => go({ tab: 'talk', room })}
                />
              </>
            )}
            {tab === 'releases' && <ProjectReleases key={`releases-${at.id}`} {...scope} />}
            {tab === 'files' && <ProjectFiles key={`files-${at.id}`} {...scope} />}
            {tab === 'people' && <ProjectPeopleTab key={`people-${at.id}`} {...scope} />}
            {tab === 'settings' && <ProjectSettings key={`settings-${at.id}`} {...scope} onDeleted={onBack} />}
          </ProjectWork>
        </Suspense>
      </ProjectErrorBoundary>
    </div>
  )
}

export default ProjectPage
