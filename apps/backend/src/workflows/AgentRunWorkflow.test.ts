import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROCEDURE_SCHEMA, type Procedure } from '@koala/agent-engine/procedure';
import type { EngineEvent } from '@koala/agent-engine';
import type { ExternalAgentStepArgs, ExternalAgentStepResult, MachineGitOp } from '@koala/engine-core';
import type { ProcedureRunInput, PublishArgs, RunEnvironment } from '../engine-host/temporal/contracts.js';
import { argsOf, ContinuedAsNew, ran, resetTemporal, signal, temporal } from './testing/workflow-api.js';

vi.mock('@temporalio/workflow', async () => (await import('./testing/workflow-api.js')).workflowApi);

const { AgentRunWorkflow } = await import('./AgentRunWorkflow.js');

const place = (id: string, kind: string, settings: Record<string, unknown> = {}) => ({ id, kind, settings, position: { x: 0, y: 0 } });
const wire = (from: string, to: string) => {
  const [[fromNode, fromSocket], [toNode, toSocket]] = [from.split('.'), to.split('.')] as [[string, string], [string, string]];
  return { from: { node: fromNode, socket: fromSocket }, to: { node: toNode, socket: toSocket } };
};
const ending = [place('done', 'finish', { outcome: 'ok' }), place('failed', 'finish', { outcome: 'failed' })];

const HANDS_OFF: Procedure = {
  schema: PROCEDURE_SCHEMA, id: 'hands-off', version: '3', name: 'Hands off', describe: 'delegates', budget: { maxRounds: 2 }, start: 'handOff', groups: [],
  nodes: [place('handOff', 'delegate', { agent: 'research', inputs: '{"question":"why"}' }), ...ending],
  wires: [wire('handOff.outputs', 'done.result'), wire('handOff.reason', 'failed.reason')],
  flow: [{ from: 'handOff', exit: 'ok', to: 'done' }, { from: 'handOff', exit: 'failed', to: 'failed' }],
};

const ON_A_MACHINE: Procedure = {
  schema: PROCEDURE_SCHEMA, id: 'on-a-machine', version: '1', name: 'On a machine', describe: 'hands the task to an agent on a machine', budget: { maxRounds: 2 }, start: 'agent', groups: [],
  nodes: [place('input', 'run-input'), place('who', 'persona'), place('agent', 'external-agent'), ...ending],
  wires: [wire('input.message', 'agent.brief'), wire('who.persona', 'agent.persona'), wire('agent.text', 'done.result'), wire('agent.reason', 'failed.reason')],
  flow: [{ from: 'agent', exit: 'finished', to: 'done' }, { from: 'agent', exit: 'stopped', to: 'failed' }, { from: 'agent', exit: 'failed', to: 'failed' }],
};

const COPY = 'c'.repeat(64);
const NAMES = { procedure: 'a'.repeat(64), agent: 'b'.repeat(64) };
const CHILD_NAMES = { procedure: 'd'.repeat(64), agent: 'e'.repeat(64) };
const WORKSPACE = {
  kind: 'sandbox', id: 'engine-tree-t1', worktree: 'trees/l1',
  workspace: { runId: 'tree-t1', ownerId: 'user-1', agent: 'executor', image: 'koala/base', provides: ['git'], lifetimeMs: 60_000, cpu: '1', memory: '1Gi', egress: [], env: [], egressMode: 'declared', repository: 'the project\'s repository' },
  capabilities: { kind: 'sandbox', lifecycle: 'persistent' },
} as RunEnvironment;

const run = (procedure: Procedure, over: Partial<ProcedureRunInput> = {}, ticket: Partial<ProcedureRunInput['ticket']> = {}): ProcedureRunInput => ({
  ticket: { runId: 'run-1', depth: 0, ownerId: 'user-1', grantId: 'grant-1', agentSlug: 'koala', trigger: 'user', copy: COPY, ...ticket },
  procedure, contentNames: NAMES, inputs: { message: 'Add the label.' }, ...over,
});

const argsOfAll = <T>(activity: string): T[] => temporal.called.filter((call) => call.activity === activity).map((call) => call.args[0] as T);
const events = (): EngineEvent[] => argsOfAll<PublishArgs>('EnginePublishActivity').flatMap((args) => args.events);

