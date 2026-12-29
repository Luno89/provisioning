import type { ReactElement } from 'react'
import { fireEvent, render as plainRender, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '../../../engine/api/engine'
import { applyInstanceEvents } from '../../../engine/lib/engine-run-state'
import { StoryRun } from './StoryRun'
import { WorkSourceContext, localWorkSourceFor, projectWorkSource } from '../../lib/work-source'
import * as poisoningApi from '../../../engine/api/poisoning'

vi.mock('../../../engine/api/poisoning', async (orig) => ({ ...(await orig<typeof poisoningApi>()), listRunSignals: vi.fn(async () => []) }))

const drawn = async () => ({ procedure: { id: 'do-one-task', name: 'Do one task', nodes: [] }, operations: [], groups: [], withheld: false })
const source = { ...localWorkSourceFor(true), getRunDrawing: drawn } as never

const render = async (ui: ReactElement) => {
  plainRender(<QueryClientProvider client={new QueryClient()}><WorkSourceContext.Provider value={source}>{ui}</WorkSourceContext.Provider></QueryClientProvider>)
  await screen.findByTestId('canvas')
}

vi.mock('../../../engine/lib/procedure-drafts', () => ({ canvasContextFor: () => ({}), groupPathIn: (_procedure: unknown, nodeId: string) => nodeId.split('.').slice(0, -1) }))
vi.mock('../../../engine/components/Studio/ProcedureCanvas', () => ({
  default: ({ procedure, path, states, editable, onOpenGroup }: { procedure: { id: string }; path: string[]; states: Record<string, string>; editable: boolean; onOpenGroup: (id: string) => void }) => (
    <div data-testid="canvas" data-editable={String(editable)}>
      {`${procedure.id} at [${path.join('/')}] ${JSON.stringify(states)}`}
      <button type="button" onClick={() => onOpenGroup('check')}>open check</button>
    </div>
  ),
}))

const events: EngineEvent[] = [
  { type: 'run.started', runId: 'exec-2', at: 't0', agentId: 'executor', loopId: 'do-one-task' },
  { type: 'node.entered', runId: 'exec-2', at: 't1', nodeId: 'claim' },
  { type: 'node.exited', runId: 'exec-2', at: 't1', nodeId: 'claim' },
  { type: 'node.entered', runId: 'exec-2', at: 't2', nodeId: 'turn.call' },
  { type: 'model.requested', runId: 'exec-2', at: '2026-10-11T23:44:02Z', nodeId: 'turn.call', toolNames: ['run_command'] },
  { type: 'thinking', runId: 'exec-2', at: 't3', nodeId: 'turn.call', delta: 'The Save button has no text, so match it by class.' },
  { type: 'tool.called', runId: 'exec-2', at: 't3', nodeId: 'turn.call', callId: 'c1', name: 'run_command', args: '{"command":"odoo-e2e --keep delivery_instructions e2e/delivery-slip.spec.ts"}' },
  { type: 'tool.result', runId: 'exec-2', at: 't4', nodeId: 'turn.call', callId: 'c1', ok: false, digest: 'odoo-e2e: FAILED' },
  { type: 'tool.called', runId: 'exec-2', at: 't5', nodeId: 'tools.approve', callId: 'c2', name: 'run_command', args: '{"command":"odoo-e2e --keep delivery_instructions e2e/delivery-slip.spec.ts"}' },
  { type: 'notice', runId: 'exec-2', at: 't5', level: 'warn', message: 'run_command wants to run; allow it?' },
]

const runOf = (list: EngineEvent[]) => applyInstanceEvents([], list)[0]!

const quiet = events.slice(0, 8)
const shownThrough = (given: unknown) => plainRender(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <WorkSourceContext.Provider value={given as never}><StoryRun run={runOf(quiet)} turnId="grove-run-t1~1" events={quiet} /></WorkSourceContext.Provider>
  </QueryClientProvider>,
)

describe('a run on a story\'s page', () => {
  it('draws its procedure read-only, inside the group of the step it is on, with that step lit', async () => {
    await render(<StoryRun run={runOf(events)} turnId="grove-run-t1~1" events={events} />)

    const canvas = screen.getByTestId('canvas')
    expect(canvas.dataset.editable).toBe('false')
    expect(canvas.textContent).toContain('do-one-task at [turn] {"call":"running"}')
    expect(screen.getByTestId('story-run-now').textContent).toContain('turn.call')
  })

  it('draws the copy that run was started with, asked for by its run and not by the procedure\'s name', async () => {
    const getRunDrawing = vi.fn(drawn)
    shownThrough({ ...(source as object), getRunDrawing })
    expect(await screen.findByTestId('canvas')).toBeInTheDocument()
    expect(getRunDrawing).toHaveBeenCalledWith('grove-run-t1~1', 'exec-2')
    expect(screen.queryByText(/kept to their owner/)).toBeNull()
  })

  it('says to someone who may not read them that what the steps hold is the owner\'s', async () => {
    shownThrough({ ...(source as object), getRunDrawing: async () => ({ ...(await drawn()), withheld: true }) })
    expect(await screen.findByText('What each step is told and set to is kept to their owner.')).toBeInTheDocument()
  })

  it('says it could not read the procedure rather than that it cannot be drawn, and draws it once Koala answers', async () => {
    const fails = vi.fn().mockRejectedValueOnce(new Error('Request failed with status code 502')).mockImplementation(drawn)
    shownThrough({ ...(source as object), getRunDrawing: fails })
    const drawing = within(screen.getByTestId('story-run-procedure'))
    const notice = await drawing.findByRole('alert')
    expect(notice).toHaveTextContent('Koala could not read its procedure do-one-task: Request failed with status code 502')
    expect(screen.queryByText(/cannot be drawn/)).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }))
    expect(await drawing.findByTestId('canvas')).toBeInTheDocument()
    expect(drawing.queryByRole('alert')).toBeNull()
  })

  it('says so when Koala no longer keeps the copy the run worked by', async () => {
    const gone = { ...(source as object), getRunDrawing: async () => { throw Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }) } } as never
    shownThrough(gone)
    expect(await screen.findByText('Koala no longer keeps the copy of "do-one-task" this run worked by, so it cannot be drawn.')).toBeInTheDocument()
    expect(within(screen.getByTestId('story-run-procedure')).queryByRole('alert')).toBeNull()
  })

  it('lets the person look elsewhere, and go back to following it', async () => {
    await render(<StoryRun run={runOf(events)} turnId="grove-run-t1~1" events={events} />)

    fireEvent.click(screen.getByRole('button', { name: '← out of turn' }))
    expect(screen.getByTestId('canvas').textContent).toContain('at [] {"claim":"done","turn":"running"}')
    fireEvent.click(screen.getByRole('button', { name: 'open check' }))
    expect(screen.getByTestId('canvas').textContent).toContain('at [check]')
    fireEvent.click(screen.getByLabelText('Follow the step it is on'))
    expect(screen.getByTestId('canvas').textContent).toContain('at [turn]')
  })

  it('shows each round with its thinking open, the command it ran and what came back, and asks the person when it waits on them', async () => {
    await render(<StoryRun run={runOf(events)} turnId="grove-run-t1~1" events={events} />)

    const round = screen.getByTestId('story-run-round')
    expect(round.querySelector('details')!.hasAttribute('open')).toBe(true)
    expect(round.textContent).toContain('The Save button has no text, so match it by class.')
    expect(screen.getAllByTestId('story-run-call')[0]!.textContent).toContain('odoo-e2e --keep delivery_instructions e2e/delivery-slip.spec.ts')
    expect(screen.getAllByTestId('story-run-call')[0]!.textContent).toContain('· failed')
    expect(screen.getByText('What it gave back')).toBeTruthy()
    expect(screen.getByText('run_command wants to run; allow it?')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Stop/ })).toBeTruthy()
  })

  it('leaves answering and stopping a run that acts for the owner to the owner, even for someone whose role holds work', async () => {
    vi.mocked(poisoningApi.listRunSignals).mockClear()
    const member = projectWorkSource({ ...localWorkSourceFor(false), getRunDrawing: drawn } as never, { can: ['see', 'work'] })
    plainRender(<QueryClientProvider client={new QueryClient()}><WorkSourceContext.Provider value={member}><StoryRun run={runOf(events)} turnId="grove-run-t1~1" events={events} /></WorkSourceContext.Provider></QueryClientProvider>)
    await screen.findByTestId('canvas')
    expect(screen.getByTestId('story-run-round').textContent).toContain('The Save button has no text, so match it by class.')
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull()
    expect(poisoningApi.listRunSignals).not.toHaveBeenCalled()
  })

  it('stops lighting a step once the run has ended', async () => {
    const ended: EngineEvent[] = [...events.slice(0, 8), { type: 'run.finished', runId: 'exec-2', at: 't9', outcome: 'ok' }]
    await render(<StoryRun run={runOf(ended)} turnId="grove-run-t1~1" events={ended} />)

    expect(screen.getByTestId('canvas').textContent).toContain('at [] {"claim":"done"}')
    expect(screen.queryByRole('button', { name: /Stop/ })).not.toBeInTheDocument()
    expect(screen.getByText('ok')).toBeTruthy()
  })

  it('says a run ended because its access was revoked, with the handover note it left, read through the board\'s own source', async () => {
    const listRunEndings = vi.fn(async (_turnId: string, runIds: readonly string[]) => runIds.map((runId) => ({
      runId,
      ended: { how: 'revoked' as const, revokedBecause: 'signed-out-everywhere' as const, at: 't9' },
      handover: { note: 'The delivery slip spec still fails on the Save button.', path: 'handover/exec-2.md' },
    })))
    const revoked: EngineEvent[] = [...events.slice(0, 8), { type: 'run.finished', runId: 'exec-2', at: 't9', outcome: 'interrupted', reason: 'its access was revoked because they signed out everywhere' }]
    plainRender(<QueryClientProvider client={new QueryClient()}><WorkSourceContext.Provider value={{ ...(source as object), listRunEndings } as never}><StoryRun run={runOf(revoked)} turnId="grove-run-t1~1" events={revoked} /></WorkSourceContext.Provider></QueryClientProvider>)

    expect((await screen.findByTestId('run-ended')).textContent).toContain('Ended because the access it worked with was revoked: they signed out everywhere')
    expect(screen.getByTestId('handover-note').textContent).toBe('The delivery slip spec still fails on the Save button.')
    expect(screen.getByTestId('run-ended').textContent).toContain('also in handover/exec-2.md')
    expect(listRunEndings).toHaveBeenCalledWith('grove-run-t1~1', ['exec-2'])
  })
})
