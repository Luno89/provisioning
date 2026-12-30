import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { documentReposOf } from '../engine/lib/workspace-access.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { nodeStreams, type Principal } from '../platform/index.js';
import { testDatabase } from '../platform/lib/test-database.js';
import { seedAll } from '../scripts/seed-all.js';
import { buildWebTools } from '../engine/wiring/web-tools.js';
import { grantHeld, grantsHeldInMemory, hostGrants } from '../engine/testing/run-grants.js';
import { runsFingerprint, type McpServerRecord, type ServerRuns } from '../engine/lib/mcp-servers.js';
import { CustomizationsService, type CustomizationsDeps } from '../releases/services/CustomizationsService.js';
import { storedFilesTwin } from '../files/testing/stored-files-twin.js';
import { designBookFor } from '../projects/services/DesignBook.js';
import { GiteaService } from '../projects/services/GiteaService.js';
import { ProjectRepoService } from '../projects/services/ProjectRepoService.js';
import { TREE_REPO } from '../projects/lib/plan-documents.js';
import { startRealGitea, type RealGitea } from '../projects/testing/real-gitea.js';
import { unexpectedRefusals } from '../projects/testing/project-repo-behaviour.js';
import { runOnHost } from '../extensions/testing/host-op-runs.js';
import { seededProcedures } from '../extensions/seeds.js';
import { BUILD_WORKSPACE } from '../extensions/workspace/procedures.js';
import { CAPTURE_MCP_SERVER } from '../extensions/mcp/procedures.js';
import { createEngineHost, storesFromDatabase } from './host.js';
import type { KoalasCluster } from './sandboxes/kube.js';
import { createWorkspaceRepoResolver, treeWorkspaceRunId } from './sandboxes/workspace-repos.js';

const KEY = 'a'.repeat(64) as never;
const AT = '2026-12-01T00:00:00.000Z';
const NO_REGISTRY = 'this test builds no workspace images';
const WORKSPACE_FILE = '.koala/workspace.json';
const HOSTED: ServerRuns = { where: 'hosted', url: 'http://127.0.0.1:1/mcp' };

let gitea: RealGitea;
let service: GiteaService;
let scratch: string;
let account: { ownerId: string; username: string; passwordEnc: string; createdAt: string };
let worlds = 0;

beforeAll(async () => {
  gitea = await startRealGitea();
  scratch = await mkdtemp(path.join(tmpdir(), 'work-on-host-'));
  const dataDir = path.join(scratch, 'data');
  await mkdir(dataDir);
  await writeFile(path.join(dataDir, '.gitea-admin-password'), gitea.adminPassword);
  service = new GiteaService(KEY, { url: gitea.url }, { dataDir });
  const db = await testDatabase();
  await new ProjectRepoService(db, service, KEY, undefined, { refusals: unexpectedRefusals }).ensureAccountFor('bo');
  account = (await db.projects.getGiteaAccount('bo'))!;
});

