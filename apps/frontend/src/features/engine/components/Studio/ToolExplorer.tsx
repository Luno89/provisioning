import { useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { Wrench } from 'lucide-react'
import type { EngineTool } from '../../api/engineTools'
import ToolEditor from './ToolEditor'
import Explorer, { FileHeader } from './Explorer'
import { CheckList } from '../../../checks'
import { Coverage } from '../../../checks'
import { ToolNotesPanel } from '../../../checks'
import { describeNotes, notesIn } from '../../../checks'
import { useLevel2Runs, useScenarios, useToolNotes } from '../../../checks'
import { useAgents, useProcedureList } from './shared'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { DEPENDENCIES_SAY, TOOL_FILES, toolItem, useToolbox } from './toolbox'
import { blankTool } from './tool-forms'
import { checksSummary, describeChecks } from '../../../checks'

const FILES = TOOL_FILES

type ToolFile = 'overview' | typeof FILES[number]['id']

const isFile = (value: string | undefined): value is ToolFile => value === 'overview' || FILES.some((file) => file.id === value)

export default function ToolExplorer() {
  const { name, part } = useParams({ strict: false }) as { name?: string; part?: string }
  const navigate = useNavigate()
  const toolbox = useToolbox()
  const tools = toolbox.tools
  const [fresh, setFresh] = useState<EngineTool>()

  const all = tools.data ?? []
  const tool = all.find((one) => one.name === name)
  const file: ToolFile | undefined = part === undefined ? (name ? 'overview' : undefined) : isFile(part) ? part : undefined

  const start = (wanted: string) => {
    const slug = wanted.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    if (slug) setFresh(blankTool(slug))
  }

  const path = [
    { label: 'Tools', link: { to: '/agents/tools' } },
    ...(fresh ? [{ label: `${fresh.name} (new)` }] : []),
    ...(!fresh && tool ? [{ label: tool.name, link: { to: '/agents/tools/$name', params: { name: tool.name } } }] : []),
    ...(!fresh && tool && file && file !== 'overview' ? [{ label: FILES.find((entry) => entry.id === file)?.title ?? file }] : []),
  ]

  return (
    <Explorer
      title="Tools"
      groups={toolbox.groups}
      selected={name ? { item: toolItem(name), file: file === 'overview' ? undefined : file } : undefined}
      path={path}
      onNew={start}
      newPlaceholder="New tool's name, then Enter"
      loading={toolbox.loading}
      unread={toolbox.unread}
    >
      {fresh ? (
        <ToolEditor key={fresh.name} tool={fresh} onClose={(savedAs) => { setFresh(undefined); if (savedAs !== undefined) void navigate({ to: '/agents/tools/$name', params: { name: savedAs } }) }} />
      ) : !name ? (
        <ToolboxLanding />
      ) : !tools.data ? null : !tool ? (
        <p className="text-sm text-slate-400">There is no tool called “{name}”.</p>
      ) : !file ? (
        <p className="text-sm text-slate-400">{tool.name} has no part called “{part}”.</p>
      ) : (
        <ToolFileView key={`${tool.name}-${file}`} tool={tool} file={file} />
      )}
    </Explorer>
  )
}

function ToolFileView({ tool, file }: { tool: EngineTool; file: ToolFile }) {
  const navigate = useNavigate()
  const agents = useAgents()
  const procedures = useProcedureList()
  const scenarios = useScenarios()
  const runs = useLevel2Runs()
  const notes = useToolNotes()
  const slugs = (agents.data ?? []).map((one) => one.slug)
  const procedureIds = (procedures.data?.procedures ?? []).map((one) => one.id)
  const entry = FILES.find((one) => one.id === file)
  const unread = unreadOf({ agents, procedures, checks: scenarios, 'check runs': runs, 'tool notes': notes })

  if (file === 'overview') {
    return (
      <div className="space-y-6">
        {unread && <ReadFailed unread={unread} />}
        <header className="space-y-1">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold text-slate-100">
            <span className="font-mono">{tool.name}</span>
            <span className="rounded border border-[var(--bark-600)] px-1.5 text-[10px] font-normal text-slate-400">{tool.mine ? 'yours' : 'built-in'}</span>
          </h1>
          <p className="max-w-3xl text-sm text-slate-400">{tool.summary}</p>
        </header>
        <section className="space-y-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Held by</h2>
          {tool.grantedTo.length === 0
            ? <p className="text-sm text-slate-400">No agent holds it.</p>
            : <p className="flex flex-wrap gap-2 text-sm">{tool.grantedTo.map((slug) => <Link key={slug} to="/agents/agent/$slug" params={{ slug }} className="rounded bg-[var(--bark-800)] px-2 py-0.5 font-mono text-xs text-sky-300 hover:bg-[var(--bark-700)]">{slug}</Link>)}</p>}
        </section>
        <section className="space-y-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">At a glance</h2>
          <ul className="divide-y divide-[var(--bark-800)] rounded-md border border-[var(--bark-700)]">
            {[
              { id: 'definition', says: `${tool.effect === 'read' ? 'only reads' : tool.effect === 'propose' ? 'proposes, never changes' : 'changes things'} · ${tool.command ? `runs ${tool.command}` : `${tool.binding} tool`}` },
              { id: 'checks', says: unreadOf({ scenarios, runs }) ? 'could not be read' : describeChecks(checksSummary(scenarios.data ?? [], runs.data ?? [], { tool: tool.name })) },
              { id: 'learned', says: unreadOf({ notes }) ? 'could not be read' : describeNotes(notesIn(notes.data ?? [], { tool: tool.name })) },
            ].map((fact) => (
              <li key={fact.id}>
                <Link to="/agents/tools/$name/$part" params={{ name: tool.name, part: fact.id }} className="flex items-center gap-3 px-4 py-2.5 hover:bg-[var(--bark-800)]/50">
                  <span className="w-36 shrink-0 text-xs text-slate-400">{FILES.find((one) => one.id === fact.id)?.title}</span>
                  <span className="min-w-0 flex-1 truncate text-sm text-slate-200">{fact.says}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    )
  }

  return (
    <div>
      <FileHeader title={entry?.title ?? file} says={entry?.says} />
      {unread && file === 'checks' && <ReadFailed unread={unread} />}
      {file === 'definition' && <ToolEditor key={`${tool.name}-${tool.mine}`} tool={tool} onDeleted={() => void navigate({ to: '/agents/tools' })} />}
      {file === 'checks' && <CheckList scope={{ tool: tool.name }} agents={tool.grantedTo.length > 0 ? tool.grantedTo : slugs} procedures={procedureIds} />}
      {file === 'coverage' && <Coverage scope={{ tool: tool.name }} />}
      {file === 'learned' && <ToolNotesPanel scope={{ tool: tool.name }} />}
    </div>
  )
}

function ToolboxLanding() {
  return (
    <div className="max-w-xl space-y-4 pt-10 text-sm text-slate-400">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-200"><Wrench size={20} className="text-[var(--leaf)]" /> Tools</h2>
      <p><span className="text-slate-200">Tools</span> are what an agent may call, grouped by what they act on and how far they go: your workspace, the web, or the platform — looking, proposing, or changing. One you write is a command run in the workspace, with the arguments it takes; start it with the name box above.</p>
      <p><span className="text-slate-200">MCP servers</span> serve tools of their own; adding one captures what it serves, and agents holding it are offered those tools. <Link to="/agents/mcp-servers" className="text-sky-300 hover:underline">Add an MCP server</Link></p>
      <p><span className="text-slate-200">Workspace dependencies</span>: {DEPENDENCIES_SAY} Changing what something needs rebuilds the workspace of every agent it reaches. <Link to="/agents/dependencies" className="text-sky-300 hover:underline">Add a workspace dependency</Link></p>
    </div>
  )
}
