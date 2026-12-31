import { beforeEach, describe, expect, it } from 'vitest';
import type { Persona, ToolDefinition } from '@koala/agent-engine';
import type { GroupDefinition, Procedure } from '@koala/agent-engine/procedure';
import { runCopiesFor } from '../../engine/services/RunCopies.js';
import { agentServiceOn, saveAgent } from '../../engine/testing/agent-service.js';
import { byPerson, procedureServiceOn } from '../../engine/testing/procedure-service.js';
import { runsFingerprint, type McpServerRecord } from '../../engine/lib/mcp-servers.js';
import { ENGINE_TOOL_SEEDS } from '../../engine/index.js';
import { platformGroups } from '../../extensions/installed.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { directoryFromDatabase } from './agent-directory.js';
import { createStoredAgentRegistry, type AgentRegistry } from './registry.js';
import { registryFor } from './run-registry.js';

const OWNER = 'u1';
const HUGE = 'x'.repeat(200);

const persona = (slug: string, over: Partial<Persona> = {}): Persona => ({
  slug, name: slug, description: `${slug} works`, version: '1', prompt: `You are ${slug}.`, guidance: '', returns: '', failures: [],
  procedure: 'tool-rounds', tools: ['read_file', 'list_dir'], environment: { terminal: true, filesystem: true }, ...over,
});

const own = (over: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name: 'count_lines', ownerId: OWNER, summary: 'Counts lines', binding: 'environment', effect: 'read', idempotent: true, openWorld: false,
  parameters: { type: 'object', properties: { path: { type: 'string', description: 'The file' } }, required: ['path'] },
  returns: 'the count', failures: [{ when: 'no file', says: 'says so' }], command: 'wc -l {path}', ...over,
});

const server = (over: Partial<McpServerRecord> = {}): McpServerRecord => {
  const runs = { where: 'hosted' as const, url: 'https://jira.example/mcp?key=not-for-the-copy' };
  return {
    id: 's1', ownerId: OWNER, name: 'jira', runs, createdAt: 'a', updatedAt: 'a',
    captured: { at: 'a', fingerprint: runsFingerprint(runs), tools: [{ name: 'search', description: 'Finds issues', inputSchema: { type: 'object', properties: {} } }] },
    ...over,
  };
};

let db: Database;
let registry: AgentRegistry;
let hidden: { extensions: Set<string>; operations: Set<string>; groups: Set<string>; tools: Set<string>; agents: Set<string> };
let published: GroupDefinition[];
let model: string;
let builtShapes: Map<string, string>;
const builtNow = (): ReadonlyMap<string, string> => builtShapes;

beforeEach(() => {
  db = memoryDatabase();
  hidden = { extensions: new Set(), operations: new Set(), groups: new Set(), tools: new Set(), agents: new Set() };
  published = [];
  model = 'first-model';
  builtShapes = new Map();
  registry = createStoredAgentRegistry({
    agents: directoryFromDatabase(db, { hidden: async () => hidden as never }),
    procedures: { list: (ownerId) => db.engine.getProcedures(ownerId) },
    tools: { list: async (ownerId) => [...ENGINE_TOOL_SEEDS, ...await db.engine.getEngineTools(ownerId)] },
    hidden: async () => hidden as never,
    published: async () => published,
    copies: { contents: db.engine, built: builtNow },
  });
});

const copies = () => runCopiesFor(db.engine, { models: { route: async () => ({ provider: { id: model } }) }, built: builtNow });
const save = async (agent: Persona) => {
  const saved = await saveAgent(agentServiceOn(db, { tools: async () => [...ENGINE_TOOL_SEEDS, own()], servers: (ownerId) => db.engine.getMcpServers(ownerId) }), OWNER, agent);
  if (!saved.saved) throw new Error(`not saved: ${JSON.stringify(saved)}`);
  return saved;
};
const directory = () => directoryFromDatabase(db);

