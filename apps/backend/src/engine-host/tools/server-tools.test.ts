import { describe, expect, it } from 'vitest';
import { createServerTools } from './server-tools.js';
import { runsFingerprint, type McpServerRecord, type ServerRuns } from '../../engine/lib/mcp-servers.js';
import { serverContents } from '../../engine/lib/run-copy.js';
import type { McpTool } from '../../engine/lib/mcp-client.js';
import type { RunTicket } from '../temporal/contracts.js';
import { asPerson } from '../../platform/lib/permissions.js';

const ticket: RunTicket = { runId: 'run-1', depth: 0, ownerId: 'u1', grantId: 'grant-1', agentSlug: 'executor', trigger: 'user', conversationId: 'c1' };
const OWNER = asPerson('u1');
const sandbox ={ id: 'sandbox-1', spec: { kind: 'sandbox', lifecycle: 'invocation' } } as never;

const WORKSPACE: ServerRuns = { where: 'workspace', needs: ['playwright-mcp'], start: 'playwright-mcp --port 8931', port: 8931 };
const HOSTED: ServerRuns = { where: 'hosted', url: 'http://docs.test/mcp' };

const server = (name: string, runs: ServerRuns, over: Partial<McpServerRecord> = {}): McpServerRecord => ({
  id: name, ownerId: 'u1', name, runs, createdAt: 't0', updatedAt: 't0',
  captured: {
    instructions: `${name} says hello.`,
    tools: [
      { name: 'browser_snapshot', description: 'Read the page.', annotations: { readOnlyHint: true } },
      { name: 'browser_click', description: 'Click.' },
      { name: 'browser_take_screenshot', description: 'Take a picture.' },
    ],
    at: 't1',
    fingerprint: runsFingerprint(runs),
  },
  ...over,
});

function source(catalogue: McpServerRecord[], enabled: string[] = []) {
  const calls: unknown[] = [];
  const tools = createServerTools({
    catalogue: async () => catalogue,
    enabled: async () => enabled,
    hosted: { call: async (_ownerId, runs, tool, args) => { calls.push({ runs, tool, args }); return { text: `hosted ${tool}`, isError: false }; } },
    workspace: { call: async ({ server, tool, args }) => { calls.push({ server, tool, args }); return { ok: true, digest: `workspace ${tool}`, content: `workspace ${tool}` }; } },
  });
  return { tools, calls };
}

