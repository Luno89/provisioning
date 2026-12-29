import { Link, useNavigate } from '@tanstack/react-router'
import type { Agent } from '../../api/agents'
import AgentEditor, { type AgentSection } from './AgentEditor'
import AgentTryIt from './AgentTryIt'
import DefinitionHistory from './DefinitionHistory'
import ProcedureEditor from './ProcedureEditor'
import { useState } from 'react'
import { Memories } from '../../../memory'
import { CheckList } from '../../../checks'
import { Coverage } from '../../../checks'
import { ComparePanel } from '../../../checks'
import { PracticesPanel } from '../../../checks'
import { ProposalsPanel } from '../../../checks'
import { ChangesPanel } from '../../../checks'
import { useChanges, useLevel2Runs, usePractices, useProposals, useScenarios } from '../../../checks'
import { useAgents, useEngineAgents, useProcedureList } from './shared'
import { AGENT_FILES, type AgentFileId } from './agent-files'
import { nothingRead, unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import ImageContents from '../ImageContents'
import { imageStateText } from '../../lib/image-contents'
import { describeUsage } from '../../lib/agent-groups'
import { checksSummary, describeChecks, describePractices, waitingFor } from '../../../checks'

const EDITOR_SECTIONS: readonly AgentFileId[] = ['prompt', 'procedure', 'tools', 'hand-offs', 'workspace', 'settings']

const SAYS: Partial<Record<AgentFileId, string>> = {
  prompt: 'What it is told, every time it runs.',
  procedure: 'The steps it runs, and what those steps need it to be granted.',
  tools: 'What it may call, and how far it may go with them.',
  'hand-offs': 'The agents it may hand work to.',
  workspace: 'The workspace it runs in, and the hosts it may reach from it.',
  settings: 'Its name, what it is for, and how long its answers and conversations run.',
  history: 'Every version of it that was saved: by whom, when, and what changed.',
  memories: 'Its practices, and the memories it recalls.',
  checks: 'Every check that runs it, hands work to it, or uses its procedure.',
  coverage: 'How reliably it picks its tools, what no check covers yet, and two runs side by side.',
  changes: 'Tests, prompt changes and procedure changes proposed for it, waiting for you.',
  try: 'Run it with a message and watch what it does.',
}

interface AgentFileProps {
  agent: Agent
  file: AgentFileId
  version?: string | undefined
}

export default function AgentFile({ agent, file, version }: AgentFileProps) {
  if (file === 'procedure') return <ProcedureFile agent={agent} />
  const title = AGENT_FILES.find((entry) => entry.id === file)?.title
  return (
    <div className="space-y-4">
      {file !== 'overview' && (
        <header>
          <h1 className="text-lg font-semibold text-slate-100">{title}</h1>
          <p className="text-xs text-slate-500">{SAYS[file]}</p>
        </header>
      )}
      <Body agent={agent} file={file} version={version} />
    </div>
  )
}

function Body({ agent, file, version }: AgentFileProps) {
  const agents = useAgents()
  const engineAgents = useEngineAgents()
  const procedures = useProcedureList()
  const unread = file === 'overview' ? undefined : unreadOf({ agents, procedures, ...(file === 'try' ? { 'agents that can run': engineAgents } : {}) })
  return (
    <>
      {unread && <ReadFailed unread={unread} />}
      <Content agent={agent} file={file} version={version} />
    </>
  )
}

function Content({ agent, file, version }: AgentFileProps) {
  const navigate = useNavigate()
  const agents = useAgents()
  const engineAgents = useEngineAgents()
  const procedures = useProcedureList()
  const slugs = (agents.data ?? []).map((one) => one.slug)
  const procedureIds = (procedures.data?.procedures ?? []).map((one) => one.id)

  if (file === 'overview') return <Overview agent={agent} />
  if (EDITOR_SECTIONS.includes(file)) {
    return (
      <div className="space-y-3">
        <AgentEditor agent={agent} agents={agents.data ?? []} only={file as AgentSection} onSaved={() => undefined} onDeleted={() => void navigate({ to: '/studio/agents' })} />
        {file === 'workspace' && <AgentImagePanel agent={agent} />}
      </div>
    )
  }
  if (file === 'history') return <DefinitionHistory key={version ?? ''} kind="agent" id={agent.slug} current={agent.contentName} open={version} />
  if (file === 'try') return <AgentTryIt agent={engineAgents.data?.find((one) => one.slug === agent.slug)} />
  if (file === 'memories') {
    const recalling = (agents.data ?? []).filter((one) => one.recallsMemories && one.slug !== agent.slug).map((one) => one.slug)
    return (
      <div className="space-y-4">
        <PracticesPanel agent={agent.slug} />
        {agent.recallsMemories
          ? <Memories sharedWith={recalling} />
          : <p className="text-sm text-slate-500">{agent.name} recalls no memories — its procedure, {agent.procedure}, has no Recall memory step. Only its practices reach it.</p>}
      </div>
    )
  }
  if (file === 'checks') return <CheckList scope={{ agent: agent.slug }} agents={slugs} procedures={procedureIds} />
  if (file === 'coverage') {
    return (
      <div className="space-y-4">
        <Coverage scope={{ agent: agent.slug, heldTools: agent.tools }} />
        <details className="rounded-md border border-[var(--bark-700)] p-3">
          <summary className="cursor-pointer text-xs text-slate-400">Compare two runs of its checks</summary>
          <div className="pt-3"><ComparePanel scope={{ agent: agent.slug }} /></div>
        </details>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <ProposalsPanel agent={agent.slug} agents={slugs} procedures={procedureIds} />
      <ChangesPanel agent={agent.slug} />
      <ProposedNothing agent={agent} />
    </div>
  )
}

function ProcedureFile({ agent }: { agent: Agent }) {
  const agents = useAgents()
  const agentsUnread = unreadOf({ agents })
  const [choosing, setChoosing] = useState(false)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--bark-700)] px-6 py-2 text-xs text-slate-400">
        {agent.name} runs <span className="font-mono text-slate-200">{agent.procedure}</span>
        <button type="button" onClick={() => setChoosing(!choosing)} className="ml-2 text-sky-400 hover:underline">{choosing ? 'Close' : 'Run a different procedure'}</button>
      </div>
      {choosing && (
        <div className="shrink-0 border-b border-[var(--bark-700)] px-6 py-3">
          {agentsUnread && <ReadFailed unread={agentsUnread} />}
          <AgentEditor agent={agent} agents={agents.data ?? []} only="procedure" onSaved={() => setChoosing(false)} />
        </div>
      )}
      <div className="min-h-0 flex-1">
        <ProcedureEditor key={agent.procedure} procedureId={agent.procedure} />
      </div>
    </div>
  )
}

