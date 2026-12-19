import { sandboxDriverFor } from '../testing/host-fixtures.js';
import { anyOf, objectWith } from '../../platform/lib/test-matchers.js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createEventBus, fittedMaxTokens, type AgentDefinition, type EngineEvent, type Monitor, type ModelProvider } from '@koala/agent-engine';
import {
  BUILT_IN_GROUPS,
  DO_ONE_TASK_V2,
  PROCEDURE_SCHEMA,
  TOOL_ROUNDS_V2,
  COMPACT_INSTRUCTIONS,
  COMPACTION_PREFIX,
  builtInCatalogue,
  runProcedure,
  type NodeTrace,
  type Procedure,
} from '@koala/agent-engine/procedure';
import type { ToolContract } from '@koala/engine-core';
import { createAgentRegistry } from '../registries/registry.js';
import { createEnvironmentResolver } from '../sandboxes/environments.js';
import { createRunEnvironments } from '../sandboxes/run-environments.js';
import type { MemoryItem } from '../drivers/memory-store.js';
import type { RunTicket, ToolCallArgs, ToolCallOutcome } from '../temporal/contracts.js';
import { procedureBuilder } from '@koala/agent-engine/procedure-builder';
import { createProcedureExecutor, withTemperature, type HostNodeServices } from './index.js';
import { inMemoryConversations } from './conversation-nodes.js';
import { INTERACTIVE_CHAT_V4 } from '@koala/agent-engine/procedure';
import { seededAgents } from '../../extensions/seeds.js';
import { grantHeld, grantsHeldInMemory } from '../../engine/testing/run-grants.js';

const GRANTS = grantsHeldInMemory();
const GRANT_ID = await grantHeld(GRANTS);

const CATALOGUE: ToolContract[] = [
  { name: 'run_command', description: 'Run a shell command', binding: 'environment', requires: { terminal: true }, usageGuidance: 'Prefer a dedicated tool when one fits.' },
  { name: 'read_file', description: 'Read a file', binding: 'environment', requires: { filesystem: true } },
  { name: 'write_file', description: 'Write a file', binding: 'environment', requires: { filesystem: true } },
  { name: 'list_dir', description: 'List a directory', binding: 'environment', requires: { filesystem: true } },
  { name: 'search_web', description: 'Search the web', binding: 'network' },
  { name: 'fetch_web_page', description: 'Fetch a page', binding: 'network' },
  { name: 'propose_work', description: 'Propose a unit of work', binding: 'platform' },
  { name: 'request_egress', description: 'Ask for a host to be reachable', binding: 'platform' },
  { name: 'list_tasks', description: 'List tasks', binding: 'platform' },
  { name: 'start_task', description: 'Start a task', binding: 'platform' },
  { name: 'mark_done', description: 'Finish a task', binding: 'platform' },
  { name: 'list_references', description: 'List references', binding: 'platform' },
  { name: 'read_procedure', description: 'Read a procedure', binding: 'platform' },
  { name: 'check_procedure', description: 'Compile a procedure', binding: 'platform' },
  { name: 'save_procedure', description: 'Write a procedure', binding: 'platform' },
];

const SANDBOXED: AgentDefinition = {
  slug: 'sandboxed',
  name: 'Sandboxed',
  description: 'works in a sandbox',
  version: '1',
  prompt: '  You build things in a sandbox.  ',
  procedure: 'tool-rounds',
  guidance: '',
  returns: '',
  failures: [],
  tools: ['run_command', 'read_file', 'search_web', 'request_egress'],
  agents: ['research'],
  budget: { maxRounds: 4 },
  environment: { terminal: true, filesystem: true, languages: ['node'] },
  interface: { workspace: true, outputs: ['summary'] },
};

const CEILINGED: AgentDefinition = {
  ...SANDBOXED,
  slug: 'ceilinged',
  name: 'Ceilinged',
  model: { replyCeiling: 1_234 },
};

const LONG_RUNNER: AgentDefinition = { ...SANDBOXED, slug: 'long-runner', name: 'Long runner', budget: { maxRounds: 40 }, tools: ['read_file'], agents: [] };

const PERSONAS = [...seededAgents(), SANDBOXED, CEILINGED, LONG_RUNNER];

const PROVIDER = {
  id: 'tabby',
  name: 'Tabby',
  source: 'deployment',
  model: 'test-model',
  contextTokens: 32_000,
} as ModelProvider;

type Frame = Record<string, unknown>;

const answer = (content: string): Frame[] => [{ choices: [{ delta: { content }, finish_reason: 'stop' }] }];

const toolCall = (id: string, name: string, args: Record<string, unknown>): Frame[] => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
];

const sseResponse = (frames: readonly Frame[]): Response => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  text: async () => '',
  body: (async function* () {
    for (const frame of frames) yield `data: ${JSON.stringify(frame)}\n`;
    yield 'data: [DONE]\n';
  })(),
} as unknown as Response);

const askedAgainWith = (fetchImpl: { mock: { calls: unknown[][] } }): { role: string; content: string } => {
  expect(fetchImpl.mock.calls).toHaveLength(2);
  const second = JSON.parse((fetchImpl.mock.calls[1] as unknown as [string, { body: string }])[1].body) as { messages: { role: string; content: string }[] };
  const nudge = second.messages.at(-1)!;
  expect(nudge.role).toBe('user');
  return nudge;
};

const offeredIn = (sent: { tools?: unknown[] }): string[] => (sent.tools ?? []).map((tool) => (tool as { function: { name: string } }).function.name);

function observed() {
  const bus = createEventBus();
  const events: EngineEvent[] = [];
  bus.subscribe((event) => { events.push(event); });
  const traces: NodeTrace[] = [];
  return { bus, events, traces };
}

