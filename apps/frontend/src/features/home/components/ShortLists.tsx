import type { ReactNode } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'
import type { StateTone } from '../../../shared/components/State'
import { firstUnread, nothingRead, unreadOf, type Unread } from '../../../shared/lib/unread'
import { appHash, appState, newAppHash, type Deployment } from '../../apps'
import type { Cluster } from '../../infrastructure'
import { addMachineHash, machineHash, machinesHash, onlineSaid, useMachineChoiceLabel, type LocalAgentDevice } from '../../machines'
import { modelOptionLabel, type ModelProvider } from '../../models'
import { formatHash, modelsHash } from '../../platform'
import { UnreadCount, ago, groveKeys, joinProjectRows, listProjects, listTrees, placeIdOfTree, projectHash, projectKeys, useTalk,type ProjectListProject, type ProjectListTree, type ProjectRow } from '../../projects'

const SHOWN = 5

const DOT: Record<StateTone, string> = { good: 'bg-emerald-400', warn: 'bg-amber-400', bad: 'bg-rose-500', off: 'bg-slate-500' }

const dot = (tone: StateTone) => <span className={`h-2 w-2 flex-none rounded-full ${DOT[tone]}`} aria-hidden="true" />

const more = (href: string, said: string) => <a href={href} className="text-xs text-slate-400 underline underline-offset-2 hover:text-slate-200">{said}</a>

const quiet = (said: ReactNode) => <p className="text-sm text-slate-400">{said}</p>

export function AppsList({ deployments, clusters, read }: { deployments: readonly Deployment[]; clusters: readonly Cluster[]; read: boolean }) {
  const machineOf = (id: string) => clusters.find((cluster) => cluster.id === id)?.name ?? 'a machine that is gone'
  return (
    <Card title="Apps" action={more(formatHash('apps'), 'All apps')}>
      {deployments.length === 0 && (read
        ? <div className="flex items-center justify-between gap-3">{quiet('You have no apps yet.')}<ButtonLink small href={newAppHash()}>Browse apps</ButtonLink></div>
        : <p role="status" className="text-sm text-slate-400">Reading your apps…</p>)}
      {deployments.length > 0 && (
        <Rows label="Apps">
          {deployments.slice(0, SHOWN).map((app) => {
            const state = appState(app.status)
            return (
              <Row key={app.id} lead={dot(state.tone)} title={app.name} detail={`${app.appType || 'odoo'} · ${machineOf(app.clusterId)} · ${state.word}`}>
                <ButtonLink small href={appHash(app.id)} label={`Open ${app.name}`}>Open</ButtonLink>
              </Row>
            )
          })}
        </Rows>
      )}
      {deployments.length > SHOWN && quiet(`and ${deployments.length - SHOWN} more`)}
    </Card>
  )
}

const opensAt = (row: ProjectRow): string => projectHash({ id: row.tree ? placeIdOfTree(row.tree) : row.id, tab: 'talk' })

const projectSaid = (row: ProjectRow): string | undefined => {
  if (!row.tree) return 'A repository Koala builds and deploys'
  const branches = row.tree.branchCount
  return branches === undefined ? undefined : `${branches} ${branches === 1 ? 'branch' : 'branches'} of work`
}

export function ProjectsList() {
  const trees = useQuery<ProjectListTree[]>({ queryKey: groveKeys.trees(), queryFn: () => listTrees() as Promise<ProjectListTree[]> })
  const projects = useQuery<ProjectListProject[]>({ queryKey: projectKeys.list(), queryFn: () => listProjects<ProjectListProject>() })
  const unread = unreadOf({ projects: trees, 'project repositories': projects })
  const rows = trees.data && projects.data ? joinProjectRows(trees.data, projects.data) : undefined
  return (
    <Card title="Projects" action={more(formatHash('projects'), 'All projects')}>
      {unread && <ReadFailed unread={unread} />}
      {!rows && !unread && <p role="status" className="text-sm text-slate-400">Reading your projects…</p>}
      {rows?.length === 0 && quiet('You have no projects yet.')}
      {rows && rows.length > 0 && (
        <Rows label="Projects">
          {rows.slice(0, SHOWN).map((row) => (
            <Row key={row.id} title={row.name} detail={projectSaid(row)}>
              <ButtonLink small href={opensAt(row)} label={`Open ${row.name}`}>Open</ButtonLink>
            </Row>
          ))}
        </Rows>
      )}
      {rows && rows.length > SHOWN && quiet(`and ${rows.length - SHOWN} more`)}
    </Card>
  )
}