const started = async (slug: string, over: { conversationId?: string } = {}) => {
  const runnable = await registry.runnable(OWNER, slug);
  if (!runnable) throw new Error(`no ${slug}`);
  const taken = await copies().take({ ownerId: OWNER, registry, runnable, ...over });
  return { ...taken, reads: await registryFor(registry, { ownerId: OWNER, copy: taken.copy }) };
};

const takenStepping = async (group: GroupDefinition) => {
  published = [group];
  const live = (await registry.runnable(OWNER, 'research'))!;
  const using: Procedure = { ...live.procedure, nodes: [...live.procedure.nodes, { id: 'extra', kind: 'group', group: group.id, settings: {}, position: { x: 0, y: 0 } }] };
  return copies().take({ ownerId: OWNER, registry, runnable: { ...live, procedure: using, asSaved: using } });
};

describe('the copy a run takes when it starts', () => {
  it('keeps the agent as it was, while the next run meets the newest', async () => {
    await save(persona('digger'));
    const first = await started('digger');
    await save({ ...(await registry.agent(OWNER, 'digger'))!, prompt: 'You dig deeper.', sampling: { toolTurn: { temperature: 1 }, conversation: {} } });

    expect(await first.reads.agent(OWNER, 'digger')).toMatchObject({ prompt: 'You are digger.', version: '1' });
    expect(await first.reads.agent(OWNER, 'digger')).not.toHaveProperty('sampling');
    expect(await (await started('digger')).reads.agent(OWNER, 'digger')).toMatchObject({ prompt: 'You dig deeper.', version: '2' });
    expect(await registry.agent(OWNER, 'digger')).toMatchObject({ prompt: 'You dig deeper.' });
  });

  it('keeps every agent it may hand work to, however far down, with their procedures', async () => {
    await save(persona('worker'));
    await save(persona('helper', { agents: ['worker'] }));
    await save(persona('boss', { agents: ['helper'] }));
    const run = await started('boss');
    await save({ ...(await registry.agent(OWNER, 'worker'))!, prompt: 'New worker.' });
    await save({ ...(await registry.agent(OWNER, 'helper'))!, description: 'New helper.', procedure: 'research' });

    expect(await run.reads.callable(OWNER, 'boss')).toMatchObject([{ slug: 'helper', description: 'helper works' }]);
    expect((await run.reads.runnable(OWNER, 'worker'))?.agent.prompt).toBe('You are worker.');
    expect((await run.reads.runnable(OWNER, 'helper'))?.procedure.id).toBe('tool-rounds');
    expect((await registry.runnable(OWNER, 'helper'))?.procedure.id).toBe('research');
  });

  it('holds a tool as it was described, and one the person wrote runs the command it had', async () => {
    await db.engine.saveEngineTool(own());
    await save(persona('digger', { tools: ['count_lines'] }));
    const run = await started('digger');
    await db.engine.saveEngineTool(own({ summary: 'Counts words', command: 'wc -w {file}', parameters: { type: 'object', properties: { file: { type: 'string', description: 'The file' } } } }));

    expect((await run.reads.tools(OWNER)).find((one) => one.name === 'count_lines')).toMatchObject({ name: 'count_lines', description: 'Counts lines', command: 'wc -l {path}', parameters: { required: ['path'] } });
    expect(await run.reads.copied?.toolProblem('digger', 'count_lines')).toBeUndefined();
    expect((await registry.tools(OWNER)).find((one) => one.name === 'count_lines')).toMatchObject({ command: 'wc -w {file}' });
  });

  it('gives the run the built-in groups its procedure steps through, and those inside them, so an updated Koala changes none of them', async () => {
    const shelf = platformGroups();
    const outer: GroupDefinition = {
      id: 'loud.outer@1', title: 'Outer', describe: 'Holds a group.', inputs: [], outputs: [], exits: [{ name: 'done', describe: 'Done.', from: { node: 'in', exit: 'x' } }],
      start: 'in', wires: [], flow: [], nodes: [{ id: 'in', kind: 'group', group: shelf[0]!.id, settings: {}, position: { x: 0, y: 0 } }],
    };
    const taken = await takenStepping(outer);

    const given = new Map(taken.procedure.groups.map((group) => [group.id, group]));
    expect(given.get(outer.id)).toEqual(outer);
    expect(given.get(shelf[0]!.id)).toEqual(shelf[0]);
    expect(taken.procedure.groups).toHaveLength(given.size);
  });

  it('keeps the model it would choose for each agent, and says nothing about one no model can be chosen for', async () => {
    await save(persona('digger'));
    const run = await started('digger');
    model = 'second-model';
    expect(run.reads.copied?.modelOf('digger')).toBe('first-model');
    expect((await started('digger')).reads.copied?.modelOf('digger')).toBe('second-model');

    const taken = await runCopiesFor(db.engine, { models: { route: async () => { throw new Error('no model yet'); } }, built: builtNow }).take({ ownerId: OWNER, registry, runnable: (await registry.runnable(OWNER, 'digger'))! });
    expect((await registryFor(registry, { ownerId: OWNER, copy: taken.copy })).copied?.modelOf('digger')).toBeUndefined();
  });

  it('keeps which MCP servers it had and what they served, but never where one is reached', async () => {
    await db.engine.saveMcpServer(server());
    await db.engine.saveMcpServer(server({ id: 's2', name: 'wiki' }));
    await db.engine.saveConversation({ id: 'c1', ownerId: OWNER, title: 't', messages: [], mcpServers: ['wiki'], createdAt: 'a', updatedAt: 'a' } as never);
    await save(persona('digger', { servers: ['jira'] }));
    const run = await started('digger', { conversationId: 'c1' });

    const held = await run.reads.copied!.servers();
    expect([...held.servers.keys()].sort()).toEqual(['jira', 'wiki']);
    expect(held.enabled).toEqual(['wiki']);
    expect(held.servers.get('jira')).toMatchObject({ name: 'jira', fingerprint: server().captured!.fingerprint, captured: [{ name: 'search', description: 'Finds issues' }] });
    const everything = await db.engine.getDefinitionContentsNamed(OWNER, await allNames(run.copy));
    expect(JSON.stringify(everything)).not.toContain('not-for-the-copy');
  });

  it('is named by its contents, so two runs of the same things share one copy, and the run carries only the name', async () => {
    await save(persona('digger', { prompt: HUGE }));
    const [one, two] = [await started('digger'), await started('digger')];
    expect(one.copy).toMatch(/^[0-9a-f]{64}$/);
    expect(two.copy).toBe(one.copy);
    await save({ ...(await registry.agent(OWNER, 'digger'))!, prompt: 'Other.' });
    expect((await started('digger')).copy).not.toBe(one.copy);
  });

  it('says exactly which versions it holds: the procedure, the agent, each agent it may hand to, and its tools and servers by name', async () => {
    await db.engine.saveMcpServer(server());
    await save(persona('helper'));
    const boss = await save(persona('boss', { agents: ['helper'], servers: ['jira'] }));
    const procedures = procedureServiceOn(db, { known: async () => ({ tools: new Set(ENGINE_TOOL_SEEDS.map((tool) => tool.name)), agents: new Set() }) });
    const shown = (await procedures.get(OWNER, 'tool-rounds'))!;
    const mine = await procedures.save(OWNER, 'tool-rounds', { ...shown.procedure, name: 'Mine' }, { by: byPerson(OWNER), from: shown.contentName });
    const run = await started('boss');
    await save({ ...(await registry.agent(OWNER, 'boss'))!, prompt: 'Later.' });

    const used = await copies().used(OWNER, run.copy, { agentSlug: 'boss', procedureId: 'tool-rounds' });
    expect(used).toMatchObject({
      procedure: { id: 'tool-rounds', name: mine.saved && mine.contentName, number: mine.saved ? Number(mine.procedure.version) : 0 },
      agent: { id: 'boss', name: boss.saved && boss.agent.contentName, number: 1 },
      agents: [{ id: 'helper', number: 1 }],
      servers: [{ id: 'jira' }],
    });
    expect(used?.tools.map((tool) => tool.id)).toEqual(['leave_handover_note', 'list_dir', 'read_file']);
    expect(used?.tools[0]?.name).toMatch(/^[0-9a-f]{64}$/);
    expect(run.contentNames).toEqual({ procedure: used?.procedure?.name, agent: used?.agent?.name });
  });

  it('says a run used contents no version has, when it used what came with Koala', async () => {
    const run = await started('research');
    const used = await copies().used(OWNER, run.copy, { agentSlug: 'research', procedureId: 'research' });
    expect(used?.agent).toEqual({ id: 'research', name: run.contentNames.agent });
    expect(used?.procedure).toEqual({ id: 'research', name: run.contentNames.procedure });
    expect(await copies().used(OWNER, 'f'.repeat(64), { agentSlug: 'research', procedureId: 'research' })).toBeUndefined();
    expect(await copies().used('u2', run.copy, { agentSlug: 'research', procedureId: 'research' })).toBeUndefined();
  });

  it('is found again by the run that used it, for the person it ran for alone', async () => {
    const run = await started('research');
    await copies().keepForRun({ runId: 'run-1', ownerId: OWNER, copy: run.copy, agentSlug: 'research', procedureId: 'research' });
    expect(await copies().usedByRun(OWNER, 'run-1')).toMatchObject({ procedure: { id: 'research' }, agent: { id: 'research' } });
    expect(await copies().usedByRun(OWNER, 'not-there')).toBeUndefined();
    expect(await copies().usedByRun('u2', 'run-1')).toBeUndefined();
  });

  it('gives back the procedure the run works by, with the groups it steps through, as they were when it started', async () => {
    const outer: GroupDefinition = { id: 'loud.call@1', title: 'Loud call', describe: 'Calls loudly.', inputs: [], outputs: [], exits: [], start: 'one', nodes: [{ id: 'one', kind: 'text', settings: { text: 'loud' }, position: { x: 0, y: 0 } }], wires: [], flow: [] };
    const taken = await takenStepping(outer);
    await copies().keepForRun({ runId: 'run-1', ownerId: OWNER, copy: taken.copy, agentSlug: 'research', procedureId: 'research' });
    published = [{ ...outer, title: 'Louder' }];

    expect(await copies().procedureOfRun(OWNER, 'run-1')).toEqual(taken.procedure);
    expect(await copies().procedureOfRun(OWNER, 'not-there')).toBeUndefined();
    expect(await copies().procedureOfRun('u2', 'run-1')).toBeUndefined();
  });

  it('has no procedure for a run whose copy does not hold the one it was recorded with', async () => {
    const run = await started('research');
    await copies().keepForRun({ runId: 'run-1', ownerId: OWNER, copy: run.copy, agentSlug: 'research', procedureId: 'never-in-it' });
    expect(await copies().procedureOfRun(OWNER, 'run-1')).toBeUndefined();
  });

  it('cannot be read by a run whose copy is gone, which says so instead of going on with something else', async () => {
    await expect(registryFor(registry, { ownerId: OWNER, copy: 'f'.repeat(64) })).rejects.toThrow(/copy this run took when it started is gone/);
  });
});

