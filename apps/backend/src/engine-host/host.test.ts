import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { KoalasCluster } from './sandboxes/kube.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { createEngineHost, storesFromDatabase } from './host.js';
import { seedAll } from '../scripts/seed-all.js';
import { seededPersonas } from '../extensions/seeds.js';
import { grantsOver, hostGrants } from '../engine/testing/run-grants.js';
import type { GrantRequest } from '../engine/lib/run-grants.js';
import { asPerson } from '../platform/lib/permissions.js';
import { NO_MEMORY_INDEX } from './testing/host-fixtures.js';
import { EXAMPLE_PROCEDURE, type RunEffort } from '@koala/agent-engine/procedure';
import type { ToolDefinition } from '@koala/agent-engine';
import type { HiddenVocabulary } from '../engine/lib/extension-settings.js';

const nothingHidden = (): HiddenVocabulary => ({ extensions: new Set(), operations: new Set(), groups: new Set(), tools: new Set(), agents: new Set() });

type IndexGiven = Parameters<typeof storesFromDatabase>[1];

const hostOver = async (over: { hidden?: HiddenVocabulary; grant?: Partial<GrantRequest>; index?: IndexGiven } = {}) => {
  const db = memoryDatabase();
  await seedAll(db);
  const grove = seededPersonas().find((persona) => persona.slug === 'grove')!;
  await db.engine.saveEnginePersona({ ...grove, ownerId: 'bo', description: 'Grows Bo\'s trees the way Bo likes them.' });
  const grants = grantsOver(db.engine);
  const { id: grantId } = await grants.issue({ ownerId: 'bo', runId: 'r1', principal: asPerson('bo'), startedBy: 'person', ...over.grant });
  const host = createEngineHost({ runGrants: hostGrants(grants), models: {} as never, cluster: mock<KoalasCluster>(), registry: { none: 'this test builds no workspace images' }, revokeRegistryPushToken: async () => undefined, stores: storesFromDatabase(db, over.index ?? NO_MEMORY_INDEX), mcpHostedUrl: async () => undefined, ...(over.hidden ? { hidden: async () => over.hidden! } : {}) });
  const callAs = (agentSlug: string) => (name: string, args: Record<string, unknown>) => host.tools.run({ ticket: { runId: 'r1', depth: 0, ownerId: 'bo', grantId, agentSlug, trigger: 'user', conversationId: 'c1' }, nodeId: 'n', name, arguments: JSON.stringify(args) }, 1);
  return { db, host, callAs };
};

const hostFor = async () => (await hostOver()).callAs('koala');

const COUNT_LINES: ToolDefinition = {
  name: 'count_lines', ownerId: 'bo', summary: 'Counts lines', binding: 'environment', effect: 'read', idempotent: true, openWorld: false,
  parameters: { type: 'object', properties: {} }, returns: 'the count', failures: [], command: 'wc -l notes.md',
};

const using = (kind: string, settings: Record<string, unknown>) =>
  ({ ...EXAMPLE_PROCEDURE, nodes: [...(EXAMPLE_PROCEDURE.nodes as object[]), { id: 'extra', kind, settings }] });

const effort = (runId: string, over: Partial<RunEffort>): RunEffort => ({
  runId, ownerId: 'bo', agentSlug: 'koala', procedureId: 'interactive-chat', procedureVersion: '5', modelKey: 'model-a', modelLabel: 'Model A', outcome: 'ok',
  rounds: 1, toolCalls: 0, totalTokens: 10, childRuns: 0, longestReply: 5, cappedAt: 0, steps: 3, wallClockMs: 100, ask: 'hello', limits: {}, finishedAt: '2026-10-01T00:00:00.000Z', ...over,
});