export function RecentTalk() {
  const talk = useTalk()
  const rooms = (talk.projects ?? [])
    .flatMap((project) => project.rooms.flatMap(({ last, ...room }) => (last ? [{ ...room, last, project }] : [])))
    .sort((a, b) => b.last.at.localeCompare(a.last.at))
    .slice(0, SHOWN)
  return (
    <Card title="Recent talk">
      {talk.unread && <ReadFailed unread={talk.unread} />}
      {!talk.settled && <p role="status" className="text-sm text-slate-400">Reading what was said…</p>}
      {talk.projects && rooms.length === 0 && quiet('Nothing has been said in your projects yet.')}
      {rooms.length > 0 && (
        <Rows label="Recent talk">
          {rooms.map(({ conversationId, room, title, unread, named, last, project }) => (
            <Row key={conversationId} title={`${title} · ${project.name}`} detail={`${last.by ? `${last.by}: ` : ''}“${last.said}” · ${ago(last.at)}`}>
              <UnreadCount counted={{ unread, named }} className="self-center" />
              <ButtonLink small href={projectHash({ id: project.id, tab: 'talk', room })} label={`Open ${title} in ${project.name}`}>Open</ButtonLink>
            </Row>
          ))}
        </Rows>
      )}
    </Card>
  )
}

export function MachinesList({ machines, unread }: { machines: readonly LocalAgentDevice[] | undefined; unread: Unread | undefined }) {
  return (
    <Card title="Machines" action={more(machinesHash(), 'All machines')}>
      {unread && <ReadFailed unread={unread} />}
      {!machines && !unread && <p role="status" className="text-sm text-slate-400">Reading your machines…</p>}
      {machines?.length === 0 && <div className="flex items-center justify-between gap-3">{quiet('No machine is added yet.')}<ButtonLink small href={addMachineHash()}>Add my machine</ButtonLink></div>}
      {machines && machines.length > 0 && (
        <Rows label="Machines">
          {machines.slice(0, SHOWN).map((machine) => (
            <Row key={machine.id} lead={dot(machine.online ? 'good' : 'off')} title={machine.name} detail={onlineSaid(machine)}>
              <ButtonLink small href={machineHash(machine.id)} label={`Open ${machine.name}`}>Open</ButtonLink>
            </Row>
          ))}
        </Rows>
      )}
      {machines && machines.length > SHOWN && quiet(`and ${machines.length - SHOWN} more`)}
    </Card>
  )
}

export function ThinksWith({ models, modelId, unread }: { models: UseQueryResult<ModelProvider[]>; modelId: string | undefined; unread: Unread | undefined }) {
  const current = models.data?.find((model) => model.id === modelId)
  const machine = useMachineChoiceLabel(modelId)
  const notRead = firstUnread(unread, unreadOf({ models }), machine.unread)
  const named = current ? modelOptionLabel(current) : machine.label
  const gone = named === undefined && modelId !== undefined && models.data !== undefined && !nothingRead(notRead)
  const change = <ButtonLink small href={modelsHash()} label="Change the model Koala thinks with">Change</ButtonLink>
  return (
    <Card title="Koala thinks with">
      {notRead && <ReadFailed unread={notRead} />}
      <Rows label="Koala thinks with">
        {named !== undefined && (
          <Row lead={dot(current?.chatProblem ? 'warn' : 'good')} title={named} detail={current?.chatProblem ? `It cannot run Koala's chats. ${current.chatProblem}` : undefined}>{change}</Row>
        )}
        {gone && <Row lead={dot('warn')} title={modelId} detail="It is no longer in your list, so agents that name no model will fail.">{change}</Row>}
        {named === undefined && !gone && <li className="flex justify-end py-[11px]">{change}</li>}
      </Rows>
    </Card>
  )
}
