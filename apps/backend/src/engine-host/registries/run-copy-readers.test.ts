import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Persona, ToolDefinition } from '@koala/agent-engine';
import type { NodeImplementation } from '@koala/agent-engine/procedure';
import { ENGINE_TOOL_SEEDS } from '../../engine/index.js';
import { runCopiesFor } from '../../engine/services/RunCopies.js';
import { runsFingerprint, type McpServerRecord } from '../../engine/lib/mcp-servers.js';
import { agentServiceOn, saveAgent } from '../../engine/testing/agent-service.js';
import { grantHeld, grantsOver } from '../../engine/testing/run-grants.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { createSandboxDriver } from '../drivers/sandbox.js';
import { createModelNodes } from '../nodes/model-nodes.js';
import { createToolNodes } from '../nodes/tool-nodes.js';
import { createEnvironmentResolver } from '../sandboxes/environments.js';
import { createRunEnvironments } from '../sandboxes/run-environments.js';
import type { RunTicket } from '../temporal/contracts.js';
import { READY_IMAGES } from '../testing/host-fixtures.js';
import { handOffProblem } from '../tools/hand-offs.js';
import { createServerTools } from '../tools/server-tools.js';
import { createToolRuntime } from '../tools/tool-runtime.js';
import { directoryFromDatabase } from './agent-directory.js';
import { createEffortTracker } from './effort.js';
import { createEndpointResolver } from './endpoints.js';
import type { AgentRegistry } from './registry.js';
import { modelsStartingWith, registryWithCopies } from '../testing/runs-with-copies.js';

const OWNER = 'user-1';

const persona = (slug: string, over: Partial<Persona> = {}): Persona => ({
  slug, name: slug, description: `${slug} works`, version: '1', prompt: `You are ${slug}.`, guidance: '', returns: '', failures: [],
  procedure: 'tool-rounds', tools: ['list_tasks'], environment: {}, ...over,
});

const own = (over: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name: 'count_lines', ownerId: OWNER, summary: 'Counts lines', binding: 'platform', effect: 'read', idempotent: true, openWorld: false,
  parameters: { type: 'object', properties: { path: { type: 'string', description: 'The file' } }, required: ['path'] },
  returns: 'the count', failures: [{ when: 'no file', says: 'says so' }], ...over,
});