function stubModel(...turns: Frame[][]) {
  let turn = 0;
  const fetchImpl = vi.fn(async () => {
    const frames = turns[Math.min(turn, turns.length - 1)]!;
    turn += 1;
    return sseResponse(frames);
  });
  vi.stubGlobal('fetch', fetchImpl);

  return {
    fetchImpl,
    bodies: () => fetchImpl.mock.calls.map((call) => JSON.parse((call as unknown as [string, { body: string }])[1].body) as {
      messages: { role: string; content: string; tool_calls?: unknown[]; tool_call_id?: string }[];
      tools?: unknown[];
      max_tokens: number;
    }),
  };
}

function world(over: { memories?: MemoryItem[]; tools?: (args: ToolCallArgs) => Promise<ToolCallOutcome> } = {}) {
  const registry = createAgentRegistry({
    agentStore: { list: async () => PERSONAS },
    toolCatalogue: { list: async () => CATALOGUE },
  });
  const released: string[] = [];
  const resolver = createEnvironmentResolver({
    registry,
    environments: createRunEnvironments({
      provision: async (request) => sandboxDriverFor(request),
    }),
    images: { ensure: async (plan) => plan.base, exists: async () => true, start: async (plan) => ({ state: 'ready' as const, reference: plan.base }), standing: async (plan) => ({ state: 'ready' as const, reference: plan.base }) },
    tools: async () => [],
  });
  const environments = {
    describe: (ticket: RunTicket) => resolver.describe(ticket),
    release: async (runId: string) => {
      released.push(runId);
      await resolver.release(runId);
    },
  };
  const toolRuns = vi.fn(over.tools ?? (async () => ({ ok: true, digest: 'done', content: 'done' })));
  const saved: MemoryItem[] = [];

  const services: HostNodeServices = {
    grants: GRANTS,
    conversations: inMemoryConversations(),
    registry,
    models: { resolveBaseUrl: async () => ({ provider: PROVIDER, baseUrl: 'https://models.test/v1', apiKey: 'k' }) },
    tools: { run: toolRuns },
    environments,
    memories: { list: async () => over.memories ?? [], save: async (item) => { saved.push(item); }, index: async () => undefined, unindex: async () => undefined, search: async () => (over.memories ?? []).map((memory) => memory.id), markedProjects: async () => [] },
    now: () => '2026-09-16T00:00:00.000Z',
    newId: () => 'memory-1',
  };

  return { services, toolRuns, released, saved };
}

const identity = (slug: string, runId = `run-${slug}`) => ({
  runId,
  depth: 0,
  agentId: slug,
  loopId: 'tool-rounds',
  loopVersion: '2',
  trigger: 'user' as const,
});

