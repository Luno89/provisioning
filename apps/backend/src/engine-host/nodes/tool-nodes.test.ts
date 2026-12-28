import { describe, it, expect } from 'vitest';
import type { AgentDefinition } from '@koala/agent-engine';
import { createToolNodes } from './tool-nodes.js';
import { createAgentRegistry } from '../registries/registry.js';
import { createServerTools } from '../tools/server-tools.js';
import { runsFingerprint, type McpServerRecord, type ServerRuns } from '../../engine/lib/mcp-servers.js';
import type { McpTool } from '../../engine/lib/mcp-client.js';
import type { MemoryItem } from '../../memory/lib/memory-store.js';
import type { ToolContract } from '@koala/engine-core';
import { grantsOver } from '../../engine/testing/run-grants.js';
import { WITHHELD_WHY } from '../../engine/lib/tool-access.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { asPerson, COLLABORATOR_ROLE, type GrantableAction } from '../../platform/lib/permissions.js';
import { projectResolver } from '../../engine/lib/project-resolver.js';

const koala: AgentDefinition = {
  slug: 'koala', name: 'Koala', description: 'talks', version: '1', prompt: 'p', guidance: '', returns: '', failures: [],
  procedure: 'tool-rounds', tools: [], environment: {},
};

const HOSTED: ServerRuns = { where: 'hosted', url: 'http://gitea.test/mcp' };
const WORKSPACE: ServerRuns = { where: 'workspace', needs: ['jq'], start: 'echoes', port: 8931 };
const record = (name: string, runs: ServerRuns, tools: McpTool[]): McpServerRecord => ({
  id: name, ownerId: 'u1', name, runs, createdAt: 't0', updatedAt: 't0', captured: { tools, at: 't1', fingerprint: runsFingerprint(runs) },
});
const CATALOGUE = [
  { ...record('gitea', HOSTED, [{ name: 'list_repos', annotations: { readOnlyHint: true } }, { name: 'create_issue' }]), tools: { list_repos: { kind: 'read-only' as const } } },
  record('echoes', WORKSPACE, [{ name: 'echo', description: 'Echo' }]),
];

const serverTools = (enabled: string[]) => createServerTools({
  catalogue: async () => CATALOGUE,
  enabled: async () => enabled,
  hosted: { call: async () => ({ text: '', isError: false }) },
  workspace: { call: async () => ({ ok: true, digest: '' }) },
});

async function offered(persona: AgentDefinition, { enabled = [], environment, settings = {}, memories, binding, catalogue = [], actingFor = 'u1', collaboratingOn, keptTo, minus }: { enabled?: string[]; environment?: unknown; settings?: Record<string, unknown>; memories?: MemoryItem[]; binding?: unknown; catalogue?: ToolContract[]; actingFor?: string; collaboratingOn?: string; keptTo?: string; minus?: GrantableAction[] } = {}) {
  const grants = grantsOver(memoryDatabase().engine);
  const principal = collaboratingOn ? { ...asPerson(actingFor), claims: [{ role: 'person' as const }, { role: 'collaborator' as const, project: collaboratingOn, ...(minus ? { minus } : {}) }] } : asPerson(actingFor);
  const grant = await grants.issue({ ownerId: 'u1', runId: 'r1', principal, startedBy: 'person' });
  const [node] = createToolNodes({
    grants,
    resources: projectResolver({
      projects: async () => [{ id: 'p1', name: 'Shop', ownerId: 'u1', roles: [COLLABORATOR_ROLE] }],
      trees: async () => [], branches: async () => [], leaves: async () => [], tasks: async () => [],
    }),
    registry: createAgentRegistry({ agentStore: { list: async () => [persona] }, toolCatalogue: { list: async () => catalogue } }),
    serverTools: serverTools(enabled),
    ...(memories ? { memories: { list: async () => memories } as never } : {}),
  });
  const out = await (node!.run as (request: unknown) => Promise<{ outputs: { offered: { name: string; openWorld?: boolean; learned?: string[]; servedBy?: { learned?: string[] } }[]; withheld: { name: string; why: string }[] } }>)({
    node: { id: 'tools', settings },
    inputs: { persona, ...(environment ? { environment } : {}), ...(binding ? { binding } : {}) },
    run: { identity: { runId: 'r1', depth: 0, agentId: persona.slug }, launch: { ownerId: 'u1', conversationId: 'c1', grantId: grant.id, ...(collaboratingOn ? { projectId: collaboratingOn } : {}), ...(keptTo ? { keptTo, projectId: keptTo } : {}) }, handles: {} },
  });
  return out.outputs;
}

describe('resolve-tools acting for whoever the run\'s grant was issued for', () => {
  it('offers what that principal may use, not what the run\'s owner may', async () => {
    const keeper: AgentDefinition = { ...koala, tools: ['save_memory'] };
    const catalogue: ToolContract[] = [{ name: 'save_memory', description: 'Remember something', binding: 'platform' }];
    expect((await offered(keeper, { catalogue })).offered.map((tool) => tool.name)).toEqual(['save_memory']);
    const elsewhere = await offered(keeper, { catalogue, actingFor: 'someone-else' });
    expect(elsewhere.offered).toEqual([]);
    expect(elsewhere.withheld).toContainEqual({ name: 'save_memory', why: WITHHELD_WHY });
  });
});