beforeEach(() => {
  resetTemporal();
  temporal.answers = {
    EngineLifecycleActivity: () => undefined,
    EngineRunLimitsActivity: () => ({ modelKey: 'm', modelLabel: 'M', limits: { maxRounds: 2 } }),
    EnginePublishActivity: () => undefined,
    EngineRecordTracesActivity: () => undefined,
    EngineRecordEffortActivity: () => undefined,
    EngineSettleClaimsActivity: () => [],
    EngineAutoModeActivity: () => false,
    EngineToolAllowedActivity: () => false,
    EngineNodeActivity: () => ({ outputs: { persona: { slug: 'koala', name: 'Koala', tools: ['run_command'] }, prompt: '', delegates: [] } }),
    EngineResolveAgentActivity: () => ({ found: true, procedure: HANDS_OFF, contentNames: CHILD_NAMES, copy: COPY, tools: [], callableAgents: [] }),
  };
  temporal.childResult = async (runId) => ({ runId, outcome: 'ok', outputs: { answer: 'because' } });
});

describe('a run handing work to another agent', () => {
  it('starts it on the same copy, under its own procedure and names, and records its own steps and effort under the names it ran', async () => {
    expect(await AgentRunWorkflow(run(HANDS_OFF, {}, { modelId: 'models/one' }))).toMatchObject({ runId: 'run-1', outcome: 'ok', outputs: { answer: 'because' } });
    expect(argsOf('EngineResolveAgentActivity')).toMatchObject({ agentSlug: 'research', forRun: 'run-1-research-1', modelId: 'models/one', handedDown: true, handedBy: { runId: 'run-1', copy: COPY } });
    const [child] = temporal.children;
    expect(child).toMatchObject({ workflow: 'AgentRunWorkflow', workflowId: 'run-1-research-1' });
    expect(child!.args[0]).toMatchObject({
      ticket: { runId: 'run-1-research-1', parentRunId: 'run-1', depth: 1, agentSlug: 'research', trigger: 'agent', copy: COPY, modelId: 'models/one', grantId: 'grant-1' },
      procedure: { id: 'hands-off' }, contentNames: CHILD_NAMES, inputs: { question: 'why' },
    });
    const ranIt = { ownerId: 'user-1', runId: 'run-1', agentSlug: 'koala', procedureId: 'hands-off', procedureVersion: '3', procedureContentName: NAMES.procedure, agentContentName: NAMES.agent, copyContentName: COPY };
    expect(argsOf('EngineRecordTracesActivity')).toMatchObject(ranIt);
    expect(argsOfAll<{ traces: { node: string }[] }>('EngineRecordTracesActivity').flatMap((args) => args.traces.map((trace) => trace.node))).toEqual(['handOff', 'done']);
    expect(argsOf('EngineRecordEffortActivity')).toMatchObject({ ...ranIt, outcome: 'ok', ask: 'Add the label.', modelKey: 'm' });
    expect(argsOfAll('EngineLifecycleActivity')).toMatchObject([{ kind: 'run-started', runId: 'run-1' }, { kind: 'run-ended', runId: 'run-1', outcome: 'ok' }]);
  });

  it('starts nothing and says why when the hand-off is refused, or there is no such agent', async () => {
    temporal.answers.EngineResolveAgentActivity = () => ({ found: false, refused: 'koala was stopped from handing work to research while this run was going, so it was not handed over.', callableAgents: [] });
    expect(await AgentRunWorkflow(run(HANDS_OFF))).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('was stopped from handing work to research') as unknown });
    temporal.answers.EngineResolveAgentActivity = () => ({ found: false, callableAgents: [] });
    expect(await AgentRunWorkflow(run(HANDS_OFF))).toMatchObject({ outcome: 'failed', reason: 'research did not finish: there is no agent called "research"' });
    expect(temporal.children).toEqual([]);
  });

  it('stops the agent it handed work to when it is stopped, and says who stopped it', async () => {
    let started: () => void = () => undefined;
    const running = new Promise<void>((done) => { started = done; });
    let end: (outcome: unknown) => void = () => undefined;
    temporal.childResult = () => new Promise((done) => { end = done; started(); });
    const ended = AgentRunWorkflow(run(HANDS_OFF));
    await running;
    await signal('cancelRun', { by: 'ann' });
    expect(temporal.signalled).toEqual([{ workflowId: 'run-1-research-1', name: 'cancelRun', args: [] }]);
    end({ runId: 'run-1-research-1', outcome: 'interrupted', reason: 'the run was cancelled', outputs: {} });
    expect(await ended).toMatchObject({ outcome: 'interrupted' });
    expect(argsOfAll('EngineLifecycleActivity').at(-1)).toMatchObject({ kind: 'run-ended', outcome: 'interrupted', stoppedBy: 'ann' });
  });

  it('stops the agent it handed work to when the stop came while that agent was still starting', async () => {
    temporal.childStarting = () => signal('cancelRun', { by: 'ann' });
    temporal.childResult = async (runId) => ({ runId, outcome: 'interrupted', reason: 'the run was cancelled', outputs: {} });
    expect(await AgentRunWorkflow(run(HANDS_OFF))).toMatchObject({ outcome: 'interrupted' });
    expect(temporal.signalled).toEqual([{ workflowId: 'run-1-research-1', name: 'cancelRun', args: [] }]);
  });

  it('goes on in a new run when its history grows long, with what it did so far and nothing settled yet', async () => {
    temporal.historyLength = 500;
    const continued = await AgentRunWorkflow(run(HANDS_OFF, { continueAfterEvents: 100 })).catch((err: unknown) => err);
    expect(continued).toBeInstanceOf(ContinuedAsNew);
    expect((continued as ContinuedAsNew).args[0]).toMatchObject({ ticket: { runId: 'run-1', copy: COPY }, contentNames: NAMES, continued: { segment: 1, limits: { modelKey: 'm' } } });
    expect(ran()).not.toContain('EngineSettleClaimsActivity');
  });
});