describe('what stays live in a run already going', () => {
  it('drops a tool, a server and a hand-off the moment each is taken away', async () => {
    await db.engine.saveMcpServer(server());
    await save(persona('helper'));
    await save(persona('boss', { agents: ['helper'], servers: ['jira'] }));
    const run = await started('boss');
    await directory().setTools(OWNER, 'boss', ['list_dir']);
    await directory().setServers(OWNER, 'boss', []);
    await save({ ...(await registry.agent(OWNER, 'boss'))!, agents: [] });

    const boss = (await run.reads.agent(OWNER, 'boss'))!;
    expect([boss.tools, boss.servers, boss.agents]).toEqual([['list_dir'], [], []]);
    expect(await run.reads.callable(OWNER, 'boss')).toEqual([]);
    expect(await run.reads.copied?.toolProblem('boss', 'read_file')).toBe('read_file was taken away from boss while this run was going, so it was not run.');
    expect(await run.reads.copied?.toolProblem('boss', 'list_dir')).toBeUndefined();
  });

  it('takes up nothing that was given since it started, and says the next run will', async () => {
    await db.engine.saveMcpServer(server());
    await save(persona('helper'));
    await save(persona('boss'));
    const run = await started('boss');
    await save({ ...(await registry.agent(OWNER, 'boss'))!, tools: ['read_file', 'list_dir', 'run_command'], servers: ['jira'], agents: ['helper'], maxEffect: 'write' });

    const boss = (await run.reads.agent(OWNER, 'boss'))!;
    expect([boss.tools, boss.servers, boss.agents]).toEqual([['list_dir', 'read_file'], [], []]);
    expect(await run.reads.copied?.toolProblem('boss', 'run_command')).toBe('run_command was given to boss after this run started, so this run does not have it. The next run does.');
    expect((await (await started('boss')).reads.agent(OWNER, 'boss'))?.tools).toContain('run_command');
  });

  it('obeys a stricter limit at once and a looser one not at all', async () => {
    await save(persona('strict', { maxEffect: 'propose', egressMode: 'declared' }));
    await save(persona('loose', { egressMode: 'request' }));
    const [strict, loose] = [await started('strict'), await started('loose')];
    await save({ ...(await registry.agent(OWNER, 'strict'))!, maxEffect: 'write', egressMode: 'auto' });
    await save({ ...(await registry.agent(OWNER, 'loose'))!, maxEffect: 'read', egressMode: 'none' });

    expect(await strict.reads.agent(OWNER, 'strict')).toMatchObject({ maxEffect: 'propose', egressMode: 'declared' });
    expect(await loose.reads.agent(OWNER, 'loose')).toMatchObject({ maxEffect: 'read', egressMode: 'none' });
  });

  it('refuses a tool that was deleted since, saying why, and no longer offers it', async () => {
    await db.engine.saveEngineTool(own());
    await save(persona('digger', { tools: ['count_lines', 'read_file'] }));
    const run = await started('digger');
    await db.engine.deleteEngineTool(OWNER, 'count_lines');

    expect((await run.reads.tools(OWNER)).map((tool) => tool.name).sort()).toEqual(['leave_handover_note', 'read_file']);
    expect(await run.reads.copied?.toolProblem('digger', 'count_lines')).toBe('count_lines was removed while this run was going (it was deleted, or the extension it came with was switched off), so it was not run.');
  });

  it('refuses a tool whose code an updated Koala changed the shape of, saying why', async () => {
    builtShapes.set('read_file', 'as-it-was');
    await save(persona('digger'));
    const run = await started('digger');
    expect(await run.reads.copied?.toolProblem('digger', 'read_file')).toBeUndefined();
    builtShapes.set('read_file', 'as-it-is-now');
    expect(await run.reads.copied?.toolProblem('digger', 'read_file')).toBe('Koala was updated while this run was going and read_file no longer takes what this run was told it takes, so it was not run. A new run is told the new way.');
  });

  it('loses an agent that was deleted, and one whose extension was switched off', async () => {
    await save(persona('helper'));
    await save(persona('boss', { agents: ['helper', 'research'] }));
    const run = await started('boss');
    expect((await run.reads.agents(OWNER)).map((agent) => agent.slug).sort()).toEqual(['boss', 'helper', 'research']);
    await directory().remove(OWNER, 'helper');
    hidden.agents.add('research');
    expect((await run.reads.agents(OWNER)).map((agent) => agent.slug)).toEqual(['boss']);
    expect(await run.reads.runnable(OWNER, 'helper')).toBeUndefined();
  });
});

async function allNames(copy: string): Promise<string[]> {
  const [run] = await db.engine.getDefinitionContentsNamed(OWNER, [copy]);
  return [copy, ...new Set(run!.contents.match(/[0-9a-f]{64}/g))];
}