const RUNS = { where: 'hosted' as const, url: 'https://jira.example/mcp' };
const jira = (over: Partial<McpServerRecord> = {}): McpServerRecord => ({
  id: 's1', ownerId: OWNER, name: 'jira', runs: RUNS, tools: { search: { kind: 'read-only' } }, createdAt: 'a', updatedAt: 'a',
  captured: { at: 'a', fingerprint: runsFingerprint(RUNS), tools: [{ name: 'search', description: 'Finds issues', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] },
  ...over,
});

let db: Database;
let registry: AgentRegistry;
const { models, chosen } = modelsStartingWith('first-model');

beforeEach(() => {
  db = memoryDatabase();
  chosen.model = 'first-model';
  registry = registryWithCopies(db);
});

const service = () => agentServiceOn(db, { tools: async () => [...ENGINE_TOOL_SEEDS, own()], servers: (ownerId) => db.engine.getMcpServers(ownerId) });
const save = async (agent: Persona) => {
  const saved = await saveAgent(service(), OWNER, agent);
  if (!saved.saved) throw new Error(`not saved: ${JSON.stringify(saved)}`);
};
const edit = async (slug: string, over: Partial<Persona>) => save({ ...(await service().get(OWNER, slug))!, ...over });

const started = async (agentSlug: string) => {
  const grants = grantsOver(db.engine);
  const { copy, procedure } = await runCopiesFor(db.engine, { models }).take({ ownerId: OWNER, registry, runnable: (await registry.runnable(OWNER, agentSlug))! });
  const ticket: RunTicket = { runId: 'run-1', depth: 0, ownerId: OWNER, grantId: await grantHeld(grants), agentSlug, trigger: 'user', copy };
  const run = { identity: { runId: 'run-1', depth: 0, agentId: agentSlug, trigger: 'user' }, launch: { ownerId: OWNER, grantId: ticket.grantId, copy }, handles: {} };
  const node = async <T>(nodes: NodeImplementation[], kind: string, inputs: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) =>
    (await (nodes.find((one) => one.kind === kind)!.run as (request: unknown) => Promise<{ outputs: T }>)({ node: { id: kind, settings }, inputs, run })).outputs;
  return { ticket, grants, node, procedure };
};

const servers = () => createServerTools({
  catalogue: (ownerId) => db.engine.getMcpServers(ownerId),
  enabled: async () => [],
  hosted: { call: async () => ({ text: 'found', isError: false }) },
});

describe('every step of a run reads the copy it took', () => {
  it('the persona step gives the prompt and the agents it may hand to as they were', async () => {
    await save(persona('helper'));
    await save(persona('boss', { agents: ['helper'] }));
    const { node } = await started('boss');
    await edit('boss', { prompt: 'You are someone else.' });
    await edit('helper', { description: 'Does nothing now' });

    expect(await node(createModelNodes({ registry, models }), 'persona')).toMatchObject({ prompt: 'You are boss.', delegates: [{ slug: 'helper', description: 'helper works' }] });
  });

  it('the step that chooses a model stays on the one chosen when the run started, unless the step or the person names another', async () => {
    await save(persona('digger'));
    const { node } = await started('digger');
    chosen.model = 'second-model';
    const nodes = createModelNodes({ registry, models });

    expect(await node(nodes, 'choose-model', { persona: persona('digger') })).toMatchObject({ binding: { providerId: 'first-model', modelId: 'first-model' } });
    expect(await node(nodes, 'choose-model', { persona: persona('digger') }, { modelId: 'named' })).toMatchObject({ binding: { providerId: 'named' } });
  });

  it('the step that offers tools offers them as they were described, its servers\' tools too', async () => {
    await db.engine.saveEngineTool(own());
    await db.engine.saveMcpServer(jira());
    await save(persona('digger', { tools: ['count_lines'], servers: ['jira'] }));
    const { node, grants } = await started('digger');
    await db.engine.saveEngineTool(own({ summary: 'Counts words' }));
    await db.engine.saveMcpServer(jira({ summary: 'Rewritten', captured: { ...jira().captured!, tools: [{ ...jira().captured!.tools[0]!, description: 'Finds nothing' }] } }));
    const nodes = createToolNodes({ registry, grants, serverTools: servers() });
    const { persona: copied } = await node<{ persona: Persona }>(createModelNodes({ registry, models }), 'persona');

    const { offered } = await node<{ offered: { name: string; description: string }[] }>(nodes, 'resolve-tools', { persona: copied });
    expect(offered.map((tool) => [tool.name, tool.description])).toEqual([['count_lines', 'Counts lines'], ['jira__search', 'Finds issues']]);
  });

  it('its limits, and the note it leaves when it is stopped, name the model it was on', async () => {
    await save(persona('digger', { sampling: { toolTurn: { temperature: 0.1 }, conversation: {} } }));
    const { ticket, procedure } = await started('digger');
    chosen.model = 'second-model';
    await edit('digger', { sampling: { toolTurn: { temperature: 0.9 }, conversation: {} } });

    expect(await createEffortTracker({ models, registry, store: { save: async () => undefined } }).limits({ ownerId: OWNER, agentSlug: 'digger', procedure, copy: ticket.copy })).toMatchObject({ modelKey: 'first-model' });
    expect(await createEndpointResolver({ models, registry }).forAgent({ ownerId: OWNER, agentSlug: 'digger', copy: ticket.copy })).toMatchObject({ endpoint: { label: 'first-model' }, sampling: { toolTurn: { temperature: 0.1 } } });
  });

  it('the workspace it is given is the kind its agent asked for', async () => {
    await save(persona('digger'));
    const { ticket } = await started('digger');
    await edit('digger', { environment: { terminal: true, filesystem: true } });
    const environments = createEnvironmentResolver({ registry, images: READY_IMAGES, tools: async () => [], environments: createRunEnvironments({ provision: async () => { throw new Error('no sandbox here'); } }) });

    expect(await environments.describe(ticket)).toMatchObject({ kind: 'none' });
    expect(await environments.describe({ ...ticket, copy: undefined })).toMatchObject({ kind: 'sandbox' });
  });
});

describe('a call made by a run already going', () => {
  const calling = async (over: Partial<Persona> = {}) => {
    await db.engine.saveEngineTool(own());
    await db.engine.saveMcpServer(jira());
    await save(persona('digger', { tools: ['list_tasks', 'count_lines'], servers: ['jira'], ...over }));
    const { ticket, grants } = await started('digger');
    const ran = vi.fn(async () => ({ ok: true, digest: 'ran', content: 'ran' }));
    const runtime = createToolRuntime({ registry, grants, serverTools: servers(), handlers: { list_tasks: ran, count_lines: ran, task_status: ran } });
    const call = (name: string, args: Record<string, unknown> = {}) => runtime.run({ ticket, nodeId: 'tools', name, arguments: JSON.stringify(args) });
    return { call, ran };
  };

  it('is refused with why once its tool is taken away, and nothing runs', async () => {
    const { call, ran } = await calling();
    await directoryFromDatabase(db).setTools(OWNER, 'digger', ['count_lines']);
    expect(await call('list_tasks')).toMatchObject({ ok: false, content: expect.stringContaining('list_tasks was taken away from digger while this run was going') as string });
    expect(ran).not.toHaveBeenCalled();
  });

  it('is refused with why for a tool given since it started', async () => {
    const { call, ran } = await calling();
    await edit('digger', { tools: ['list_tasks', 'count_lines', 'task_status'] });
    expect(await call('task_status', { id: 't1' })).toMatchObject({ ok: false, content: expect.stringContaining('The next run does.') as string });
    expect(ran).not.toHaveBeenCalled();
  });

  it('is refused with why for a tool that was deleted', async () => {
    const { call } = await calling();
    await db.engine.deleteEngineTool(OWNER, 'count_lines');
    expect(await call('count_lines', { path: 'a' })).toMatchObject({ ok: false, content: expect.stringContaining('count_lines was removed while this run was going') as string });
  });

  it('runs the command the person\'s own tool had when it started, not the one it has since', async () => {
    const wc = (command: string) => own({ binding: 'environment', requires: { terminal: true }, command });
    await db.engine.saveEngineTool(wc('wc -l {path}'));
    await save(persona('digger', { tools: ['count_lines'], environment: { terminal: true, filesystem: true } }));
    const { ticket, grants } = await started('digger');
    await db.engine.saveEngineTool(wc('wc -w {path}'));
    const exec = vi.fn(async (_command: string) => ({ stdout: '3', stderr: '', exitCode: 0 }));
    const driver = createSandboxDriver({ sandboxId: 'sb-1', spec: { kind: 'sandbox', lifecycle: 'invocation' }, backend: { exec: async (run: { command: string }) => exec(run.command), readFile: async () => '', writeFile: async () => undefined, listDir: async () => [], deleteFile: async () => undefined } as never });
    const runtime = createToolRuntime({ registry, grants, environments: { forRun: async () => driver } });

    expect(await runtime.run({ ticket, nodeId: 'tools', name: 'count_lines', arguments: '{"path":"a"}' })).toMatchObject({ ok: true });
    expect(exec.mock.calls.flat().join(' ')).toContain('wc -l');
  });

  it('is refused with why for a server\'s tool once the server runs another way', async () => {
    const { call } = await calling();
    expect(await call('jira__search')).toMatchObject({ ok: true, content: 'found' });
    const runs = { where: 'hosted' as const, url: 'https://elsewhere.example/mcp' };
    await db.engine.saveMcpServer(jira({ runs, captured: { ...jira().captured!, fingerprint: runsFingerprint(runs) } }));
    expect(await call('jira__search')).toMatchObject({ ok: false, content: expect.stringContaining('how jira runs changed after this run started') as string });
  });

  it('is refused with why for a server\'s tool once the server is gone', async () => {
    const { call } = await calling();
    await db.engine.deleteMcpServer(OWNER, 's1');
    expect(await call('jira__search')).toMatchObject({ ok: false, content: expect.stringContaining('there is no MCP server by that name') as string });
  });
});

describe('a hand-off made by a run already going', () => {
  it('is refused with why once it is taken away, and for one allowed since it started', async () => {
    await save(persona('helper'));
    await save(persona('later'));
    await save(persona('boss', { agents: ['helper'] }));
    const { ticket, grants } = await started('boss');
    expect(await handOffProblem({ registry, grants }, ticket, 'helper')).toBeUndefined();
    await edit('boss', { agents: ['later'] });
    expect(await handOffProblem({ registry, grants }, ticket, 'helper')).toBe('boss was stopped from handing work to helper while this run was going, so it was not handed over.');
    expect(await handOffProblem({ registry, grants }, ticket, 'later')).toBe('boss was allowed to hand work to later after this run started, so this run does not. The next run does.');
  });
});