describe('a run handing its workspace\'s work to an agent on a machine', () => {
  type Step = ExternalAgentStepResult | (() => Promise<ExternalAgentStepResult>);
  const ENDED: ExternalAgentStepResult = { state: 'ended', stopReason: 'end_turn', events: [], identity: { name: 'antigravity' }, sessionId: 's1' };
  const CONFLICTED = { brought: false, why: 'label.txt conflicts', conflicts: ['label.txt'] };
  const CHECKS: ExternalAgentStepResult = { state: 'calls', events: [], calls: [{ callId: 'c1', name: 'run_in_workspace', arguments: '{"command":"npm test"}' }] };
  let asked: ExternalAgentStepArgs['op'][];
  let git: MachineGitOp[];

  const onDesk = (steps: Step[], { taken = [], merged = { ok: true, path: '/k', commit: 'c1', conflicts: ['label.txt'] } }: { taken?: object[]; merged?: object } = {}) => {
    asked = [];
    git = [];
    Object.assign(temporal.answers, {
      EngineMachineNameActivity: () => 'Desk',
      EngineMachineSendActivity: () => ({ repo: 'tree', folder: '/work/trees/l1', commit: 'c0' }),
      EngineMachineTakeActivity: () => taken.shift() ?? { brought: true },
      EngineMachineKeepActivity: () => ({ kept: true, commit: 'c2' }),
      EngineMachineDropActivity: () => undefined,
      EngineToolActivity: () => ({ ok: true, digest: 'passed', content: 'all tests passed' }),
      MachineGitActivity: (op: MachineGitOp) => { git.push(op); return op.kind === 'merge' ? merged : { ok: true, path: '/home/me/koala-trees/l1', commit: 'c1' }; },
      ExternalAgentActivity: ({ op }: ExternalAgentStepArgs) => {
        asked.push(op);
        if (op.kind === 'close') return { state: 'closed', events: [] };
        const next = steps.shift();
        if (!next) throw new Error(`the agent was asked to ${op.kind} once more than the test says`);
        return typeof next === 'function' ? next() : next;
      },
    });
    return AgentRunWorkflow(run(ON_A_MACHINE, { environment: WORKSPACE }, { modelId: 'machine:desk:antigravity' }));
  };
  const said = (delta: string): ExternalAgentStepResult => ({ ...ENDED, events: [{ type: 'text', delta }] });

  it('merges what came into the workspace meanwhile into the agent\'s folder, has it resolve the conflict, and brings the work back', async () => {
    const result = await onDesk([ENDED, ENDED], { taken: [CONFLICTED] });
    expect(result).toMatchObject({ outcome: 'ok' });
    expect(asked.map((op) => op.kind)).toEqual(['open', 'prompt', 'close']);
    expect(asked[0]).toMatchObject({ brief: 'Add the label.', path: '/home/me/koala-trees/l1' });
    expect((asked[1] as { text: string }).text).toContain('These files conflict: label.txt. Resolve each conflict so that both your work and the other work are kept');
    expect(git.map((op) => op.kind)).toEqual(['checkout', 'push', 'merge', 'push', 'remove']);
    const [first, workspaceNow] = argsOfAll<{ branch: string }>('EngineMachineSendActivity').map((args) => args.branch) as [string, string];
    expect(workspaceNow).toBe(`${first}-workspace`);
    expect(git[2]).toMatchObject({ kind: 'merge', branch: workspaceNow });
    expect(argsOfAll<{ branch: string }>('EngineMachineDropActivity').map((args) => args.branch)).toEqual([workspaceNow, first]);
    expect(new Set(temporal.called.filter((call) => call.activity === 'MachineGitActivity' || call.activity === 'ExternalAgentActivity').map((call) => call.taskQueue))).toEqual(new Set(['device-desk']));
  });

  it('keeps the work as a branch, and says to update the machine agent, when it is too old to merge', async () => {
    const result = await onDesk([ENDED], { taken: [CONFLICTED], merged: { ok: true, path: '/k', commit: 'c1' } });
    expect(result).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/^the machine agent on Desk is older than this Koala and cannot merge; run the command from Machines on it again to update it; antigravity's work is kept as the branch machine\/desk\//) as unknown });
    expect(git.at(-1)).toMatchObject({ kind: 'push', keep: true });
    expect(events()).toContainEqual(expect.objectContaining({ type: 'notice', level: 'warn', message: expect.stringContaining('Nothing is lost') as unknown }));
  });

  it('keeps the work as a branch when the workspace\'s own work cannot be merged on the machine', async () => {
    const result = await onDesk([ENDED], { taken: [CONFLICTED], merged: { ok: false, error: 'the disk on Desk is full' } });
    expect(result).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('the disk on Desk is full; antigravity\'s work is kept as the branch') as unknown });
  });

  it('runs the agent\'s command in the workspace on its work so far, and gives it the answer', async () => {
    const result = await onDesk([CHECKS, { state: 'running', events: [] }, ENDED]);
    expect(result).toMatchObject({ outcome: 'ok' });
    expect(argsOf('EngineToolActivity')).toMatchObject({ name: 'run_command', arguments: '{"command":"npm test"}' });
    const results = asked.flatMap((op) => (op.kind === 'results' ? op.results : []));
    expect(results).toEqual([{ callId: 'c1', ok: true, content: 'all tests passed' }]);
    expect(git.map((op) => op.kind)).toEqual(['checkout', 'push', 'push', 'remove']);
  });

  it('answers the command with the conflict instead of running it on work that is not merged yet', async () => {
    await onDesk([CHECKS, { state: 'running', events: [] }, ENDED], { taken: [CONFLICTED] });
    const results = asked.flatMap((op) => (op.kind === 'results' ? op.results : []));
    expect(results).toEqual([{ callId: 'c1', ok: false, content: expect.stringMatching(/These files conflict: label\.txt\..*Then call run_in_workspace again\.$/) as unknown }]);
    expect(ran()).not.toContain('EngineToolActivity');
  });

  it('says to update a machine agent that asks for a tool without saying which', async () => {
    const result = await onDesk([{ state: 'calls', events: [] } as unknown as ExternalAgentStepResult]);
    expect(result).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('the machine agent on Desk is older than this Koala; run the command from Machines on it again to update it') as unknown });
  });

  it('stops the agent\'s turn when the run is stopped, and closes its session', async () => {
    const stopping = async (): Promise<ExternalAgentStepResult> => { await signal('cancelRun', { by: 'ann' }); return { state: 'running', events: [] }; };
    expect(await onDesk([stopping, { state: 'ended', stopReason: 'cancelled', events: [], identity: { name: 'antigravity' }, sessionId: 's1' }])).toMatchObject({ outcome: 'interrupted' });
    expect(asked.map((op) => op.kind)).toEqual(['open', 'cancel', 'close']);
    expect(git.map((op) => op.kind)).toEqual(['checkout', 'push', 'remove']);
  });

  it('answers with what the agent said', async () => {
    expect(await onDesk([said('Added the label.')])).toMatchObject({ outcome: 'ok', outputs: { result: 'Added the label.' } });
  });
});
