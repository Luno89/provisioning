import { useState, type ReactNode } from 'react'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { Bot } from 'lucide-react'
import type { Agent } from '../../api/agents'
import AgentEditor from './AgentEditor'
import AgentFile from './AgentFile'
import Explorer, { type ExplorerGroup } from './Explorer'
import { AGENT_FILES, isAgentFile, type AgentFileId } from './agent-files'
import { blankAgent } from './agent-forms'
import DeletedDefinitions from './DeletedDefinitions'
import { useAgents, useDefinitionSaves, useDeletedAgents, useProcedureList } from './shared'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { useChanges, useLevel2Runs, useProposals, useScenarios } from '../../../checks'
import { groupAgents } from '../../lib/agent-groups'
import { modelsHash } from '../../../platform'
import { RunsOnItsOwn } from '../../../infrastructure'
import { checksSummary, waitingFor } from '../../../checks'

export default function AgentExplorer() {
  const { slug, part } = useParams({ strict: false }) as { slug?: string; part?: string }
  const { version } = useSearch({ strict: false }) as { version?: string }
  const navigate = useNavigate()
  const agents = useAgents()
  const procedures = useProcedureList()
  const scenarios = useScenarios()
  const runs = useLevel2Runs()
  const proposals = useProposals()
  const changes = useChanges()
  const [fresh, setFresh] = useState<Agent>()
  useDefinitionSaves()

  const all = agents.data ?? []
  const agent = all.find((one) => one.slug === slug)
  const unread = unreadOf({ agents, procedures, checks: scenarios, 'check runs': runs, 'proposed checks': proposals, 'proposed agent changes': changes })
  const file: AgentFileId | undefined = part === undefined ? (slug ? 'overview' : undefined) : isAgentFile(part) ? part : undefined

  const badges = (target: string): Partial<Record<AgentFileId, ReactNode>> => {
    const checks = checksSummary(scenarios.data ?? [], runs.data ?? [], { agent: target })
    const waiting = waitingFor(target, proposals.data ?? [], changes.data ?? [])
    return {
      checks: checks.count === 0 ? null : checks.failing > 0
        ? <span className="ml-auto text-[10px] text-rose-400">{checks.failing} ✕</span>
        : <span className="ml-auto text-[10px] text-emerald-400">{checks.passing} ✓</span>,
      changes: waiting > 0 ? <span className="ml-auto rounded-full bg-amber-500/20 px-1.5 text-[10px] text-amber-300">{waiting}</span> : null,
    }
  }

  const groups: ExplorerGroup[] = groupAgents(all).map((group) => ({
    id: group.id,
    title: group.title,
    items: group.agents.map((one) => {
      const marks = badges(one.slug)
      return {
        id: one.slug,
        label: one.slug,
        mono: true,
        mine: one.mine,
        icon: Bot,
        link: { to: '/agents/agent/$slug', params: { slug: one.slug } },
        files: AGENT_FILES.filter((entry) => entry.id !== 'overview').map((entry) => ({
          id: entry.id,
          title: entry.title,
          icon: entry.icon,
          startsGroup: entry.startsGroup,
          badge: marks[entry.id],
          link: { to: '/agents/agent/$slug/$part', params: { slug: one.slug, part: entry.id } },
        })),
      }
    }),
  }))

  const start = (name: string) => {
    const newSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (!newSlug) return
    setFresh({ ...blankAgent(procedures.data?.procedures[0]?.id ?? 'tool-rounds'), slug: newSlug, name })
  }

  const path = [
    { label: 'Agents', link: { to: '/agents' } },
    ...(fresh ? [{ label: `${fresh.name} (new)` }] : []),
    ...(!fresh && agent ? [{ label: agent.name, link: { to: '/agents/agent/$slug', params: { slug: agent.slug } } }] : []),
    ...(!fresh && agent && file && file !== 'overview' ? [{ label: AGENT_FILES.find((entry) => entry.id === file)?.title ?? file }] : []),
  ]

  return (
    <Explorer
      title="Agents"
      groups={groups}
      selected={slug ? { item: slug, file: file === 'overview' ? undefined : file } : undefined}
      path={path}
      onNew={start}
      newPlaceholder="New agent's name, then Enter"
      loading={agents.isPending}
      unread={unread}
      fill={!fresh && Boolean(agent) && file === 'procedure'}
    >
      {fresh ? (
        <AgentEditor key={fresh.slug} agent={fresh} agents={all} onClose={() => setFresh(undefined)} onSaved={(saved) => { setFresh(undefined); void navigate({ to: '/agents/agent/$slug', params: { slug: saved.slug } }) }} />
      ) : !slug ? (
        <Welcome count={all.length} />
      ) : !agents.data ? null : !agent ? (
        <p className="text-sm text-slate-400">There is no agent called “{slug}”.</p>
      ) : !file ? (
        <p className="text-sm text-slate-400">{agent.name} has no part called “{part}”.</p>
      ) : (
        <AgentFile key={`${agent.slug}-${file}`} agent={agent} file={file} version={version} />
      )}
    </Explorer>
  )
}

function Welcome({ count }: { count: number }) {
  const deleted = useDeletedAgents()
  const unread = unreadOf({ 'deleted agents': deleted })
  return (
    <div className="space-y-6 pt-4">
      <div className="max-w-xl space-y-2 text-sm text-slate-400">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-200"><Bot size={20} className="text-[var(--leaf)]" /> Agents</h2>
        <p>An agent is a procedure plus what it is allowed to touch: its prompt, the tools it is granted, the agents it can hand work to, and the workspace it runs in.</p>
        <p>The {count} agents on the left are grouped by how they are used. Open one to see what makes it up — each part opens here, like a file.</p>
        <p>Which model an agent runs on unless it names its own is set on <a href={modelsHash()} className="text-slate-200 underline">Models</a>.</p>
      </div>
      <div className="max-w-xl space-y-2 text-sm text-slate-400 empty:hidden">
        {unread && <ReadFailed unread={unread} />}
        <DeletedDefinitions kind="agent" deleted={deleted.data ?? []} />
      </div>
      <RunsOnItsOwn />
    </div>
  )
}
