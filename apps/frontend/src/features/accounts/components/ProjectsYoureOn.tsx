import { useQuery, useQueryClient } from '@tanstack/react-query'
import { unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { heardChange, useSocketEvent } from '../../platform'
import { PROJECT_PEOPLE_CHANGED } from '../../projects'
import { joinKeys, listProjectsOn } from '../api'
import { openProjectUrl } from '../lib/open-project'

const when = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function ProjectsYoureOn({ refused = false }: { refused?: boolean }) {
  const client = useQueryClient()
  const projects = useQuery({ queryKey: joinKeys.projectsOn(), queryFn: listProjectsOn })
  useSocketEvent(PROJECT_PEOPLE_CHANGED, () => heardChange(client, { queryKey: joinKeys.projectsOn() }))
  const turnedAway = refused && <p role="status" className="text-sm text-amber-300">That Koala did not let you in: you are not on any of its projects.</p>
  const unread = unreadOf({ 'list of the projects you are on': projects })
  if (unread) return <>{turnedAway}<ReadFailed unread={unread} /></>
  if (!projects.data || projects.data.projects.length === 0) return turnedAway || null
  return (
    <section className="space-y-2" data-testid="projects-on">
      {turnedAway}
      <p className="text-sm font-semibold">Projects you&apos;re on</p>
      <ul className="space-y-2">
        {projects.data.projects.map((project) => (
          <li key={`${project.instanceId}:${project.projectId}`} className="rounded-md border border-[var(--bark-700)] p-3 space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-sm text-slate-100">{project.name}</span>
              <span className="text-xs text-slate-500">{project.ownerEmail}&apos;s Koala</span>
              {project.open && <a href={openProjectUrl(project.projectId)} className="ml-auto text-xs font-semibold text-sky-300 hover:text-sky-200">Open {project.name}</a>}
            </div>
            {!project.open && (
              <p data-testid="project-offline" className="text-xs text-amber-300">
                The owner&apos;s Koala is offline{project.offlineSince ? ` since ${when(project.offlineSince)}` : ''}; your project is there, and opens when it is back.
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