function runV2(
  services: HostNodeServices,
  slug: string,
  procedure: Procedure = TOOL_ROUNDS_V2,
  over: {
    traces?: NodeTrace[];
    message?: string;
    launch?: Partial<Parameters<typeof runProcedure>[0]['launch']>;
    inputs?: Record<string, unknown>;
    bus?: Parameters<typeof runProcedure>[0]['bus'];
  } = {},
) {
  return runProcedure({
    procedure,
    catalogue: builtInCatalogue(),
    groups: BUILT_IN_GROUPS,
    executor: createProcedureExecutor(services, { registry: services.registry as never }),
    identity: identity(slug),
    launch: { ownerId: 'user-1', grantId: GRANT_ID, ...(over.launch ?? {}) },
    inputs: { message: over.message ?? 'get on with it', ...(over.inputs ?? {}) },
    ...(over.bus ? { bus: over.bus } : {}),
    ...(over.traces ? { onTrace: (trace) => over.traces!.push(trace) } : {}),
  });
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('how much room a reply gets', () => {
  const roomFor = (chars: number) => fittedMaxTokens(
    { contextTokens: 32_000, contextMargin: 1000, minReplyTokens: 512 } as never,
    Number.MAX_SAFE_INTEGER,
    chars,
    32_000,
  );

  it('gives a reply whatever the window has room for, however many runs the model has behind it', async () => {
    const { services } = world();
    const model = stubModel(answer('ok'));

    await runV2(services, 'research');
    const [sent] = model.bodies();
    const chars = sent!.messages.reduce((total, message) => total + message.content.length, 0);

    expect(sent!.max_tokens).toBe(roomFor(chars));
    expect(sent!.max_tokens).toBeGreaterThan(4096);
  });

  it('reports the cap that cut a reply off, so the next run can be given more', async () => {
    const { services } = world();
    stubModel([{ choices: [{ delta: { content: 'as far as it g' } }] }, { choices: [{ delta: {}, finish_reason: 'length' }] }]);

    const result = await runV2(services, 'ceilinged');

    expect(result.counters.cappedAt).toBe(1_234);
  });

  it('says nothing was cut off when the model finished on its own', async () => {
    const { services } = world();
    stubModel(answer('all of it'));

    const result = await runV2(services, 'ceilinged');

    expect(result.counters.cappedAt).toBe(0);
  });

  it('lets a persona set its own ceiling', async () => {
    const { services } = world();
    const model = stubModel(answer('ok'));

    await runV2(services, 'ceilinged');

    expect(model.bodies()[0]!.max_tokens).toBe(1_234);
  });
});

describe('calling the model', () => {
  const streamed = (...frames: Frame[]) => {
    const fetchImpl = vi.fn(async () => sseResponse(frames));
    vi.stubGlobal('fetch', fetchImpl);
    return fetchImpl;
  };

  it('sends the agent its own prompt, its environment and its tools, not a bare user message', async () => {
    const { services } = world();
    const model = stubModel(answer('ok'));

    await runV2(services, 'sandboxed');
    const [sent] = model.bodies();
    const system = sent!.messages.find((message) => message.role === 'system');

    expect(system, 'the model was called with no system prompt at all').toBeDefined();
    expect(system!.content).toContain('YOUR EXECUTION ENVIRONMENT');
    expect(system!.content.startsWith('You build things in a sandbox.')).toBe(true);
    expect(sent!.messages.at(-1)).toMatchObject({ role: 'user', content: 'get on with it' });
    expect(sent!.tools?.length ?? 0).toBeGreaterThan(0);
  });

  it('streams thinking and content onto the bus while returning the finished reply', async () => {
    streamed(
      { choices: [{ delta: { reasoning_content: 'weighing it up' } }] },
      { choices: [{ delta: { content: 'the answer' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    );

    const { services } = world();
    const bus = createEventBus();
    const events: EngineEvent[] = [];
    bus.subscribe((event) => { events.push(event); });

    const result = await runV2(services, 'sandboxed', TOOL_ROUNDS_V2, { bus });

    expect(result.outcome).toBe('ok');
    expect(events.filter((event) => event.type === 'thinking')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'content')).toHaveLength(1);
    expect(events.find((event) => event.type === 'content')).toMatchObject({ runId: 'run-sandboxed', delta: 'the answer' });
  });

  it('asks again from the start when the model\'s server drops the answer part way, and says so', async () => {
    let chats = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/models')) return new Response('{}', { status: 200 });
      chats += 1;
      const frames = chats === 1 ? [{ choices: [{ delta: { content: 'half an ' } }] }] : [{ choices: [{ delta: { content: 'the whole answer' }, finish_reason: 'stop' }] }];
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        body: (async function* () {
          for (const frame of frames) yield `data: ${JSON.stringify(frame)}\n`;
          if (chats === 1) throw Object.assign(new TypeError('terminated'), { cause: { code: 'UND_ERR_SOCKET' } });
          yield 'data: [DONE]\n';
        })(),
      } as unknown as Response;
    }));

    const { services } = world();
    const { bus, events, traces } = observed();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let result: Awaited<ReturnType<typeof runV2>>;
    try {
      const running = runV2(services, 'sandboxed', TOOL_ROUNDS_V2, { bus, traces });
      await vi.advanceTimersByTimeAsync(2_499);
      expect(chats, 'it waits at least half the layer\'s first 5 s before asking whether the server answers').toBe(1);
      await vi.advanceTimersByTimeAsync(2_501);
      result = await running;
    } finally {
      vi.useRealTimers();
    }

    expect(result.outcome).toBe('ok');
    expect(chats).toBe(2);
    expect(events.find((event) => event.type === 'notice')).toMatchObject({
      level: 'warn',
      message: 'the connection to Tabby was lost (terminated (UND_ERR_SOCKET)); the question is asked again from the start once it answers',
    });
    const call = traces.find((trace) => trace.kind === 'call-model');
    expect((call?.outputs as { content: string }).content).toBe('the whole answer');
  });

  it('asks again when the model goes in circles, showing it where it was stuck, and goes on with the answer', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      const frames = calls === 1
        ? [{ choices: [{ delta: { reasoning_content: 'should I run the spec or write my own? should I run the spec or write my own?' } }] }, { choices: [{ delta: { content: 'never gets here' } }] }]
        : [{ choices: [{ delta: { content: 'I ran the spec; it passes.' }, finish_reason: 'stop' }] }];
      return sseResponse(frames);
    });
    vi.stubGlobal('fetch', fetchImpl);

    let watched = 0;
    const spinning = (): Monitor => {
      watched += 1;
      return watched === 1 ? { name: 'spinning', onThinking: () => 'caught looping' } : { name: 'spinning' };
    };
    const { services } = world();
    const { bus, events, traces } = observed();

    const result = await runV2({ ...services, streamMonitors: () => [spinning()] }, 'sandboxed', TOOL_ROUNDS_V2, { bus, traces });

    expect(result.outcome).toBe('ok');
    const nudge = askedAgainWith(fetchImpl);
    expect(nudge.content).toContain('going in circles');
    expect(nudge.content).toContain('should I run the spec or write my own?');
    expect(events.find((event) => event.type === 'notice')).toMatchObject({
      level: 'warn',
      message: 'its thinking went in circles (caught looping (spinning)); it was asked again, shown where it was stuck and told to decide',
    });
    const call = traces.find((trace) => trace.kind === 'call-model');
    expect((call?.outputs as { content: string }).content).toBe('I ran the spec; it passes.');
  });

  it('stops the run when the model, asked again, goes round the same circle', async () => {
    const model = streamed(
      { choices: [{ delta: { reasoning_content: 'round and round' } }] },
      { choices: [{ delta: { content: 'never gets here' } }] },
    );

    const spinning: Monitor = { name: 'spinning', onThinking: () => 'caught looping' };
    const { services } = world();

    const result = await runV2({ ...services, streamMonitors: () => [spinning] }, 'sandboxed');

    expect(result.outcome).toBe('interrupted');
    expect(result.reason).toContain('caught looping (spinning)');
    expect(model).toHaveBeenCalledTimes(2);
  });

  it('asks again when the model ends its turn with its answer left in its thinking, showing it what it wrote, and goes on with the answer', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return sseResponse(calls === 1
        ? [{ choices: [{ delta: { reasoning_content: 'The module installs and its two tests pass. Summary: I added the field and its view.' }, finish_reason: 'stop' }] }]
        : [{ choices: [{ delta: { content: 'I added the field and its view; the module installs and its tests pass.' }, finish_reason: 'stop' }] }]);
    });
    vi.stubGlobal('fetch', fetchImpl);
    const { services } = world();
    const { bus, events, traces } = observed();

    const result = await runV2(services, 'sandboxed', TOOL_ROUNDS_V2, { bus, traces });

    expect(result.outcome).toBe('ok');
    const nudge = askedAgainWith(fetchImpl);
    expect(nudge.content).toContain('ended your turn without an answer');
    expect(nudge.content).toContain('Summary: I added the field and its view.');
    expect(events.find((event) => event.type === 'notice')).toMatchObject({
      level: 'warn',
      message: 'it ended its turn with nothing but its thinking; it was asked again for its answer, shown what it had written',
    });
    const call = traces.find((trace) => trace.kind === 'call-model');
    expect((call?.outputs as { content: string }).content).toBe('I added the field and its view; the module installs and its tests pass.');
  });

  it('ends the run as one that said nothing when the model, asked again, ends its turn in the same thinking', async () => {
    const model = streamed({ choices: [{ delta: { reasoning_content: 'Summary: I added the field and its view.' }, finish_reason: 'stop' }] });
    const { services } = world();

    const result = await runV2(services, 'sandboxed');

    expect(result.outcome).toBe('failed');
    expect(result.reason).toBe('stopped without saying what it did');
    expect(model).toHaveBeenCalledTimes(2);
  });

  it('caps repeated silent nudges even when the model varies its thinking each time', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return sseResponse([
        { choices: [{ delta: { reasoning_content: `distinct silent reflection number ${calls} with completely unique words ${String(calls).repeat(12)}` }, finish_reason: 'stop' }] },
      ]);
    });
    vi.stubGlobal('fetch', fetchImpl);
    const { services } = world();

    const result = await runV2(services, 'sandboxed');

    expect(result.outcome).toBe('failed');
    expect(result.reason).toBe('stopped without saying what it did');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('resolves the endpoint for the persona that is being called', async () => {
    const { services } = world();
    const resolveBaseUrl = vi.fn(services.models.resolveBaseUrl);
    stubModel(answer('ok'));

    await runV2({ ...services, models: { resolveBaseUrl } }, 'research', TOOL_ROUNDS_V2, { launch: { modelId: 'chosen-model' } });

    expect(resolveBaseUrl).toHaveBeenCalledWith('user-1', 'chosen-model', undefined);
  });
});