describe('what a procedure may use, as the engine host knows it for its owner', () => {
  it('is listed to the agent that builds procedures: the owner\'s own tools and their own agents, in their words', async () => {
    const { db, callAs } = await hostOver();
    await db.engine.saveEngineTool(COUNT_LINES);
    await db.engine.saveEngineTool({ ...COUNT_LINES, name: 'anns_tool', ownerId: 'ann' });
    const listed = await callAs('agent-builder')('list_references', {});
    expect(listed.ok, listed.digest).toBe(true);
    expect(listed.content).toContain('- count_lines\n');
    expect(listed.content).toContain('- grove: Grows Bo\'s trees the way Bo likes them.');
    expect(listed.content).not.toContain('anns_tool');
  });

  it('is refused by name when it is not there: a tool of someone else, and an agent nobody made', async () => {
    const { db, host } = await hostOver();
    await db.engine.saveEngineTool(COUNT_LINES);
    const problems = async (kind: string, settings: Record<string, unknown>, ownerId = 'bo') => (await host.procedures.check(ownerId, using(kind, settings))).map((problem) => problem.message);
    expect(await problems('call-tool', { tool: 'count_lines' })).not.toContain('calls "count_lines", which is not a tool');
    expect(await problems('call-tool', { tool: 'count_lines' }, 'ann')).toContain('calls "count_lines", which is not a tool');
    expect(await problems('delegate', { agent: 'grove' })).not.toContain('delegates to "grove", which is not a persona');
    expect(await problems('delegate', { agent: 'nobody' })).toContain('delegates to "nobody", which is not a persona');
  });

  it('leaves out a tool whose extension the owner switched off', async () => {
    const { db, host } = await hostOver({ hidden: { ...nothingHidden(), tools: new Set(['count_lines']) } });
    await db.engine.saveEngineTool(COUNT_LINES);
    expect((await host.procedures.check('bo', using('call-tool', { tool: 'count_lines' }))).map((problem) => problem.message)).toContain('calls "count_lines", which is not a tool');
  });
});

describe('a procedure\'s track record, as the engine host reads it', () => {
  it('counts the owner\'s own runs of that procedure, each model apart, the most run first', async () => {
    const { db, host } = await hostOver();
    await db.engine.saveRunEffort(effort('r-1', { rounds: 2 }));
    await db.engine.saveRunEffort(effort('r-2', { modelKey: 'model-b', modelLabel: 'Model B', rounds: 7 }));
    await db.engine.saveRunEffort(effort('r-3', { modelKey: 'model-b', modelLabel: 'Model B', outcome: 'failed' }));
    await db.engine.saveRunEffort(effort('r-4', { ownerId: 'ann' }));
    await db.engine.saveRunEffort(effort('r-5', { procedureId: 'research' }));
    expect((await host.procedures.trackRecords('bo', 'interactive-chat')).map(({ modelLabel, runs, successes, typical }) => [modelLabel, runs, successes, typical.rounds])).toEqual([
      ['Model B', 2, 1, 7],
      ['Model A', 1, 1, 2],
    ]);
  });
});

describe('a memory the memory keeper saves of a talk between several people', () => {
  const talk = async () => {
    const indexed: string[] = [];
    const index: IndexGiven = { index: async (items) => { indexed.push(...items.map((item) => item.text)); }, unindex: async () => undefined, search: async () => [] };
    const world = await hostOver({ index, grant: { remembers: { conversationId: 'room', from: 0, through: 2 } } });
    await world.db.engine.saveConversation({
      id: 'room', ownerId: 'bo', title: 'Shop', createdAt: 't', updatedAt: 't',
      messages: [
        { role: 'user', content: 'we ship on mondays', at: '2026-10-01T09:00:00.000Z', author: { kind: 'person', id: 'ann' } },
        { role: 'user', content: 'and the till is odoo', at: '2026-10-01T10:00:00.000Z', author: { kind: 'person', id: 'bo' } },
      ],
    });
    return { ...world, indexed, save: world.callAs('memory-keeper') };
  };

  it('is kept with whose words it came from, read from the messages it names', async () => {
    const { db, save, indexed } = await talk();
    const saved = await save('save_memory', { text: 'The shop ships on Mondays.', messages: [1] });
    expect(saved.ok, saved.digest).toBe(true);
    expect(indexed).toEqual(['The shop ships on Mondays.']);
    expect((await db.memory.getMemories('bo')).map((memory) => [memory.text, memory.provenance?.talk])).toEqual([
      ['The shop ships on Mondays.', { conversationId: 'room', by: ['ann'], at: '2026-10-01T09:00:00.000Z' }],
    ]);
  });

  it('is refused when it does not say which messages it came from, and nothing is kept', async () => {
    const { db, save } = await talk();
    expect(await save('save_memory', { text: 'The shop ships on Mondays.' })).toMatchObject({ ok: false, digest: 'several people talked here: give messages, the numbers of the messages this came from; nothing was saved' });
    expect(await db.memory.getMemories('bo')).toEqual([]);
  });
});

describe('a tree type described to the planner by the engine host', () => {
  it('names the person\'s own agent that grows it, in their words, and offers only what its workspace image does not already have', async () => {
    const call = await hostFor();
    const described = await call('describe_tree_type', { type: 'odoo-addons' });
    expect(described.ok, described.content).toBe(true);
    const content = described.content ?? '';
    expect(content).toContain('The grove agent grows it — Grows Bo\'s trees the way Bo likes them.');
    const offered = content.split('\n').find((line) => line.startsWith('It can be given any of these'))!;
    expect(offered).toContain('jq (');
    expect(offered).not.toContain('playwright (');
  });
});
