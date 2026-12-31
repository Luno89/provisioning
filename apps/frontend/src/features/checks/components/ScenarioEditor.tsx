import { useState } from 'react'
import { everythingWrong } from '../../../api/client'
import { useTypedText } from '../../platform'
import type { Scenario } from '../api'
import { draftOf, emptyDraft, scenarioFromDraft, type ScenarioDraft } from '../lib/scenario-draft'
import { fieldClass, primaryButton, quietButton, useSaveScenario } from '../shared'

interface ScenarioEditorProps {
  scenario: Scenario | undefined
  agents: string[]
  procedures: string[]
  onClose: () => void
  onSaved: (scenario: Scenario) => void
  saveWith?: (scenario: Scenario) => Promise<Scenario>
  heading?: string | undefined
  blank?: ScenarioDraft | undefined
}

export default function ScenarioEditor({ scenario, agents, procedures, onClose, onSaved, saveWith, heading, blank }: ScenarioEditorProps) {
  const [start] = useState<ScenarioDraft>(() => (scenario ? draftOf(scenario) : blank ?? emptyDraft(agents[0] ?? '')))
  const [draft, setDraft] = useState(start)
  useTypedText(JSON.stringify(draft) === JSON.stringify(start) ? undefined : draft.name || 'a new check')
  const [problems, setProblems] = useState<string[]>([])
  const save = useSaveScenario(onSaved, saveWith)

  const set = <K extends keyof ScenarioDraft>(key: K, value: ScenarioDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))

  const submit = () => {
    const outcome = scenarioFromDraft(draft)
    if ('problems' in outcome) return setProblems(outcome.problems)
    setProblems([])
    save.mutate(outcome.scenario, { onError: (err) => setProblems(everythingWrong(err)) })
  }

  const field = (label: string, key: keyof ScenarioDraft, placeholder = '') => (
    <label className="flex flex-col gap-1 text-xs text-slate-400">
      {label}
      <input
        value={String(draft[key])}
        onChange={(event) => set(key, event.target.value as ScenarioDraft[typeof key])}
        placeholder={placeholder}
        className={fieldClass}
      />
    </label>
  )

  const area = (label: string, key: keyof ScenarioDraft, placeholder = '', rows = 4) => (
    <label className="flex flex-col gap-1 text-xs text-slate-400">
      {label}
      <textarea
        value={String(draft[key])}
        onChange={(event) => set(key, event.target.value as ScenarioDraft[typeof key])}
        rows={rows}
        placeholder={placeholder}
        className={`${fieldClass} font-mono text-xs`}
      />
    </label>
  )

  return (
    <section className="space-y-4 rounded border border-sky-900/60 bg-[var(--bark-900)] p-4">
      <header className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-100">
          {heading ?? (scenario?.mine ? `Editing ${scenario.name}` : scenario ? `Your own copy of ${scenario.name}` : 'A new check')}
        </h2>
        <button type="button" onClick={onClose} className="text-xs text-slate-500 hover:text-slate-200">Close</button>
      </header>

      <div className="grid gap-3 sm:grid-cols-2">
        {field('Id', 'id', 'executor-does-one-task')}
        {field('Name', 'name', 'The executor finishes a task in its sandbox')}

        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Persona
          <select value={draft.agent} onChange={(event) => set('agent', event.target.value)} className={fieldClass}>
            <option value="">choose a persona</option>
            {agents.map((slug) => <option key={slug} value={slug}>{slug}</option>)}
          </select>
        </label>

        {!draft.turn && (
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Procedure
            <select value={draft.procedure} onChange={(event) => set('procedure', event.target.value)} className={fieldClass}>
              <option value="">choose a procedure</option>
              {procedures.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        )}

        {field('Repeats', 'repeats', '1 — repeat a check of behaviour, say 5')}
        {field('Passes when this many pass', 'passAt', 'all of them')}

        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Approvals
          <select
            value={draft.approvals}
            onChange={(event) => set('approvals', event.target.value as 'allow' | 'refuse')}
            className={fieldClass}
          >
            <option value="allow">allow every tool that asks</option>
            <option value="refuse">refuse every tool that asks</option>
          </select>
        </label>
      </div>

      {area('What it checks', 'describe', 'It should claim the task, write the file, and record the task done.', 2)}
      {area('What the run is asked to do', 'message', 'Do the task you have been given.', 3)}

      <div className="grid gap-3 sm:grid-cols-2">
        {area('Extra inputs, as JSON', 'inputs', '{\n  "item": { "id": "write-greeting" }\n}')}
        {area('Scripted answers by node id, as JSON', 'answers', '{\n  "review": "Accepted on the board."\n}')}
      </div>

      {area('The world it wakes up in, as JSON: tasks, files, procedures, memories', 'world', '{\n  "files": { "notes/todo.md": "check the indexes\\n" }\n}', 6)}

      <label className="flex items-center gap-2 text-xs text-slate-400">
        <input
          type="checkbox"
          checked={draft.acceptProposedWork}
          onChange={(event) => set('acceptProposedWork', event.target.checked)}
          className="accent-sky-500"
        />
        A person accepts proposed work when the run waits for one
      </label>

      <fieldset className="flex flex-col gap-3 rounded border border-[var(--bark-700)] p-3">
        <legend className="px-1 text-xs uppercase tracking-wide text-slate-500">What is checked, and who plays the model</legend>
        <label className="flex items-center gap-2 text-xs text-slate-400">
          <input type="checkbox" checked={draft.turn} onChange={(event) => set('turn', event.target.checked)} className="accent-sky-500" />
          One model turn instead of a whole run: its tools are offered, and nothing it asks for runs
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-400">
          <input type="checkbox" checked={draft.onBench} onChange={(event) => set('onBench', event.target.checked)} className="accent-sky-500" />
          Runs on the bench when the model is idle; unticked, it runs only when you start it
        </label>
        {draft.turn && (
          <div className="grid gap-3 sm:grid-cols-2">
            {field('The tool it should choose — blank when it should answer without one', 'choosesTool', 'read_file')}
            {area('And what it should send, as JSON: each one of is, contains, matches or nonEmpty', 'choosesArgs', '[{ "arg": "path", "contains": "package.json" }]', 3)}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {!draft.turn && area('One step instead of a whole run: the node, its settings and inputs, as JSON', 'step', '{ "node": "call-tool", "settings": { "tool": "write_file", "args": "{\\"path\\":\\"a.md\\",\\"content\\":\\"hi\\"}" } }', 4)}
          {area('A script to play the model instead of yours, as JSON', 'script', '{ "rules": [{ "when": { "offered": ["write_file"], "notCalled": ["write_file"] }, "reply": { "call": [{ "tool": "write_file", "arguments": { "path": "{{directory}}notes.md", "content": "hi" } }] } }, { "when": {}, "reply": { "say": "Done." } }] }', 4)}
        </div>
      </fieldset>

      {!draft.turn && <fieldset className="space-y-3 rounded border border-[var(--bark-700)] p-3">
        <legend className="px-1 text-xs uppercase tracking-wide text-slate-500">What has to be true afterwards</legend>

        <div className="grid gap-3 sm:grid-cols-2">
          {area('Plumbing checks, as JSON', 'plumbing', '{ "turnLog": { "complete": true }, "workspace": { "of": "conversation", "exists": true } }', 4)}
          {area('Stages after the run, each with what has to be true, as JSON', 'stages', '[{ "name": "after the quiet time", "do": { "waitQuiet": true }, "expect": { "workspace": { "of": "conversation", "exists": false } } }]', 4)}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {field('Outcome', 'outcome', 'ok')}
          {field('Tools it has to call, comma separated', 'toolsCalled', 'propose_work')}
          {field('Tools it must not call', 'toolsNotCalled', 'save_procedure')}
          {field('Tools that have to work', 'toolsSucceeded', 'propose_plan')}
          {field('Tools in this order', 'toolsInOrder', 'start_task, mark_done')}
          {field('Within rounds', 'rounds', '8')}
          {field('Within tool calls', 'toolCalls', 'auto')}
          {field('Within total tokens', 'totalTokens', 'auto')}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {area('Hand-offs, as JSON', 'handOffs', '[{ "agent": "research", "atLeast": 2, "together": true }]', 3)}
          {area('Files it writes, as JSON', 'files', '[{ "path": "research/findings.md", "contains": ["5432"] }]', 3)}
          {area('Task states, as JSON', 'expectedTasks', '[{ "id": "t1", "status": "done" }]', 3)}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {field('A procedure it has to leave in the store', 'savedProcedure', 'tidy')}
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            And it has to be
            <select
              value={draft.savedStored}
              onChange={(event) => set('savedStored', event.target.value as 'yes' | 'no')}
              className={fieldClass}
            >
              <option value="yes">stored, and what is stored checks clean</option>
              <option value="no">not stored at all</option>
            </select>
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {field('Provoke this tool to fail', 'provokesTool', 'read_procedure')}
          {field('When', 'provokesWhen', 'no procedure has that id')}
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            And then it has to be
            <select
              value={draft.provokesThen}
              onChange={(event) => set('provokesThen', event.target.value as 'retried' | 'reported')}
              className={fieldClass}
            >
              <option value="reported">reported to the person</option>
              <option value="retried">retried</option>
            </select>
          </label>
        </div>
      </fieldset>}

      {problems.length > 0 && (
        <ul className="space-y-1 rounded border border-rose-900 bg-rose-950/30 p-3">
          {problems.map((problem) => <li key={problem} className="text-xs text-rose-300">{problem}</li>)}
        </ul>
      )}

      <div className="flex gap-2">
        <button type="button" onClick={submit} disabled={save.isPending} className={primaryButton}>
          {save.isPending ? 'Saving…' : 'Save scenario'}
        </button>
        <button type="button" onClick={onClose} className={quietButton}>Cancel</button>
      </div>
    </section>
  )
}