describe('running tool-rounds node by node', () => {
  it('sizes the reply against the prompt it actually sends', async () => {
    const { services } = world();
    const model = stubModel(answer('ok'));

    await runV2(services, 'ceilinged');
    const [sent] = model.bodies();
    const chars = sent!.messages.reduce((total, message) => total + message.content.length, 0);

    expect(sent!.max_tokens).toBe(fittedMaxTokens(
      { contextTokens: 32_000, contextMargin: 1000, minReplyTokens: 512 } as never,
      1_234,
      chars,
      32_000,
    ));
  });

  it('runs the tools a reply asks for and answers each call by id on the next turn', async () => {
    const { services, toolRuns } = world({ tools: async () => ({ ok: true, digest: '{"scripts":{}}', content: '{"scripts":{}}' }) });
    const model = stubModel(toolCall('call-7', 'read_file', { path: 'package.json' }), answer('There is no build script.'));
    const traces: NodeTrace[] = [];

    const result = await runV2(services, 'sandboxed', TOOL_ROUNDS_V2, { traces });
    const [, second] = model.bodies();

    expect(result.outcome).toBe('ok');
    expect(toolRuns).toHaveBeenCalledWith(objectWith({
      name: 'read_file',
      arguments: '{"path":"package.json"}',
      callId: 'call-7',
      granted: SANDBOXED.tools,
      environment: objectWith({ id: anyOf(String) }),
    }));
    expect(second!.messages.slice(1)).toEqual([
      { role: 'user', content: 'get on with it' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call-7', type: 'function', function: { name: 'read_file', arguments: '{"path":"package.json"}' } }] },
      { role: 'tool', content: '{"scripts":{}}', tool_call_id: 'call-7', name: 'read_file' },
    ]);
    expect(traces.filter((trace) => trace.kind === 'call-model').map((trace) => trace.exit)).toEqual(['toolCalls', 'answered']);
    expect(result.counters).toMatchObject({ rounds: 2, toolCalls: 1 });
  });

  it('releases the sandbox however the run ends', async () => {
    const { services, released } = world();
    stubModel(answer(''));

    const result = await runV2(services, 'sandboxed');

    expect(result).toMatchObject({ outcome: 'failed', reason: 'stopped without saying what it did' });
    expect(released).toEqual(['run-sandboxed']);
  });

  it('ends the run with the reason when no environment can be provided', async () => {
    const { services } = world();
    services.environments.describe = async () => { throw new Error('the cluster is unreachable'); };
    stubModel(answer('ok'));

    expect(await runV2(services, 'sandboxed')).toMatchObject({
      outcome: 'failed',
      reason: 'no environment could be provided: the cluster is unreachable',
    });
  });

  it('keeps working through failed tool calls, however many, and answers in the end', async () => {
    const { services } = world({ tools: async () => ({ ok: false, digest: 'permission denied', content: 'permission denied' }) });
    stubModel(
      toolCall('c1', 'run_command', { command: 'a' }),
      toolCall('c2', 'run_command', { command: 'b' }),
      toolCall('c3', 'run_command', { command: 'c' }),
      toolCall('c4', 'run_command', { command: 'd' }),
      toolCall('c5', 'run_command', { command: 'e' }),
      answer('I could not run any of them: permission denied each time.'),
    );

    expect(await runV2(services, 'sandboxed')).toMatchObject({ outcome: 'ok' });
  });

  it('puts memories in the prompt, which today\'s engine never did', async () => {
    const memory: MemoryItem = {
      id: 'm1', ownerId: 'user-1', category: 'environment_facts', scope: 'global', status: 'active',
      title: 'Registry', text: 'Images are pushed to the in-cluster Gitea registry.', createdAt: '2026-09-01', updatedAt: '2026-09-01',
    };
    const { services } = world({ memories: [memory] });
    const model = stubModel(answer('ok'));

    await runV2(services, 'research');

    expect(model.bodies()[0]!.messages[0]!.content).toContain('- Registry: Images are pushed to the in-cluster Gitea registry.');
  });

  it('puts a memory kept for one model only in that model\'s prompt', async () => {
    const kept = (id: string, title: string, model?: string): MemoryItem => ({
      id, ownerId: 'user-1', category: 'lessons_learned', scope: 'global', status: 'active', ...(model ? { model } : {}),
      title, text: `${title} applies.`, createdAt: '2026-09-01', updatedAt: '2026-09-01',
    });
    const { services } = world({ memories: [kept('m1', 'Everyone'), kept('m2', 'This model', PROVIDER.model), kept('m3', 'Another model', 'someone/else')] });
    const model = stubModel(answer('ok'));

    await runV2(services, 'research');

    const system = model.bodies()[0]!.messages[0]!.content;
    expect(system).toContain('- Everyone: Everyone applies.');
    expect(system).toContain('- This model: This model applies.');
    expect(system).not.toContain('Another model');
  });
});

describe('host nodes', () => {
  it('uses the run\'s sampling over the persona\'s, and a set temperature over both', () => {
    const persona = { toolTurn: { temperature: 0.6, top_p: 0.9 }, conversation: { temperature: 0.7 } };

    expect(withTemperature(persona, undefined)).toBe(persona);
    expect(withTemperature(persona, 0.2)).toEqual({ toolTurn: { temperature: 0.2, top_p: 0.9 }, conversation: { temperature: 0.2 } });
    expect(withTemperature(undefined, 0.2)).toEqual({ toolTurn: { temperature: 0.2 }, conversation: { temperature: 0.2 } });
  });
});

describe('deciding yes or no with a model', () => {
  const deciding: Procedure = {
    schema: PROCEDURE_SCHEMA,
    id: 'decide-check',
    version: '1',
    name: 'Decide check',
    describe: '',
    budget: {},
    start: 'verdict',
    nodes: [
      { id: 'persona', kind: 'persona', settings: {}, position: { x: 0, y: 0 } },
      { id: 'model', kind: 'choose-model', settings: {}, position: { x: 0, y: 0 } },
      { id: 'judged', kind: 'text', settings: { text: 'Verdict: unproven. Only two inputs were tried.' }, position: { x: 0, y: 0 } },
      { id: 'verdict', kind: 'decide', settings: { question: 'Does this verdict say the work passed?' }, position: { x: 0, y: 0 } },
      { id: 'passed', kind: 'finish', settings: { outcome: 'ok', reason: 'passed' }, position: { x: 0, y: 0 } },
      { id: 'notPassed', kind: 'finish', settings: { outcome: 'failed', reason: 'did not pass' }, position: { x: 0, y: 0 } },
      { id: 'unclear', kind: 'finish', settings: { outcome: 'failed', reason: 'unclear' }, position: { x: 0, y: 0 } },
    ],
    wires: [
      { from: { node: 'persona', socket: 'persona' }, to: { node: 'model', socket: 'persona' } },
      { from: { node: 'model', socket: 'binding' }, to: { node: 'verdict', socket: 'binding' } },
      { from: { node: 'judged', socket: 'text' }, to: { node: 'verdict', socket: 'text' } },
    ],
    flow: [
      { from: 'verdict', exit: 'yes', to: 'passed' },
      { from: 'verdict', exit: 'no', to: 'notPassed' },
      { from: 'verdict', exit: 'unsure', to: 'unclear' },
    ],
    groups: [],
  };

  it('asks the question about the text and leaves by the answer the model gave, counting the call as a round', async () => {
    const { services } = world();
    const model = stubModel(answer('No\nThe judge said it was unproven.'));
    const traces: NodeTrace[] = [];

    const result = await runV2(services, 'sandboxed', deciding, { traces });
    const [body] = model.bodies();

    expect(result).toMatchObject({ outcome: 'failed', reason: 'did not pass', counters: { rounds: 1 } });
    expect(body!.messages.at(-1)?.content).toBe('Question: Does this verdict say the work passed?\n\nText:\nVerdict: unproven. Only two inputs were tried.');
    expect(traces.find((trace) => trace.kind === 'decide')?.outputs).toEqual({ decision: 'no', why: 'No\nThe judge said it was unproven.' });
  });

  it('gives the decision the room the window has, rather than a fixed cap', async () => {
    const { services } = world();
    const model = stubModel(answer('No'));

    await runV2(services, 'sandboxed', deciding);
    const [body] = model.bodies();
    const chars = body!.messages.reduce((total, message) => total + message.content.length, 0);

    expect(body!.max_tokens).toBe(fittedMaxTokens(
      { contextTokens: 32_000, contextMargin: 1000, minReplyTokens: 512 } as never,
      Number.MAX_SAFE_INTEGER,
      chars,
      32_000,
    ));
  });

  it('treats an answer that is not yes or no as unsure', async () => {
    const { services } = world();
    stubModel(answer('It depends on what was expected.'));

    expect(await runV2(services, 'sandboxed', deciding)).toMatchObject({ reason: 'unclear' });
  });

  it('asks no model of Koala\'s own when the run\'s model is a coding agent on the person\'s machine, and says the step needs Where It Runs to hand the work to that agent', async () => {
    const { services } = world();
    const asked = vi.fn(services.models.resolveBaseUrl);
    const model = stubModel(answer('Yes'));

    const result = await runV2({ ...services, models: { resolveBaseUrl: asked } }, 'sandboxed', deciding, { launch: { modelId: 'machine:desk:antigravity' } });

    expect(result.outcome).toBe('failed');
    expect(result.reason).toContain('antigravity on your machine is this run\'s model');
    expect(result.reason).toContain('Where It Runs');
    expect(asked).not.toHaveBeenCalled();
    expect(model.bodies()).toEqual([]);
  });
});

describe('handing a workspace to a delegated run', () => {
  it('lets the child work where the work was done, and leaves the sandbox for its owner to release', async () => {
    const { services, released } = world();
    const model = stubModel(answer('ok'));

    const procedure = procedureBuilder({ catalogue: builtInCatalogue(), groups: BUILT_IN_GROUPS })({
      id: 'hands-over', version: '1', name: 'Hands over', describe: 'Gives its workspace to a child.', budget: {},
    }, (p) => {
      const provision = p.provisionSandbox('provision');
      const look = p.delegate('look', { environment: provision.environment }, { agent: 'research', inputs: '{"question":"what is here"}' });
      const done = p.finish('done', {}, { outcome: 'ok' });
      const unavailable = p.finish('unavailable', { reason: provision.reason }, { outcome: 'failed' });
      const release = p.releaseSandbox('release', { environment: provision.environment });
      const released2 = p.finish('released', {}, { outcome: 'ok' });

      p.start(provision);
      p.cleanup(release);
      provision.on('ready', look);
      provision.on('unavailable', unavailable);
      look.on('ok', done);
      look.on('failed', done);
      release.on('done', released2);
      p.layout({ provision: [0, 0], look: [260, 0], done: [520, 0], unavailable: [260, 140], release: [0, 140], released: [260, 280] });
    }).procedure;

    const result = await runV2(services, 'sandboxed', procedure);

    expect(result.outcome).toBe('ok');

    const [childCall] = model.bodies();
    const system = childCall!.messages.find((message) => message.role === 'system')?.content ?? '';

    expect(system, 'the child was not told it has the workspace').toContain('ubi9/nodejs-22');
    expect(system).not.toContain('You have no machine this turn');
    expect(released, 'the child released a sandbox it did not create').toEqual(['run-sandboxed']);
  });
});

describe('what a delegated run opens with', () => {
  const handing = (inputs: string) => procedureBuilder({ catalogue: builtInCatalogue(), groups: BUILT_IN_GROUPS })({
    id: 'hands-over', version: '1', name: 'Hands over', describe: 'Gives a child what it was handed.', budget: {},
  }, (p) => {
    const look = p.delegate('look', {}, { agent: 'research', inputs });
    const done = p.finish('done', {}, { outcome: 'ok' });

    p.start(look);
    look.on('ok', done);
    look.on('failed', done);
    p.layout({ look: [0, 0], done: [260, 0] });
  }).procedure;

  const opening = async (inputs: string): Promise<string | undefined> => {
    const { services } = world();
    const model = stubModel(answer('ok'));

    await runV2(services, 'sandboxed', handing(inputs));

    const [childCall] = model.bodies();
    return childCall!.messages.find((message) => message.role === 'user')?.content;
  };

  it('labels what the parent handed it, when the parent wrote no opening line', async () => {
    expect(await opening('{"question":"what is here"}')).toBe('question: what is here');
  });

  it('keeps the opening line the parent wrote, and labels the rest alongside it', async () => {
    expect(await opening('{"question":"what is here","message":"Answer this one question."}'))
      .toBe('Answer this one question.\n\nquestion: what is here');
  });
});

describe('doing one task', () => {
  const task = { id: 'task-1', title: 'Write hello.txt', doneMeans: 'hello.txt contains the word hello' };

  const doTask = (services: HostNodeServices) => runProcedure({
    procedure: DO_ONE_TASK_V2,
    catalogue: builtInCatalogue(),
    groups: BUILT_IN_GROUPS,
    executor: createProcedureExecutor(services, { registry: services.registry as never }),
    identity: { ...identity('executor'), loopId: 'do-one-task' },
    launch: { ownerId: 'user-1', grantId: GRANT_ID },
    inputs: { item: task, message: JSON.stringify({ item: task }) },
  });

  it('asks the judge about the work, has a model read the verdict, and marks the task done when it passed', async () => {
    const { services, toolRuns } = world();
    const model = stubModel(answer('I wrote hello.txt with the word hello in it.'), answer('Verdict: met. The file holds the word.'), answer('yes\nThe judge says it is met.'));

    const result = await doTask(services);
    const [, judged, decided] = model.bodies();

    expect(result).toMatchObject({ outcome: 'ok' });
    expect(judged!.messages.at(-1)?.content).toBe(`work: I wrote hello.txt with the word hello in it.\n\nexpected: ${task.doneMeans}`);
    expect(decided!.messages.at(-1)?.content).toContain('Verdict: met. The file holds the word.');
    expect(toolRuns.mock.calls.map(([call]) => [call!.name, JSON.parse(call!.arguments) as unknown])).toEqual([
      ['start_task', { taskId: 'task-1' }],
      ['task_status', { taskId: 'task-1' }],
      ['mark_done', { taskId: 'task-1', evidence: 'I wrote hello.txt with the word hello in it.' }],
    ]);
  });

  it('stops when the model said the task waits, judging and recording nothing', async () => {
    const { services, toolRuns } = world({ tools: async (call: { name: string }) => (call.name === 'task_status' ? { ok: true, digest: 'Write hello.txt is waiting', content: 'waiting' } : { ok: true, digest: 'done', content: 'done' }) });
    const model = stubModel(answer('The workspace is being rebuilt with what I need; the task waits.'));

    const result = await doTask(services);

    expect(result).toMatchObject({ outcome: 'ok', reason: 'the task waits for something it asked for; it is taken up again when that is there' });
    expect(model.bodies()).toHaveLength(1);
    expect(toolRuns.mock.calls.map(([call]) => call!.name)).toEqual(['start_task', 'task_status']);
  });

  it('marks the task failed, saying why, when the verdict is not a pass', async () => {
    const { services, toolRuns } = world();
    stubModel(answer('I think it is done.'), answer('Verdict: unproven. Nothing shows the file exists.'), answer('no\nThe judge found no evidence the file exists.'));

    const result = await doTask(services);

    expect(result).toMatchObject({ outcome: 'failed', reason: 'the judge did not accept the work' });
    expect(toolRuns.mock.calls.map(([call]) => [call!.name, JSON.parse(call!.arguments) as unknown])).toEqual([
      ['start_task', { taskId: 'task-1' }],
      ['task_status', { taskId: 'task-1' }],
      ['mark_failed', { taskId: 'task-1', reason: 'no\nThe judge found no evidence the file exists.' }],
    ]);
  });
});

describe('a tool the procedure does itself', () => {
  const withHandledStep = (shared: boolean): Procedure =>
    procedureBuilder({ catalogue: builtInCatalogue(), groups: BUILT_IN_GROUPS })({
      id: 'handled', version: '1', name: 'Handled', describe: 'Claims a task, then calls the model.', budget: {},
    }, (p) => {
      const persona = p.persona('persona');
      const input = p.runInput('input');
      const claim = p.callTool('claim', { persona: persona.persona }, {
        tool: 'start_task',
        args: '{"taskId":"t-1"}',
        says: 'The task has already been claimed for you.',
        ...(shared ? { shared: true } : {}),
      });
      const conversation = p.conversation('conversation', { opening: input.message });
      const turn = p.groups.modelTurn('turn', { messages: conversation.messages });
      const done = p.finish('done', { result: turn.content }, { outcome: 'ok' });
      const stopped = p.finish('stopped', {}, { outcome: 'failed', reason: 'it stopped' });

      p.start(claim);
      claim.on('ok', conversation);
      claim.on('failed', stopped);
      conversation.on('done', turn);
      turn.on('answered', done);
      turn.on('truncated', done);
      turn.on('toolCalls', done);
      turn.on('empty', stopped);
      p.layout({
        persona: [0, 0], input: [0, 140], claim: [260, 0], conversation: [520, 0],
        turn: [780, 0], done: [1040, 0], stopped: [1040, 140],
      });
    }).procedure;

  const started = async () => ({ ok: true, digest: 'started t-1' });

  it('is not offered to the model, and the model is told what happens instead', async () => {
    const { services } = world({ tools: started });
    const model = stubModel(answer('done'));

    await runV2(services, 'executor', withHandledStep(false));

    const [sent] = model.bodies();
    const offered = offeredIn(sent!);
    const system = sent!.messages.find((message) => message.role === 'system')!.content;

    expect(offered).not.toContain('start_task');
    expect(system).toContain('WHAT THE PROCEDURE DOES AROUND YOU');
    expect(system).toContain('The task has already been claimed for you.');
  });

  it('is offered again once the step is shared with the model', async () => {
    const { services } = world({ tools: started });
    const model = stubModel(answer('done'));

    await runV2(services, 'executor', withHandledStep(true));

    const [sent] = model.bodies();
    const offered = offeredIn(sent!);

    expect(offered).toContain('start_task');
    expect(sent!.messages.find((message) => message.role === 'system')!.content)
      .not.toContain('WHAT THE PROCEDURE DOES AROUND YOU');
  });
});

describe('a turn the model stream cut short', () => {
  const brokenAfter = (said: string): Frame[] => [
    { choices: [{ delta: { content: said } }] },
    { error: 'Chat completion aborted. Please check the server console.' },
  ];

  it('keeps what arrived before it broke, instead of throwing it away', async () => {
    const { services } = world();
    stubModel(brokenAfter('I was part way through saying'));

    const result = await runV2(services, 'koala', INTERACTIVE_CHAT_V4, { message: 'tell me something' });

    expect(result.outcome).toBe('interrupted');
    expect(result.reason).toContain('Model stream error');
  });

  it('records the half-finished reply on the conversation, because remembering is cleanup', async () => {
    const conversations = inMemoryConversations();
    const { services } = world();
    stubModel(brokenAfter('half a thought'));

    await runV2({ ...services, conversations }, 'koala', INTERACTIVE_CHAT_V4, {
      message: 'tell me something',
      inputs: { conversationId: 'cut-short' },
    });

    const saved = await conversations.get('user-1', 'cut-short');
    expect(saved?.messages.map((one) => one.content)).toEqual(['tell me something', 'half a thought']);
  });

  it('still records the turn when the whole reply arrived', async () => {
    const conversations = inMemoryConversations();
    const { services } = world();
    stubModel(answer('a whole thought'));

    await runV2({ ...services, conversations }, 'koala', INTERACTIVE_CHAT_V4, {
      message: 'tell me something',
      inputs: { conversationId: 'complete' },
    });

    const saved = await conversations.get('user-1', 'complete');
    expect(saved?.messages.map((one) => one.content)).toEqual(['tell me something', 'a whole thought']);
  });
});

describe('code that runs once, as a step', () => {
  const counting = (outcome: (call: number) => { ok: true; outputs: Record<string, unknown> } | { ok: false; error: string }) => {
    let calls = 0;
    return { calls: () => calls, run: vi.fn(async () => outcome(++calls)) };
  };

  const twoReaders = (asStep: boolean) => procedureBuilder({ catalogue: builtInCatalogue(), groups: BUILT_IN_GROUPS })({
    id: 'reads-twice', version: '1', name: 'Reads twice', describe: 'Two steps read what the code hands back.', budget: {},
  }, (p) => {
    const provision = p.provisionSandbox('provision');
    const code = { body: 'return { n: 1 }', inputs: [], outputs: [{ name: 'n', type: 'json' as const }] };
    const unavailable = p.finish('unavailable', { reason: provision.reason }, { outcome: 'failed' });
    const release = p.releaseSandbox('release', { environment: provision.environment });
    const cleaned = p.finish('cleaned', {}, { outcome: 'ok' });
    p.start(provision);
    p.cleanup(release);
    provision.on('unavailable', unavailable);
    release.on('done', cleaned);

    if (asStep) {
      const stamp = p.runCode('stamp', { environment: provision.environment }, code);
      const check = p.condition('check', { value: stamp.n! }, { expression: 'value == 1' });
      const done = p.finish('done', { result: stamp.n! }, { outcome: 'ok' });
      const broke = p.finish('broke', { reason: stamp.error }, { outcome: 'failed' });
      provision.on('ready', stamp);
      stamp.on('ok', check);
      stamp.on('failed', broke);
      check.on('true', done);
      check.on('false', done);
      p.layout({ provision: [0, 0], stamp: [260, 0], check: [520, 0], done: [780, 0], broke: [520, 140], unavailable: [260, 140], release: [0, 280], cleaned: [260, 280] });
    } else {
      const stamp = p.code('stamp', { environment: provision.environment }, code);
      const check = p.condition('check', { value: stamp.n! }, { expression: 'value == 1' });
      const done = p.finish('done', { result: stamp.n! }, { outcome: 'ok' });
      provision.on('ready', check);
      check.on('true', done);
      check.on('false', done);
      p.layout({ provision: [0, 0], stamp: [260, 140], check: [260, 0], done: [520, 0], unavailable: [520, 140], release: [0, 280], cleaned: [260, 280] });
    }
  }).procedure;

  it('runs Run Code once where the flow reaches it, and every later step reads what it kept', async () => {
    const { services } = world();
    const code = counting(() => ({ ok: true, outputs: { n: 1 } }));

    const result = await runV2({ ...services, code }, 'sandboxed', twoReaders(true));

    expect(result).toMatchObject({ outcome: 'ok', outputs: { done: { result: 1 } } });
    expect(code.calls()).toBe(1);
  });

  it('works a value Code out again for each step that reads it, which is why Run Code exists', async () => {
    const { services } = world();
    const code = counting(() => ({ ok: true, outputs: { n: 1 } }));

    await runV2({ ...services, code }, 'sandboxed', twoReaders(false));

    expect(code.calls()).toBe(2);
  });

  it('leaves through failed with what went wrong when the code throws, instead of failing the run', async () => {
    const { services } = world();
    const code = counting(() => ({ ok: false, error: 'the code failed: ReferenceError: nope is not defined' }));

    const result = await runV2({ ...services, code }, 'sandboxed', twoReaders(true));

    expect(result).toMatchObject({ outcome: 'failed', reason: 'the code failed: ReferenceError: nope is not defined' });
    expect(code.calls()).toBe(1);
  });
});


describe('keeping a long run inside its context window', () => {
  const WINDOW_CHARS = 32_000 * 4;
  const TOPICS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'mike', 'november', 'oscar', 'papa', 'quebec', 'romeo', 'sierra', 'tango', 'uniform', 'victor', 'whiskey', 'xray', 'yankee', 'zulu'];
  const PAGE = 'x'.repeat(12_000);

  const modelThatSummarises = (rounds: number) => {
    let worked = 0;
    let summaries = 0;
    const bodies: { messages: { role: string; content: string }[] }[] = [];
    const respond = sseResponse;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { messages: { role: string; content: string }[] };
      bodies.push(body);
      if (body.messages[0]?.content === COMPACT_INSTRUCTIONS) {
        summaries += 1;
        return respond(answer(`summary ${summaries}: read pages 1 to many, each was 12000 x's`));
      }
      worked += 1;
      return respond(worked <= rounds ? toolCall(`c${worked}`, 'read_file', { path: TOPICS[worked % TOPICS.length]! + '/' + TOPICS[(worked * 7) % TOPICS.length]! + '.md' }) : answer('read them all'));
    }));
    return { bodies, work: () => bodies.filter((body) => body.messages[0]?.content !== COMPACT_INSTRUCTIONS), summaries: () => summaries };
  };

  it('summarises the run once it nears the window, keeps every call inside it, and sends the same start of the prompt until it has to summarise again', async () => {
    const { services } = world({ tools: async () => ({ ok: true, digest: 'a page', content: PAGE }) });
    const model = modelThatSummarises(24);

    const result = await runV2(services, 'long-runner');

    expect(result, JSON.stringify({ outcome: result.outcome, reason: result.reason })).toMatchObject({ outcome: 'ok' });
    expect(model.summaries()).toBeGreaterThanOrEqual(2);
    const sent = model.work();
    for (const body of sent) {
      const chars = body.messages.reduce((total, message) => total + message.content.length, 0);
      expect(chars, 'a call was sent more than the window holds').toBeLessThan(WINDOW_CHARS);
    }
    const summarised = sent.filter((body) => body.messages[1]?.content.startsWith(COMPACTION_PREFIX));
    expect(summarised.length).toBeGreaterThan(0);
    const firstSummaries = summarised.map((body) => body.messages[1]!.content);
    const runs = firstSummaries.filter((summary, index) => index === 0 || summary !== firstSummaries[index - 1]);
    expect(runs.length, 'the summary at the start of the prompt changed between calls without a new compaction').toBe(model.summaries());
    expect(model.summaries(), 'it summarised on most calls rather than once in a while').toBeLessThan(sent.length / 3);
  });

  it('sends a run that fits exactly as it is, without asking for a summary', async () => {
    const { services } = world({ tools: async () => ({ ok: true, digest: 'a line', content: 'a short line' }) });
    const model = modelThatSummarises(3);

    await runV2(services, 'long-runner');

    expect(model.summaries()).toBe(0);
    expect(model.work().every((body) => !body.messages.some((message) => message.content.startsWith(COMPACTION_PREFIX)))).toBe(true);
  });
});