describe('resolve-tools for someone on a project, by what their role there lets them do', () => {
  const boardTools: ToolContract[] = [{ name: 'mark_done', description: 'Mark a task done', binding: 'platform' }];
  const worker: AgentDefinition = { ...koala, tools: ['mark_done'] };

  it('offers the board\'s tools while their role lets them work on it, and holds them back once that is taken away', async () => {
    expect((await offered(worker, { catalogue: boardTools, actingFor: 'cy', collaboratingOn: 'p1' })).offered.map((tool) => tool.name)).toEqual(['mark_done']);
    const narrowed = await offered(worker, { catalogue: boardTools, actingFor: 'cy', collaboratingOn: 'p1', minus: ['work'] });
    expect(narrowed.offered).toEqual([]);
    expect(narrowed.withheld).toContainEqual({ name: 'mark_done', why: 'it reaches beyond the project the collaborator who asked is on' });
  });
});

describe('resolve-tools for a collaborator, and for the keeper of a conversation others talked in', () => {
  const memoryTools: ToolContract[] = [
    { name: 'save_memory', description: 'Remember something', binding: 'platform' },
    { name: 'forget_memory', description: 'Forget something', binding: 'platform' },
    { name: 'search_web', description: 'Search', binding: 'network' },
  ];
  const keeper: AgentDefinition = { ...koala, tools: ['save_memory', 'forget_memory', 'search_web'] };

  it('says a tool was held back because it reaches beyond the collaborator\'s project, and offers them only the owner\'s servers on it', async () => {
    const theirs = await offered(keeper, { catalogue: memoryTools, actingFor: 'cy', collaboratingOn: 'p1', enabled: ['gitea'] });
    expect(theirs.offered.map((tool) => tool.name)).toEqual(['search_web']);
    expect(theirs.withheld).toEqual(expect.arrayContaining([
      { name: 'save_memory', why: 'it reaches beyond the project the collaborator who asked is on' },
      { name: 'gitea', why: 'it is not attached to the project the collaborator who asked is on' },
    ]));
  });

  it('holds back forgetting and proposing from the keeper, and keeps saving', async () => {
    const kept = await offered(keeper, { catalogue: memoryTools, keptTo: 'p1' });
    expect(kept.offered.map((tool) => tool.name)).toEqual(['save_memory', 'search_web']);
    expect(kept.withheld).toContainEqual({ name: 'forget_memory', why: 'people other than the owner talked in this conversation' });
  });
});

describe('resolve-tools with MCP servers', () => {
  it('offers the tools of a server switched on for the conversation, and none otherwise', async () => {
    expect((await offered(koala)).offered).toEqual([]);
    expect((await offered(koala, { enabled: ['gitea'] })).offered.map((tool) => tool.name)).toEqual(['gitea__list_repos', 'gitea__create_issue']);
  });

  it('withholds what a read-only persona may not do, and says the results come from outside', async () => {
    const out = await offered({ ...koala, maxEffect: 'read' }, { enabled: ['gitea'] });
    expect(out.offered.map((tool) => tool.name)).toEqual(['gitea__list_repos']);
    expect(out.offered[0]!.openWorld).toBe(true);
    expect(out.withheld.map((tool) => tool.name)).toEqual(['gitea__create_issue']);
  });

  it('offers the servers an agent holds, a workspace one only in a workspace', async () => {
    const executor: AgentDefinition = { ...koala, slug: 'executor', servers: ['echoes'], environment: { terminal: true, filesystem: true } };
    const sandbox = { kind: 'sandbox', id: 'sb-1', spec: { kind: 'sandbox', lifecycle: 'invocation' }, capabilities: { kind: 'sandbox', lifecycle: 'invocation' } };
    expect((await offered(executor, { environment: sandbox })).offered.map((tool) => tool.name)).toEqual(['echoes__echo']);
    expect((await offered(executor)).withheld).toEqual([{ name: 'echoes', why: 'it runs in a workspace, and this run has none' }]);
  });

  it('offers no server\'s tools to a step that offers no tools, and only the chosen ones to a step that chooses', async () => {
    expect((await offered(koala, { enabled: ['gitea'], settings: { offer: 'none' } })).offered).toEqual([]);
    expect((await offered(koala, { enabled: ['gitea'], settings: { offer: 'chosen', chosen: ['gitea__list_repos'] } })).offered.map((tool) => tool.name)).toEqual(['gitea__list_repos']);
  });
});

describe('resolve-tools with notes learned about tools', () => {
  const note = (over: Partial<MemoryItem>): MemoryItem => ({ id: 'n', ownerId: 'u1', category: 'tool_note', status: 'active', title: 'Note', text: 'A note.', createdAt: 't0', updatedAt: 't0', ...over });
  const memories = [
    note({ id: 'a', server: 'gitea', tool: 'list_repos', text: 'Page through, it returns twenty at a time.' }),
    note({ id: 'b', server: 'gitea', text: 'Repositories are named owner/name.', model: 'qwen/q' }),
    note({ id: 'c', server: 'gitea', tool: 'create_issue', text: 'Not for this model.', model: 'other/m' }),
  ];

  it('puts each live note on its tool or server, and one kept for a model only on that model', async () => {
    const out = await offered(koala, { enabled: ['gitea'], memories, binding: { model: 'qwen/q' } });
    expect(out.offered.map((tool) => [tool.name, tool.learned, tool.servedBy?.learned])).toEqual([
      ['gitea__list_repos', ['Page through, it returns twenty at a time.'], ['Repositories are named owner/name.']],
      ['gitea__create_issue', undefined, ['Repositories are named owner/name.']],
    ]);
  });

  it('leaves out every note kept for one model when no model is wired', async () => {
    const out = await offered(koala, { enabled: ['gitea'], memories });
    expect(out.offered.map((tool) => [tool.learned, tool.servedBy?.learned])).toEqual([[['Page through, it returns twenty at a time.'], undefined], [undefined, undefined]]);
  });
});