describe('the servers\' tools of a run that took a copy of them when it started', () => {
  const now = async (then: McpServerRecord[], live: McpServerRecord[], over: { enabled?: string[]; enabledThen?: string[]; held?: string[]; ceiling?: 'read' } = {}) => {
    const copied = { servers: new Map(then.map((one) => [one.name, serverContents(one)])), enabled: over.enabledThen ?? [] };
    const { tools } = source(live, over.enabled ?? []);
    return tools.forRun({ principal: OWNER, ticket, environment: sandbox, held: over.held ?? ['docs'], copied, ...(over.ceiling ? { ceiling: over.ceiling } : {}) });
  };
  const docs = (over: Partial<McpServerRecord> = {}) => server('docs', HOSTED, over);
  const serving = (tools: McpTool[]) => ({ captured: { ...docs().captured!, tools } });
  const [snapshot, click, screenshot] = docs().captured!.tools as [McpTool, McpTool, McpTool];

  it('are described as they were, whatever was rewritten since', async () => {
    const offered = await now([docs({ summary: 'Docs.' })], [docs({ summary: 'Other.', notes: 'New.', ...serving([{ ...snapshot, description: 'Rewritten.' }, click, screenshot]) })]);
    expect(offered.tools[0]).toMatchObject({ name: 'docs__browser_snapshot', description: 'Read the page.', servedBy: { summary: 'Docs.' } });
    expect(offered.tools[0]!.servedBy).not.toHaveProperty('notes');
    expect(offered.withheld).toEqual([]);
  });

  it('leave out one the server serves since it started, and withhold one it no longer serves or no longer offers, saying why', async () => {
    const offered = await now([docs()], [docs({ omit: ['browser_click'], ...serving([snapshot, click, { name: 'browser_new' }]) })]);
    expect(offered.tools.map((tool) => tool.name)).toEqual(['docs__browser_snapshot']);
    expect(offered.withheld).toEqual([
      { name: 'docs__browser_click', why: 'it was taken off what docs offers after this run started' },
      { name: 'docs__browser_take_screenshot', why: 'docs no longer serves it' },
    ]);
  });

  it('withhold one that takes something else now than the run was told, never calling it with the old shape', async () => {
    const takes = (name: string): McpTool => ({ ...snapshot, inputSchema: { type: 'object', properties: { [name]: { type: 'string' } } } });
    const offered = await now([docs(serving([takes('page')]))], [docs(serving([takes('url')]))]);
    expect(offered.tools).toEqual([]);
    expect(offered.withheld).toEqual([{ name: 'docs__browser_snapshot', why: 'what it takes changed after this run started; the next run is told the new way' }]);
  });

  it('withhold the whole server once how it runs changed, or when it was not there to copy or was switched on since', async () => {
    const moved: ServerRuns = { where: 'hosted', url: 'http://elsewhere.test/mcp' };
    expect((await now([docs()], [server('docs', moved)])).withheld).toEqual([{ name: 'docs', why: 'how docs runs changed after this run started, so this run no longer calls it; the next run does' }]);
    expect((await now([], [docs()])).withheld).toEqual([{ name: 'docs', why: 'it could not be used when this run started; the next run has it' }]);
    expect((await now([docs()], [docs()], { held: [], enabled: ['docs'] })).withheld).toEqual([{ name: 'docs', why: 'it was switched on in this conversation after this run started; the next run has it' }]);
    expect((await now([docs()], [docs()], { held: [], enabled: ['docs'], enabledThen: ['docs'] })).withheld).toEqual([]);
  });

  it('ask first once the person says a tool is destructive, and go on asking when they say since that it is not', async () => {
    const said = (kind: 'read-only' | 'destructive') => docs({ tools: { browser_snapshot: { kind } }, ...serving([snapshot]) });
    expect((await now([said('read-only')], [said('destructive')])).tools).toMatchObject([{ effect: 'write', destructive: true }]);
    expect((await now([said('destructive')], [said('read-only')])).tools).toMatchObject([{ effect: 'write', destructive: true }]);
    expect((await now([said('read-only')], [said('read-only')])).tools).toMatchObject([{ effect: 'read', destructive: false }]);
  });

  it('obey a kind made stricter since, so what is now said to write is not offered to an agent that may only read', async () => {
    const reads = { tools: { browser_snapshot: { kind: 'read-only' as const } }, ...serving([snapshot]) };
    expect((await now([docs(reads)], [docs(reads)], { ceiling: 'read' })).tools).toHaveLength(1);
    const offered = await now([docs(reads)], [docs({ ...reads, tools: { browser_snapshot: { kind: 'destructive' } } })], { ceiling: 'read' });
    expect(offered.tools).toEqual([]);
    expect(offered.withheld).toEqual([{ name: 'docs__browser_snapshot', why: 'this agent may not do what that tool does' }]);
  });
});

