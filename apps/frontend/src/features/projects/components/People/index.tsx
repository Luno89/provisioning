import ReadFailed from '../../../../shared/components/ReadFailed'
import { Card } from '../../../../shared/components/Card'
import { nothingRead } from '../../../../shared/lib/unread'
import { canOn } from '../../../platform'
import { GRANTABLE_PROJECT_ACTIONS } from '../../api/people'
import { useProjectWork } from '../../hooks/useProjectWork'
import { ACTION_SAID } from '../../lib/project-roles'
import Reading from '../Reading'
import { ProjectPeople } from '../Settings/ProjectPeople'
import { ProjectRoles } from '../Settings/ProjectRoles'
import { ProjectMembers } from './ProjectMembers'

export default function ProjectPeopleTab({ treeId, projectId }: { treeId?: string | undefined; projectId?: string | undefined }) {
  const { tree, project, reading, unread } = useProjectWork({ treeId, projectId })
  if (nothingRead(unread)) return <ReadFailed unread={unread} className="px-3 py-6" />
  if (reading) return <Reading label="Reading who is on it…" className="px-3 py-6" />
  if (!project) {
    return (
      <p className="px-3 py-6 text-[13px] text-slate-400" data-testid="no-people">
        {tree ? 'This plan makes no app, so it has no project to invite people to.' : 'There is nothing here: it may have been deleted.'}
      </p>
    )
  }
  const invites = canOn(project, 'invite')
  const may = GRANTABLE_PROJECT_ACTIONS.filter((action) => canOn(project, action))
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="project-people-tab">
      {unread && <ReadFailed unread={unread} className="px-3 py-2" />}
      <div className="mx-auto flex max-w-3xl flex-col gap-3 pb-6 text-[12px]">
        <Card title="People">
          {invites ? <ProjectPeople projectId={project.id} /> : <ProjectMembers projectId={project.id} />}
        </Card>
        {canOn(project, 'change') && (
          <Card title="Roles">
            <ProjectRoles projectId={project.id} />
          </Card>
        )}
        {!invites && (
          <Card title="What you can do here">
            <ul className="space-y-1 text-[13px] text-slate-300" data-testid="own-abilities">
              <li>See it</li>
              {may.map((action) => <li key={action}>{ACTION_SAID[action]}</li>)}
            </ul>
            {!may.includes('approve-designs') && <p className="mt-2 text-[12px] text-slate-500">Your role on this project can comment on designs, not approve them.</p>}
            {!may.includes('see-builds') && (
              <p className="mt-2 text-[12px] text-slate-500" data-testid="builds-left-out">
                Your role leaves this project&apos;s builds and releases out: its rooms show you no preview or release notices, and Koala tells you nothing of them.
              </p>
            )}
          </Card>
        )}
      </div>
    </div>
  )
}