afterAll(async () => {
  await gitea?.close();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

const IN_ITS_FOLDER = 'mkdir -p "$0/work" && cd "$0/work" && exec "$@"';

function clusterInAFolder(root: string): KoalasCluster {
  const started = new Set<string>();
  const answer = (said: string, code = 0) => nodeStreams.start({ command: 'sh', args: ['-c', 'printf %s "$0"; exit "$1"', said, String(code)] });
  return {
    start: async (args, io) => {
      const namespace = args[args.indexOf('-n') + 1]!;
      const folder = path.join(root, namespace);
      if (args[0] === 'exec') {
        const local = args.slice(args.indexOf('--') + 1).map((part) => part
          .replaceAll('/tmp/koala-restore.bundle', path.join(folder, 'incoming.bundle'))
          .replace(/(^|[\s'"])\/work\b/g, `$1${folder}/work`));
        return nodeStreams.start({ command: 'sh', args: ['-c', IN_ITS_FOLDER, folder, ...local] }, io);
      }
      if (args[0] === 'get' && args.includes('json')) {
        started.add(namespace);
        return answer(JSON.stringify({ metadata: { name: 'workspace' }, status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0, state: {} }] } }));
      }
      if (args[0] === 'get') return started.has(namespace) ? answer('Running') : answer('', 1);
      return answer('');
    },
  };
}

const collaboratorOn = (project: string): Principal => ({ kind: 'person', id: 'ann', claims: [{ role: 'person' }, { role: 'collaborator', project }] });

async function world() {
  const n = ++worlds;
  const db = await testDatabase();
  await seedAll(db);
  await db.projects.saveGiteaAccount(account);
  for (const [project, tree, name] of [['p1', 't1', 'Shop'], ['p2', 't2', 'Till']] as const) {
    const repo = `${name.toLowerCase()}-${n}`;
    await service.createRepoForUser(account.username, repo);
    await service.commitFiles(account.username, repo, [{ path: 'about.md', content: `This is ${name}.\n` }], 'What it is');
    await db.projects.saveProject({ id: project, name, ownerId: 'bo', giteaOwner: account.username, giteaRepo: repo, appType: 'gitapp', roles: [], createdAt: AT });
    await db.projects.saveTree({ id: tree, ownerId: 'bo', name: `${name} work`, type: 'api-service', projectIds: [project], createdAt: AT, updatedAt: AT } as never);
    await db.projects.saveBranch({ id: `${tree}-b`, ownerId: 'bo', treeId: tree, title: 'Invoices', createdAt: AT, updatedAt: AT } as never);
    await db.projects.saveLeaf({ id: `${tree}-l`, ownerId: 'bo', branchId: `${tree}-b`, title: 'Invoice PDF', body: 'An invoice is a PDF', status: 'pending', createdAt: AT, updatedAt: AT } as never);
    await db.projects.saveTask({ id: `${tree}-k`, ownerId: 'bo', leafId: `${tree}-l`, title: 'Render the PDF', doneMeans: 'it opens', dependsOn: [], status: 'accepted', runs: [], createdAt: AT, updatedAt: AT });
    await db.engine.saveConversation({ id: `${tree}-chat`, ownerId: 'bo', title: name, treeId: tree, projectId: project, messages: [], createdAt: AT, updatedAt: AT });
  }
  await db.engine.saveConversation({ id: 'chat', ownerId: 'bo', title: 'Anything', messages: [], createdAt: AT, updatedAt: AT });

  const repos = new ProjectRepoService(db, service, KEY, undefined, { refusals: unexpectedRefusals });
  const stores = storesFromDatabase(db, { index: async () => undefined, unindex: async () => undefined, search: async () => [] });
  const grown: string[] = [];
  const builds: { treeId: string; commit: string }[] = [];
  const grants = grantsHeldInMemory();
  const host = createEngineHost({
    runGrants: hostGrants(grants),
    models: {} as never,
    cluster: clusterInAFolder(path.join(scratch, `pods-${n}`)),
    registry: { none: NO_REGISTRY },
    revokeRegistryPushToken: async () => undefined,
    stores: { ...stores, grove: { ...stores.grove, growing: { start: async (_ownerId, treeId) => { grown.push(treeId); return { started: true, runId: 'grove-run' } as never; }, status: async () => ({ running: false }) as never } } },
    publishedWorkspaces: { get: (ownerId, treeId) => db.engine.getPublishedWorkspace(ownerId, treeId), save: (workspace) => db.engine.savePublishedWorkspace(workspace) },
    readRepoFile: async (ownerId, repo, file, ref) => (await repos.readDocument(ownerId, repo, file, ref))?.content,
    writeRepoFile: (ownerId, repo, file, content, message, branch) => repos.putDocument(ownerId, repo, file, content, message, branch),
    workspaceBuild: async (_ownerId, treeId, commit) => { builds.push({ treeId, commit }); return { started: true, runId: 'build-run' }; },
    documents: documentReposOf(repos),
    repoFor: createWorkspaceRepoResolver({ trees: () => db.projects.getTrees(), projects: () => db.projects.getProjects(), accountOf: async (ownerId) => (await db.projects.getGiteaAccount(ownerId))?.username }),
    designs: designBookFor(db, storedFilesTwin().files),
    customizations: new CustomizationsService(mock<CustomizationsDeps>({ projects: () => db.projects.getProjects() })),
    mcpHostedUrl: async () => undefined,
    web: await buildWebTools({ settings: {} }),
  });

  const sandbox = (runId: string, persistent = false) => ({
    id: `sandbox-${runId}`,
    spec: { kind: 'sandbox', lifecycle: persistent ? 'persistent' : 'invocation' },
    workspace: { runId, ownerId: 'bo', agent: 'executor', image: 'workspace:1', provides: ['node'], cpu: '1', memory: '1Gi', egress: [], env: [], egressMode: 'declared', ...(persistent ? { persistent: true } : {}) },
  }) as never;

  const call = async (agentSlug: string, name: string, args: Record<string, unknown>, where: { conversationId?: string; projectId?: string; treeId?: string; as?: Principal; runId?: string; approved?: true } = {}) => {
    const runId = where.runId ?? 'r1';
    const grantId = await grantHeld(grants, { ownerId: 'bo', runId, ...(where.as ? { principal: where.as } : {}) });
    return host.tools.run({
      ticket: { runId, depth: 0, ownerId: 'bo', grantId, agentSlug, trigger: 'user', ...(where.conversationId ? { conversationId: where.conversationId } : {}), ...(where.projectId ? { projectId: where.projectId } : {}) },
      nodeId: 'n', name, arguments: JSON.stringify(args),
      ...(where.approved ? { approved: true } : {}),
      environment: where.treeId ? sandbox(treeWorkspaceRunId(where.treeId), true) : sandbox(runId),
    }, 1);
  };
  const operation = (name: string, inputs: Record<string, unknown>, settings: Record<string, unknown> = {}) => host.services.operations![name]!({
    node: { id: 'n', kind: 'host-op', settings: { operation: name, ...settings } },
    run: { launch: { ownerId: 'bo' }, identity: { runId: 'grove-run', agentId: 'grove', depth: 0, trigger: 'user' }, inputs: {}, emit: () => undefined },
    inputs,
  } as never);
  const onMain = (project: 'Shop' | 'Till') => repos.readDocument('bo', `${project.toLowerCase()}-${n}`, WORKSPACE_FILE, 'main').then((read) => read?.content);
  const publish = async (treeId: string, file: Record<string, unknown> = {}) => {
    const { plan, env } = await host.treeWorkspaceFiles!.compose('bo', treeId, file);
    await db.engine.savePublishedWorkspace({ ownerId: 'bo', treeId, file, fingerprint: plan.fingerprint, image: 'workspace:1', provides: plan.provides, lines: plan.lines ?? [], env, baseEnv: plan.env ?? [], publishedAt: AT });
  };
  return { db, host, call, operation, sandbox, grown, builds, onMain, publish };
}

const leafOf = async (db: Awaited<ReturnType<typeof world>>['db'], id: string) => (await db.projects.getLeaves()).find((leaf) => leaf.id === id)!;
const taskOf = async (db: Awaited<ReturnType<typeof world>>['db'], id: string) => (await db.projects.getTasks('bo')).find((task) => task.id === id)!;

describe('a tree\'s workspace, asked for by the agents working in it', () => {
  it('a tool an agent asks for is committed to the tree\'s own project and built, and its task waits until it is there', async () => {
    const { db, call, builds, onMain, publish } = await world();
    await publish('t1');

    const asked = await call('koala', 'change_workspace', { needs: ['jq'], why: 'to read the invoices' }, { conversationId: 't1-chat' });

    expect(asked.ok, asked.content).toBe(true);
    expect(JSON.parse((await onMain('Shop'))!)).toMatchObject({ needs: ['jq'] });
    expect(await onMain('Till')).toBeUndefined();
    expect(builds.map((build) => build.treeId)).toEqual(['t1']);

    const waits = await call('executor', 'mark_waiting', { taskId: 't1-k', waitsFor: 'jq' }, { conversationId: 't1-chat' });
    expect(waits.ok, waits.content).toBe(true);
    expect(await taskOf(db, 't1-k')).toMatchObject({ status: 'waiting', evidence: expect.stringContaining('jq') as string });
    expect(await call('executor', 'mark_waiting', { taskId: 't2-k', waitsFor: 'jq' }, { conversationId: 't2-chat' })).toMatchObject({ ok: false });
  });

  it('a program Koala does not know is refused by name, and nothing is committed', async () => {
    const { call, builds, onMain } = await world();
    const asked = await call('koala', 'change_workspace', { needs: ['no-such-program'], why: 'to see' }, { conversationId: 't1-chat' });
    expect(asked).toMatchObject({ ok: false, content: expect.stringContaining('no-such-program') as string });
    expect(await onMain('Shop')).toBeUndefined();
    expect(builds).toEqual([]);
  });

  it('accepted work whose checks need a browser asks for one: work not done waits, and a story already done is put aside', async () => {
    const { db, host, builds, onMain, publish } = await world();
    await publish('t1');
    const inBrowser = { e2e: { specs: ['e2e'] } };
    await db.projects.saveTask({ ...(await taskOf(db, 't1-k')), checks: inBrowser });
    await db.projects.saveLeaf({ ...(await leafOf(db, 't1-l')), id: 'finished', title: 'Totals', status: 'pending' });
    await db.projects.saveTask({ ...(await taskOf(db, 't1-k')), id: 'finished-k', leafId: 'finished', status: 'done' });

    expect(await host.acceptedNeeds!('bo', await taskOf(db, 't1-k'))).toMatchObject({ waiting: ['t1-k'] });
    expect(await host.checkNeeds!('bo', 't1', ['finished-k'])).toMatchObject({ parked: ['finished'] });

    expect((JSON.parse((await onMain('Shop'))!) as { needs: string[] }).needs).toHaveLength(1);
    expect(builds.map((build) => build.treeId)).toEqual(['t1']);
    expect((await taskOf(db, 't1-k')).status).toBe('waiting');
    expect((await leafOf(db, 'finished')).waitingFor?.reason).toContain('the workspace getting');
  });

  it('a story put aside goes back in line and its tree grows on, once the workspace it waited for is there', async () => {
    const { db, host, grown, publish } = await world();
    await publish('t1');
    await db.projects.saveLeaf({ ...(await leafOf(db, 't1-l')), waitingFor: { reason: 'jq', since: AT } });
    await db.projects.saveTask({ ...(await taskOf(db, 't1-k')), status: 'waiting' });

    const built = await runOnHost({ procedure: BUILD_WORKSPACE, operations: host.services.operations! as never, runId: 'build-run', agentId: 'workspace', ownerId: 'bo', inputs: { treeId: 't1' } });

    expect(built).toMatchObject({ outcome: 'ok', reason: 'the tree already works in this workspace' });
    expect((await leafOf(db, 't1-l')).waitingFor).toBeUndefined();
    expect((await taskOf(db, 't1-k')).status).toBe('accepted');
    expect(grown).toEqual(['t1']);
  });

  it('a change that cannot be built leaves the tree the workspace it had, saying why', async () => {
    const { db, host, call, grown, publish } = await world();
    await publish('t1');
    await call('koala', 'change_workspace', { needs: ['jq'], why: 'to read the invoices' }, { conversationId: 't1-chat' });

    const built = await runOnHost({ procedure: BUILD_WORKSPACE, operations: host.services.operations! as never, runId: 'build-run', agentId: 'workspace', ownerId: 'bo', inputs: { treeId: 't1' } });

    expect(built).toMatchObject({ outcome: 'failed', reason: NO_REGISTRY });
    expect(await db.engine.getPublishedWorkspace('bo', 't1')).toMatchObject({ image: 'workspace:1', next: { stage: 'failed', reason: NO_REGISTRY } });
    expect(grown).toEqual([]);
  });

  it('a story left waiting is put aside while the workspace lacks what main asks for, and simply goes back in line when it has it all', async () => {
    const { db, call, operation, publish } = await world();
    await publish('t1');
    await publish('t2');
    await call('koala', 'change_workspace', { needs: ['jq'], why: 'to read the invoices' }, { conversationId: 't1-chat' });
    for (const id of ['t1-l', 't2-l']) {
      await db.projects.saveLeaf({ ...(await leafOf(db, id)), status: 'running' });
      await operation('grove.return-leaf', { leaf: { leafId: id }, reason: 'it needs jq' }, { parked: true });
    }
    expect(await leafOf(db, 't1-l')).toMatchObject({ status: 'pending', waitingFor: { reason: 'it needs jq' } });
    expect((await leafOf(db, 't2-l')).waitingFor).toBeUndefined();
  });

  it('a workspace is composed from the agents its tree type works with', async () => {
    const { db, host } = await world();
    const runCommand = (await db.engine.getEngineTools('bo')).find((tool) => tool.name === 'run_command')!;
    await db.engine.saveEngineTool({ ...runCommand, name: 'count_citations', ownerId: 'bo', needs: ['jq'] });
    await db.engine.saveToolGrant({ ownerId: 'bo', agent: 'paper-writer', tool: 'count_citations' });
    const [tree] = (await db.projects.getTrees()).filter((entry) => entry.id === 't2');
    await db.projects.saveTree({ ...tree!, type: 'research-paper' });

    const service = await host.treeWorkspaceFiles!.compose('bo', 't1', {});
    const paper = await host.treeWorkspaceFiles!.compose('bo', 't2', {});

    expect(service.plan.provides).not.toContain('jq');
    expect(paper.plan.provides).toContain('jq');
  });

  it('a tree\'s sandbox starts with its own project\'s files in it', async () => {
    const { call } = await world();
    const read = await call('executor', 'run_command', { command: `cat ${TREE_REPO}/about.md` }, { treeId: 't1' });
    expect(read, JSON.stringify(read)).toMatchObject({ ok: true, content: expect.stringContaining('This is Shop.') as string });
  });

  it('a step\'s own code runs in the run\'s sandbox and hands back what it returns', async () => {
    const { host, sandbox } = await world();
    expect(await host.services.code!.run({
      ticket: { runId: 'r1', depth: 0, ownerId: 'bo', grantId: 'g', agentSlug: 'executor', trigger: 'user' } as never,
      nodeId: 'add-up', body: 'return { total: inputs.a + inputs.b };', inputs: { a: 2, b: 3 }, environment: sandbox('r1'),
    })).toEqual({ ok: true, outputs: { total: 5 } });
  });
});

describe('an MCP server that runs in a workspace', () => {
  const server = async (needs: Record<string, unknown> = {}): Promise<McpServerRecord> => {
    const runs = { where: 'workspace', start: 'echo "no such module" >&2; exit 3', port: await portToHandOn(), ...needs } as unknown as ServerRuns;
    return {
      id: 'd1', ownerId: 'bo', name: 'scales', runs, createdAt: AT, updatedAt: AT, tools: { weigh: { kind: 'read-only' } },
      captured: { tools: [{ name: 'weigh', description: 'Weighs', annotations: { readOnlyHint: true } }], at: AT, fingerprint: runsFingerprint(runs) },
    } as McpServerRecord;
  };

  it('is started in the run\'s own sandbox when a tool of it is called, and the run is told why it would not start', async () => {
    const { db, call } = await world();
    await db.engine.saveMcpServer(await server());
    await db.engine.addToConversation('bo', 'chat', { mcpServers: ['scales'] }, 'now');
    expect(await call('koala', 'scales__weigh', {}, { conversationId: 'chat' })).toMatchObject({ ok: false, content: expect.stringMatching(/^scales could not be started in the workspace: .*no such module/s) as string });
  });

  it('is captured by building its image first, and its record says why that image could not be had', async () => {
    const { db, host } = await world();
    await db.engine.saveMcpServer(await server({ needs: ['jq'] }));
    const captured = await runOnHost({ procedure: CAPTURE_MCP_SERVER, operations: host.services.operations! as never, runId: 'capture', agentId: 'mcp-capture', ownerId: 'bo', inputs: { serverId: 'd1' } });
    expect(captured).toMatchObject({ outcome: 'failed' });
    expect((await db.engine.getMcpServers('bo'))[0]!.failed?.why).toBe(`its image did not build: ${NO_REGISTRY}`);
  });
});

describe('what a run may reach, from the project it is about', () => {
  const REACHES = [
    ['the tree', 'koala', 'read_tree', (tree: string) => ({ treeId: tree })],
    ['the feature', 'koala', 'propose_stories', (tree: string) => ({ branchId: `${tree}-b`, why: 'w', stories: [] })],
    ['the story', 'koala', 'propose_story_change', (tree: string) => ({ leafId: `${tree}-l`, title: 'Invoice as PDF', why: 'clearer' })],
    ['the task', 'executor', 'mark_waiting', (tree: string) => ({ taskId: `${tree}-k`, waitsFor: 'jq' })],
  ] as const;

  it.each(REACHES)('answering a collaborator on one project, %s of that project is reached and another project\'s is not', async (_what, agent, tool, args) => {
    const { call } = await world();
    const outside = /names something outside the project/;
    expect((await call(agent, tool, args('t1'), { as: collaboratorOn('p1') })).content).not.toMatch(outside);
    expect((await call(agent, tool, args('t2'), { as: collaboratorOn('p1') })).content).toMatch(outside);
  });

  it('a chat about one project answers a collaborator on it, and a chat about another does not', async () => {
    const { call } = await world();
    expect(await call('planner', 'list_tasks', {}, { as: collaboratorOn('p1'), conversationId: 't1-chat' })).toMatchObject({ ok: true });
    expect(await call('planner', 'list_tasks', {}, { as: collaboratorOn('p1'), conversationId: 't2-chat' })).toMatchObject({ ok: false });
  });
});

describe('what Koala puts on a card for the person', () => {
  it('releasing a tree type or a project differently, only with an agent that releases builds', async () => {
    const { db, call } = await world();
    const release = (args: Record<string, unknown>) => call('koala', 'propose_release_change', { why: 'no previews', ...args }, { conversationId: 'chat' });

    expect(await release({ treeType: 'api-service', agent: 'release-replace' })).toMatchObject({ ok: true });
    expect(await release({ project: 'p1', agent: 'release-replace' })).toMatchObject({ ok: true, digest: 'proposed: Release Shop with the release-replace agent' });
    expect(await release({ project: 'p1', agent: 'release-replace' })).toMatchObject({ ok: true, digest: 'already proposed: Release Shop with the release-replace agent' });
    expect(await release({ project: 'p1', agent: 'research' })).toMatchObject({ ok: false, content: expect.stringContaining('nothing was proposed') as string });

    expect((await db.engine.getActionProposals('bo')).map((card) => [card.kind, card.params?.id, card.status]).sort()).toEqual([['set_release', 'api-service', 'proposed'], ['set_release', 'p1', 'proposed']]);
  });

  it('what the live app holds outside git is asked of the project the tree works on', async () => {
    const { call } = await world();
    expect(await call('koala', 'app_drift', {}, { treeId: 't1' })).toMatchObject({ ok: true, content: 'Shop has no cluster to release on yet.' });
    expect(await call('koala', 'app_drift', {}, { treeId: 't2' })).toMatchObject({ ok: true, content: 'Till has no cluster to release on yet.' });
  });

  it('a secret is asked for once, for the project the chat\'s tree works on', async () => {
    const { db, call } = await world();
    const ask = () => call('koala', 'request_secret', { key: 'STRIPE_KEY', description: 'The key Stripe gives the shop' }, { conversationId: 't1-chat' });
    expect(await ask()).toMatchObject({ ok: true, digest: 'STRIPE_KEY: requested' });
    expect((await ask()).content).toMatch(/^STRIPE_KEY is already waiting/);
    expect(await db.projects.getSecretRequests('bo')).toMatchObject([{ key: 'STRIPE_KEY', projectId: 'p1', treeId: 't1', conversationId: 't1-chat', status: 'requested' }]);
  });

  it('a host on the internet is asked for once, naming the tree the work is for, and not at all when it is granted', async () => {
    const { db, call } = await world();
    const ask = (host: string) => call('executor', 'request_egress', { host, why: 'to take payments' }, { projectId: 'p1' });
    expect(await ask('api.stripe.com')).toMatchObject({ ok: true, digest: 'api.stripe.com: asked' });
    expect(await ask('api.stripe.com')).toMatchObject({ ok: true, digest: 'api.stripe.com: already asked' });
    expect(await db.infrastructure.getEgressRequests('bo')).toMatchObject([{ host: 'api.stripe.com', treeId: 't1', status: 'requested' }]);

    await db.infrastructure.saveEgressGrant({ id: 'g1', ownerId: 'bo', agentSlug: 'executor', host: 'maps.example.com', createdAt: AT } as never);
    expect(await ask('maps.example.com')).toMatchObject({ ok: true, digest: 'maps.example.com: already granted' });
  });
});

describe('a design Koala shows on a project', () => {
  const portal = (html: string, over: Record<string, unknown> = {}) => ({ title: 'Invoice look', leafId: 't1-l', options: [{ name: 'Green', pages: [{ name: 'Invoice', html }] }], ...over });
  const inWorktree = async ({ operation, call }: Awaited<ReturnType<typeof world>>) => {
    const opened = await operation('grove.open-tree', { treeId: 't1' });
    const { tree, environment } = opened.outputs as Record<string, unknown>;
    const prepared = await operation('grove.prepare-worktrees', { tree, environment, leaves: [{ id: 't1-l', title: 'Invoice PDF' }] });
    const [item] = (prepared.outputs as { items: Record<string, unknown>[] }).items;
    const read = await call('executor', 'run_command', { command: 'cd /work/trees/t1-l && cat leaves/t1-l.design/*; git status --porcelain; git log -1 --format=%s' }, { treeId: 't1' });
    return { said: item?.design, read: (read.content ?? '').trim() };
  };

  it('is kept for the people of the project, and once approved its pages are in the story\'s own worktree until the approval is taken back', async () => {
    const made = await world();
    const { db, call } = made;
    const shown = await call('koala', 'show_design', portal('<h1>Green</h1>'), { conversationId: 't1-chat' });
    expect(shown.ok, shown.content).toBe(true);
    const [design] = await db.projects.getDesigns('bo');
    expect(design).toMatchObject({ projectId: 'p1', leafId: 't1-l', conversationId: 't1-chat' });
    expect((await inWorktree(made)).said).toBeUndefined();

    await db.projects.setDesignApproval('bo', design!.id, { optionId: 'o1', version: 1, by: 'bo', at: AT });
    const approved = await inWorktree(made);
    expect(approved.said).toContain('leaves/t1-l.design/1.html (Invoice)');
    expect(approved.read).toBe('<h1>Green</h1>the design this leaf is built to');

    await db.projects.setDesignApproval('bo', design!.id, undefined);
    const back = await inWorktree(made);
    expect(back.said).toBeUndefined();
    expect(back.read).not.toContain('<h1>Green</h1>');
  });

  it('is refused for a collaborator who may not ask Koala here, for another project\'s story, and in a chat of no project', async () => {
    const { db, call } = await world();
    expect(await call('koala', 'show_design', portal('<p>x</p>'), { as: collaboratorOn('p1'), conversationId: 't1-chat' })).toMatchObject({ ok: false });
    expect(await call('koala', 'show_design', portal('<p>x</p>', { leafId: 't2-l' }), { conversationId: 't1-chat' })).toMatchObject({ ok: false, content: 'no such story in this project: t2-l. Nothing was shown.' });
    expect(await call('koala', 'show_design', portal('<p>x</p>'), { conversationId: 'chat' })).toMatchObject({ ok: false, content: 'This chat belongs to no project, so no design can be shown in it. Show it in one of the project\'s rooms. Nothing was shown.' });
    expect(await db.projects.getDesigns('bo')).toEqual([]);
  });
});

describe('what the memory keeper proposes from what it read', () => {
  it('a check of an agent, kept once and not again while it waits', async () => {
    const { db, call } = await world();
    const propose = () => call('memory-keeper', 'propose_scenario', { agent: 'research', name: 'Finds the price', checks: 'It names the price', message: 'What does it cost?', toolsCalled: ['fetch_web_page'], why: 'it guessed' });
    const first = await propose();
    expect(first.ok, first.content).toBe(true);
    expect((await propose()).content).toMatch(/is already waiting for the person; nothing was proposed$/);
    const [kept] = await db.checks.getEvalRecords<{ id: string; ownerId: string; scenario: { agent: string; procedure?: string } }>('evalScenarioProposals', 'bo', 10);
    expect(kept).toMatchObject({ ownerId: 'bo', scenario: { agent: 'research' } });

    await db.checks.saveEvalRecord('evalScenarios', { ...kept!.scenario, id: kept!.id, ownerId: 'bo' } as never);
    expect((await propose()).content).toMatch(/^there is already a scenario /);
  });

  it('a new prompt for an agent beside the one it has, and a procedure to change only when it exists', async () => {
    const { db, call } = await world();
    const prompt = () => call('memory-keeper', 'propose_prompt_change', { agent: 'research', prompt: 'You look things up twice.', why: 'it guessed' });
    expect(await prompt()).toMatchObject({ ok: true, digest: 'proposed a prompt change for research' });
    expect(await prompt()).toMatchObject({ ok: false, content: 'a prompt change for research is already waiting; nothing was proposed' });
    expect(await call('memory-keeper', 'request_procedure_change', { agent: 'research', request: 'ask first', why: 'it guessed' })).toMatchObject({ ok: true });
    expect(await call('memory-keeper', 'request_procedure_change', { agent: 'research', procedure: 'ghost', request: 'ask first', why: 'it guessed' })).toMatchObject({ ok: false, content: 'there is no procedure called "ghost"' });
    const kept = await db.checks.getEvalRecords<{ id: string; ownerId: string; kind: string; currentPrompt?: string }>('evalAgentChanges', 'bo', 10);
    expect(kept.map((change) => change.kind).sort()).toEqual(['procedure', 'prompt']);
    expect(kept.find((change) => change.kind === 'prompt')!.currentPrompt).toBeTruthy();
  });

  it('a note about a tool Koala has or one an MCP server of the person\'s serves, and about no other', async () => {
    const { db, call } = await world();
    await db.engine.saveMcpServer({ id: 'd1', ownerId: 'bo', name: 'scales', runs: HOSTED, createdAt: AT, updatedAt: AT, captured: { tools: [{ name: 'weigh', description: 'Weighs' }], at: AT, fingerprint: runsFingerprint(HOSTED) } });
    const note = (tool: string) => call('memory-keeper', 'propose_tool_note', { tool, text: 'Give it a full address.', why: 'it failed on a short one' });
    expect(await note('fetch_web_page')).toMatchObject({ ok: true });
    expect(await note('scales__weigh')).toMatchObject({ ok: true });
    expect(await note('scales__paint')).toMatchObject({ ok: false, content: 'there is no tool called "scales__paint"; name it exactly as it is offered' });
    expect((await db.memory.getMemories('bo')).map((memory) => [memory.server, memory.tool, memory.status]).sort()).toEqual([[undefined, 'fetch_web_page', 'trial'], ['scales', 'weigh', 'trial']]);
  });

  it('a memory remembers what the run that saved it had read, and what the runs it read had read', async () => {
    const { db, call } = await world();
    await db.engine.openRunReads('family-1', 'bo', 'keeper-run', 'fp-1', AT);
    await db.engine.openRunReads('family-2', 'bo', 'work-run', 'fp-2', AT);
    await db.engine.addRunReads('family-1', { classes: ['private'], private: [], outside: [], hosts: [], readRuns: ['work-run'] }, AT);
    await db.engine.addRunReads('family-2', { classes: ['web'], private: [], outside: [], hosts: ['example.com'] }, AT);
    const saved = await call('memory-keeper', 'save_memory', { text: 'The shop is priced in euros.', category: 'project_facts', scope: 'global' }, { runId: 'keeper-run' });
    expect(saved.ok, saved.content).toBe(true);
    expect((await db.memory.getMemories('bo'))[0]!.provenance?.sources).toEqual({ classes: ['private', 'web'], hosts: ['example.com'], runs: ['keeper-run', 'work-run'] });
  });
});

describe('the work of a tree, as its agents record it', () => {
  it('a plan is proposed for the tree the chat is about, a second replacing the first, and a new tree only of a type there is', async () => {
    const { db, call } = await world();
    const plan = (over: Record<string, unknown> = {}) => ({
      planDoc: '# More\n\n## Destination\nbye.txt exists.\n\n## Not yet specified\nNone\n\n## Out of scope\nNone',
      branches: [{ title: 'More', leaves: [{ key: 'bye', title: 'Bye', body: 'bye.txt says bye', brief: 'Write bye.txt.', dependsOn: ['t1-l'], tasks: [] }] }],
      ...over,
    });
    for (let i = 0; i < 2; i += 1) {
      const proposed = await call('planner', 'propose_plan', plan(), { conversationId: 't1-chat' });
      expect(proposed.ok, proposed.content).toBe(true);
    }
    expect((await db.projects.getPlanProposals('bo', 't1-chat')).map((entry) => [entry.status, entry.plan?.treeId]).sort()).toEqual([['proposed', 't1'], ['superseded', 't1']]);

    const fresh = plan({ branches: [{ title: 'More', leaves: [{ key: 'bye', title: 'Bye', body: 'bye.txt says bye', brief: 'Write bye.txt.', dependsOn: [], tasks: [] }] }] });
    const made = await call('planner', 'propose_plan', { ...fresh, tree: { name: 'Post', type: 'api-service', goal: 'letters go out' } }, { conversationId: 'chat' });
    expect(made.ok, made.content).toBe(true);
    expect(await call('planner', 'propose_plan', { ...fresh, tree: { name: 'Post', type: 'no-such-type', goal: 'letters go out' } }, { conversationId: 'chat' })).toMatchObject({ ok: false });
  });

  it('a claimed story is settled by the judge, and one that failed waits on the replan already proposed for it', async () => {
    const { db, call, operation } = await world();
    await db.projects.saveLeaf({ ...(await leafOf(db, 't1-l')), status: 'claimed', claim: { evidence: 'npm test: 4 passed', at: AT } } as never);
    const judged = await call('leaf-judge', 'settle_leaf', { leafId: 't1-l', verdict: 'failed', note: 'no PDF is made' });
    expect(judged.ok, judged.content).toBe(true);
    expect((await leafOf(db, 't1-l')).status).toBe('failed');

    expect(await operation('grove.open-proposals', { tree: { id: 't1' } })).toMatchObject({ exit: 'none' });
    await db.projects.savePlanProposal({ id: 'replan', ownerId: 'bo', status: 'proposed', leafPlan: { treeId: 't1', leafId: 't1-l', leafTitle: 'Invoice PDF', mode: 'replan', why: 'it failed', brief: 'again', tasks: [] }, createdAt: AT, updatedAt: AT } as never);
    expect(await operation('grove.open-proposals', { tree: { id: 't1' } })).toMatchObject({ exit: 'some', outputs: { proposals: ['replan'] } });
  });

  it('a procedure the agent builder saves is the person\'s own copy, numbered after the one before', async () => {
    const { db, call } = await world();
    const rounds = seededProcedures().find((procedure) => procedure.id === 'tool-rounds')!;
    const save = ({ name = 'My rounds', ...from }: { from?: number; name?: string }) => call('agent-builder', 'save_procedure', { source: JSON.stringify({ ...rounds, id: 'my-rounds', name }), ...from }, { approved: true });
    expect(await save({})).toMatchObject({ ok: true, digest: 'saved as your own copy: my-rounds v1' });
    expect(await save({ from: 1 })).toMatchObject({ ok: true, digest: 'nothing changed, so your own copy is still my-rounds v1' });
    expect(await save({ from: 1, name: 'My own rounds' })).toMatchObject({ ok: true, digest: 'saved as your own copy: my-rounds v2' });
    expect(await db.engine.getProcedure('bo', 'my-rounds')).toMatchObject({ ownerId: 'bo', version: '2' });
    expect(await db.engine.getDefinitionVersions('bo', 'procedure', 'my-rounds')).toMatchObject([
      { number: 2, by: { kind: 'agent', agent: 'agent-builder', runId: 'r1' } },
      { number: 1, by: { kind: 'agent', agent: 'agent-builder', runId: 'r1' } },
    ]);
  });

  it('a page on the person\'s own network is never fetched, saying so', async () => {
    const { call } = await world();
    expect(await call('research', 'fetch_web_page', { url: 'http://127.0.0.1:9/admin' })).toMatchObject({ ok: false, content: expect.stringMatching(/^Koala fetches only pages on the open internet, and not this one/) as string });
  });
});