function ProposedNothing({ agent }: { agent: Agent }) {
  const proposals = useProposals()
  const changes = useChanges()
  const unread = unreadOf({ 'proposed checks': proposals, 'proposed agent changes': changes })
  const failed = unread && <ReadFailed unread={unread} />
  if (nothingRead(unread) || waitingFor(agent.slug, proposals.data ?? [], changes.data ?? []) > 0) return failed
  return <>{failed}<p className="text-sm text-slate-500">Nothing is waiting. The memory keeper proposes tests and changes for {agent.name} here when something it sees calls for one.</p></>
}

function Overview({ agent }: { agent: Agent }) {
  const scenarios = useScenarios()
  const runs = useLevel2Runs()
  const practices = usePractices()
  const proposals = useProposals()
  const changes = useChanges()
  const waiting = waitingFor(agent.slug, proposals.data ?? [], changes.data ?? [])
  const notRead = { says: 'could not be read', tone: 'text-slate-500' }

  const facts: { file: AgentFileId; says: string; tone?: string }[] = [
    { file: 'procedure', says: `runs ${agent.procedure}` },
    { file: 'tools', says: `holds ${agent.tools.length} tool${agent.tools.length === 1 ? '' : 's'}${agent.maxEffect && agent.maxEffect !== 'write' ? `, ${agent.maxEffect === 'read' ? 'only to read' : 'only to propose'}` : ''}` },
    { file: 'hand-offs', says: (agent.agents ?? []).length ? `hands work to ${(agent.agents ?? []).join(', ')}` : 'hands work to nobody' },
    { file: 'memories', says: `${unreadOf({ practices }) ? 'practices could not be read' : describePractices(practices.data ?? [], agent.slug)} · ${agent.recallsMemories ? 'recalls the shared memories' : 'recalls no memories'}` },
    unreadOf({ scenarios, runs }) ? { file: 'checks', ...notRead } : { file: 'checks', says: describeChecks(checksSummary(scenarios.data ?? [], runs.data ?? [], { agent: agent.slug })) },
    unreadOf({ proposals, changes }) ? { file: 'changes', ...notRead } : { file: 'changes', says: waiting === 0 ? 'nothing waiting for you' : `${waiting} waiting for you`, ...(waiting > 0 ? { tone: 'text-amber-300' } : {}) },
  ]
  const unread = unreadOf({ checks: scenarios, 'check runs': runs, practices, 'proposed checks': proposals, 'proposed agent changes': changes })

  return (
    <div className="space-y-6">
      {unread && <ReadFailed unread={unread} />}
      <header className="space-y-1">
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold text-slate-100">
          {agent.name}
          <span className="font-mono text-sm font-normal text-slate-500">{agent.slug}</span>
          <span className="rounded border border-[var(--bark-600)] px-1.5 text-[10px] font-normal text-slate-400">{agent.mine ? 'yours' : 'built-in'}</span>
        </h1>
        <p className="max-w-3xl text-sm text-slate-400">{agent.description}</p>
      </header>

      <section className="space-y-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">How it is used</h2>
        {(agent.usedBy ?? []).length === 0
          ? <p className="text-sm text-slate-400">Nothing uses it yet: no conversation, tree type, procedure or other agent starts it.</p>
          : (
            <ul className="space-y-1 text-sm text-slate-300">
              {(agent.usedBy ?? []).map((usage) => <li key={`${usage.kind}-${usage.by}`}>{describeUsage(usage)}</li>)}
            </ul>
          )}
      </section>

      <section className="space-y-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">At a glance</h2>
        <ul className="divide-y divide-[var(--bark-800)] rounded-md border border-[var(--bark-700)]">
          {facts.map((fact) => (
            <li key={fact.file}>
              <Link to="/studio/agents/$slug/$part" params={{ slug: agent.slug, part: fact.file }} className="flex items-center gap-3 px-4 py-2.5 hover:bg-[var(--bark-800)]/50">
                <span className="w-36 shrink-0 text-xs text-slate-400">{AGENT_FILES.find((entry) => entry.id === fact.file)?.title}</span>
                <span className={`min-w-0 flex-1 truncate text-sm ${fact.tone ?? 'text-slate-200'}`}>{fact.says}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function AgentImagePanel({ agent }: { agent: Agent }) {
  const image = agent.image
  if (!image) return <p className="text-xs text-slate-500">It runs with no workspace image of its own.</p>
  return (
    <section className="space-y-2" data-testid="agent-image">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Its image</h2>
      <p className={`text-xs ${image.state === 'failed' ? 'text-red-300' : image.state === 'ready' ? 'text-emerald-300/90' : 'text-amber-200'}`}>
        {imageStateText(image.state)}{image.detail ? `: ${image.detail}` : ''}
      </p>
      {image.base && <p className="text-xs text-slate-400">Built on <span className="font-mono">{image.base}</span>, with:</p>}
      <ImageContents contents={image.contents ?? []} empty="Nothing on top of the base: none of its tools, servers or steps needs a workspace dependency." />
    </section>
  )
}