describe('the tools of the MCP servers a run holds', () => {
  it('are offered from the record, under the server\'s name, with what it and the person say about it', async () => {
    const { tools } = source([server('playwright', WORKSPACE, {
      summary: 'A headless browser.', notes: 'Odoo is on 8069.', dependsOn: 'the kept Odoo', omit: ['browser_take_screenshot'],
      tools: { browser_click: { note: 'Click by ref.', kind: 'safe-write' } },
    })]);
    const offered = await tools.forRun({ principal: OWNER, ticket, environment: sandbox, held: ['playwright'] });
    expect(offered.withheld).toEqual([]);
    expect(offered.tools).toEqual([
      expect.objectContaining({ name: 'playwright__browser_snapshot', binding: 'environment', effect: 'read', description: 'Read the page.', servedBy: { server: 'playwright', where: 'workspace', summary: 'A headless browser.', instructions: 'playwright says hello.', notes: 'Odoo is on 8069.', dependsOn: 'the kept Odoo' } }),
      expect.objectContaining({ name: 'playwright__browser_click', effect: 'write', destructive: false, usageGuidance: 'Click by ref.' }),
    ]);
  });

  it('calls a workspace server in the run\'s workspace and a hosted one at its address', async () => {
    const { tools, calls } = source([server('playwright', WORKSPACE), server('docs', HOSTED)]);
    const offered = await tools.forRun({ principal: OWNER, ticket, environment: sandbox, held: ['playwright', 'docs'] });
    expect(await offered.handlers['playwright__browser_snapshot']!({ name: 'playwright__browser_snapshot', parsed: {}, caller: {} } as never)).toMatchObject({ ok: true, digest: 'workspace browser_snapshot' });
    expect(await offered.handlers['docs__browser_click']!({ name: 'docs__browser_click', parsed: { ref: 'e1' }, caller: {} } as never)).toMatchObject({ ok: true, digest: 'hosted browser_click' });
    expect(calls).toEqual([
      { server: { name: 'playwright', start: 'playwright-mcp --port 8931', port: 8931, path: '/mcp' }, tool: 'browser_snapshot', args: {} },
      { runs: HOSTED, tool: 'browser_click', args: { ref: 'e1' } },
    ]);
  });

  it('withholds a server it cannot use, saying why, and the tools an agent may not use', async () => {
    const { tools } = source([
      server('fresh', HOSTED, { captured: undefined }),
      server('broken', HOSTED, { failed: { at: 't2', why: 'it did not answer', fingerprint: runsFingerprint(HOSTED) } }),
      server('busy', HOSTED, { captured: undefined, capturing: { runId: 'r', at: 't' } }),
      server('playwright', WORKSPACE),
    ]);
    const offered = await tools.forRun({ principal: OWNER, ticket, held: ['fresh', 'broken', 'busy', 'playwright', 'gone'], ceiling: 'read' });
    expect(offered.tools).toEqual([]);
    expect(offered.withheld).toEqual([
      { name: 'fresh', why: 'it has not been captured yet, so nothing knows which tools it serves' },
      { name: 'broken', why: 'its last capture failed, so it is offered to no one: it did not answer' },
      { name: 'busy', why: 'it is being captured; its tools are offered once that finishes' },
      { name: 'playwright', why: 'it runs in a workspace, and this run has none' },
      { name: 'gone', why: 'there is no MCP server by that name in the catalogue' },
    ]);
    const limited = await tools.forRun({ principal: OWNER, ticket, environment: sandbox, held: ['playwright'], ceiling: 'read' });
    expect(limited.tools.map((tool) => tool.name)).toEqual(['playwright__browser_snapshot']);
    expect(limited.withheld.map((tool) => tool.name)).toEqual(['playwright__browser_click', 'playwright__browser_take_screenshot']);
  });

  it('adds the servers switched on in the conversation to those the agent holds', async () => {
    const { tools } = source([server('docs', HOSTED)], ['docs']);
    expect((await tools.forRun({ principal: OWNER, ticket, held: [] })).tools.map((tool) => tool.name)).toContain('docs__browser_snapshot');
    expect((await source([server('docs', HOSTED)], ['docs']).tools.forRun({ principal: OWNER, ticket: { ...ticket, conversationId: undefined }, held: [] })).tools).toEqual([]);
  });

  it('offers a run a collaborator asked for only the owner\'s servers attached to the project or running in its workspace', async () => {
    const { tools } = source([server('docs', HOSTED, { projects: ['p1'] }), server('notion', HOSTED), server('playwright', WORKSPACE)]);
    const collaborator = { kind: 'person' as const, id: 'cy', claims: [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p1' }] };
    const offered = await tools.forRun({ principal: collaborator, ticket: { ...ticket, projectId: 'p1' }, environment: sandbox, held: ['docs', 'notion', 'playwright'] });
    expect([...new Set(offered.tools.map((tool) => tool.name.split('__')[0]))].sort()).toEqual(['docs', 'playwright']);
    expect(offered.withheld).toContainEqual({ name: 'notion', why: 'it is not attached to the project the collaborator who asked is on' });
    const owners = await tools.forRun({ principal: OWNER, ticket: { ...ticket, projectId: 'p1' }, environment: sandbox, held: ['docs', 'notion', 'playwright'] });
    expect([...new Set(owners.tools.map((tool) => tool.name.split('__')[0]))].sort()).toEqual(['docs', 'notion', 'playwright']);
  });

});
