import { containing } from '../../platform/lib/test-matchers.js';
import { describe, it, expect, afterEach, vi } from 'vitest';
import axios from 'axios';
import { treesRouter } from './trees.js';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { GroveRunService } from '../services/GroveRunService.js';
import { GroveDeletionService } from '../services/GroveDeletionService.js';
import { GroveOrderService } from '../services/GroveOrderService.js';
import { TreeHomeService } from '../services/TreeHomeService.js';
import { TreeWorkspaceService } from '../services/TreeWorkspaceService.js';
import { WorkspaceFileService } from '../../engine/services/WorkspaceFileService.js';
import { TreeModelsService } from '../../models/services/TreeModelsService.js';
import type { ModelProvider } from '../../models/lib/model-registry.js';
import { seedTreeTypes } from '../lib/tree-types.js';
import type { Database } from '../../platform/lib/db-interface.js';
import type { ProjectMetadata } from '../../platform/lib/types.js';
import type { Tree } from '../lib/trees.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.restoreAllMocks(); });

const terminate = vi.fn(async (_workflowId: string, _reason: string) => true);
const workspaces = {
  state: vi.fn(async (_treeId: string) => 'parked' as const),
  release: vi.fn(async (_treeId: string, _ownerId: string) => ({ saved: false as const, why: 'no documents in this test' })),
};

let running = false;
const launcher = {
  startGroveRun: vi.fn(async (_ownerId: string, _treeId: string) => {
    if (running) return { started: false as const, reason: 'running' as const };
    running = true;
    return { started: true as const, workflowId: 'grove-run-t1' };
  }),
  groveRunStatus: vi.fn(async () => (running ? { state: 'running' as const, startedAt: 'then' } : { state: 'none' as const })),
  signalGroveRun: vi.fn(async (_treeId: string, _signal: string) => running),
};

let homeFails = false;
const homeFor = (db: Database) => new TreeHomeService({
  treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
  projects: () => db.projects.getProjects(),
  createProject: async (ownerId, project) => {
    if (homeFails) throw new Error('Gitea is down');
    return db.projects.saveProjectInfo({ id: project.id!, name: project.name, ownerId, giteaOwner: 'koala-u', giteaRepo: project.repo, appType: 'gitapp', createdAt: 'now' } as ProjectMetadata);
  },
  registerProject: async (ownerId, name, id) => {
    if (homeFails) throw new Error('You already have 50 projects (limit 50).');
    const made: ProjectMetadata = { id, name, ownerId, appType: 'local', roles: [], createdAt: 'now' };
    await db.projects.saveProject(made);
    return made;
  },
  starter: async () => [],
  saveTree: (made) => db.projects.saveTree(made),
});

const executor = { slug: 'executor', name: 'Executor', procedure: { nodes: [{ id: 'm', kind: 'call-model', settings: {} }], groups: [] } } as never;
const grower = { slug: 'grove', name: 'Grove', procedure: { nodes: [{ id: 'w', kind: 'fan-out', settings: { agent: 'executor' } }], groups: [] } } as never;
const modelsFor = (db: Database) => new TreeModelsService({
  store: db.projects,
  models: { list: async () => [{ id: 'tabby' }] as ModelProvider[], route: async () => ({ provider: { id: 'tabby' } as ModelProvider }) },
  agentOf: async (_owner, slug) => (slug === 'executor' ? executor : slug === 'grove' ? grower : undefined),
});

const changed: string[] = [];

const mount = async (): Promise<Harness> => {
  changed.length = 0;
  workspaces.state.mockClear();
  workspaces.release.mockClear();
  launcher.startGroveRun.mockClear();
  running = false;
  h = await mountRouter({
    prefix: '/api/trees',
    router: (db) => treesRouter({ db, workspaces, runs: new GroveRunService({ store: db, launcher }), deletion: new GroveDeletionService({ store: db, workflows: { stop: terminate }, workspaces }), order: new GroveOrderService({ store: db.projects }), home: homeFor(db), models: modelsFor(db), changed: (ownerId) => { changed.push(ownerId); } }),
  });
  return h!;
};

const tree = (over: Record<string, unknown> = {}) => ({
  id: 't1', ownerId: TEST_USER.id, name: 'widget', type: 'api-service', projectIds: [],
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  ...over,
});

describe('a tree\'s workspace', () => {
  it('reports the state of the tree\'s sandbox', async () => {
    const harness = await mount();
    await harness.db.projects.saveTree(tree() as never);
    const res = await axios.get(harness.url('/api/trees/t1/workspace'));
    expect(res.data).toEqual({ state: 'parked' });
    expect(workspaces.state).toHaveBeenCalledWith('t1');
  });

  it('releases the sandbox on request, and never another owner\'s', async () => {
    const harness = await mount();
    await harness.db.projects.saveTree(tree() as never);
    await harness.db.projects.saveTree(tree({ id: 't2', ownerId: 'someone-else' }) as never);

    const res = await axios.delete(harness.url('/api/trees/t1/workspace'));
    expect(res.data).toEqual({ state: 'none' });
    await expect(axios.delete(harness.url('/api/trees/t2/workspace'))).rejects.toMatchObject({ response: { status: 404 } });
    expect(workspaces.release.mock.calls).toEqual([['t1', TEST_USER.id]]);
  });

  it('deleting a tree takes everything about it: its run, branches, leaves, tasks, plans, conversations and sandbox', async () => {
    const harness = await mount();
    terminate.mockClear();
    const db = harness.db;
    const stamp = 'now';
    await db.projects.saveTree(tree() as never);
    await db.projects.saveTree(tree({ id: 'keep' }) as never);
    await db.projects.saveBranch({ id: 'b1', ownerId: TEST_USER.id, treeId: 't1', title: 'B', createdAt: stamp, updatedAt: stamp } as never);
    await db.projects.saveBranch({ id: 'b-keep', ownerId: TEST_USER.id, treeId: 'keep', title: 'B', createdAt: stamp, updatedAt: stamp } as never);
    await db.projects.saveLeaf({ id: 'l1', ownerId: TEST_USER.id, branchId: 'b1', title: 'L', status: 'pending', createdAt: stamp, updatedAt: stamp } as never);
    await db.projects.saveLeaf({ id: 'l-keep', ownerId: TEST_USER.id, branchId: 'b-keep', title: 'L', status: 'pending', createdAt: stamp, updatedAt: stamp } as never);
    await db.projects.saveTask({ id: 'k1', ownerId: TEST_USER.id, leafId: 'l1', title: 'T', doneMeans: 'd', dependsOn: [], status: 'accepted', runs: [], createdAt: stamp, updatedAt: stamp } as never);
    await db.engine.saveConversation({ id: 'c1', ownerId: TEST_USER.id, title: 'about t1', treeId: 't1', messages: [], createdAt: stamp, updatedAt: stamp });
    await db.projects.savePlanProposal({ id: 'p1', ownerId: TEST_USER.id, status: 'adopting', leafPlan: { treeId: 't1', leafId: 'l1', leafTitle: 'L', mode: 'replan', why: 'w', brief: 'b', tasks: [] }, createdAt: stamp, updatedAt: stamp });

    const res = await axios.delete(harness.url('/api/trees/t1'));

    expect(res.data).toMatchObject({ success: true, stoppedRun: true });
    expect(changed).toEqual([TEST_USER.id]);
    expect(terminate.mock.calls.map(([id]) => id)).toEqual(['grove-run-t1', 'adopt-plan-p1']);
    expect(workspaces.release.mock.calls).toEqual([['t1', TEST_USER.id]]);
    expect((await db.projects.getTrees()).map((t) => t.id)).toEqual(['keep']);
    expect((await db.projects.getBranches()).map((b) => b.id)).toEqual(['b-keep']);
    expect((await db.projects.getLeaves()).map((l) => l.id)).toEqual(['l-keep']);
    expect(await db.projects.getTasks(TEST_USER.id)).toEqual([]);
    expect(await db.engine.getConversation(TEST_USER.id, 'c1')).toBeUndefined();
    expect(await db.projects.getPlanProposals(TEST_USER.id)).toEqual([]);
  });

  it('deletes nothing when the tree\'s repository could not be saved first', async () => {
    const harness = await mount();
    await harness.db.projects.saveTree(tree() as never);
    const stamp = new Date().toISOString();
    await harness.db.projects.saveLeaf({ id: 'l1', ownerId: TEST_USER.id, branchId: 'b1', title: 'L', status: 'pending', createdAt: stamp, updatedAt: stamp } as never);
    workspaces.release.mockRejectedValueOnce(new Error('Pushing to koala-u1/tree-t1 failed: Gitea is down'));

    const err = await axios.delete<{ error?: string }>(harness.url('/api/trees/t1'), { validateStatus: () => true });

    expect(err.status).toBe(500);
    expect((await harness.db.projects.getTrees()).map((t) => t.id)).toEqual(['t1']);
    expect((await harness.db.projects.getLeaves()).map((l) => l.id)).toEqual(['l1']);
  });

  it('refuses to delete another owner\'s tree and touches nothing', async () => {
    const harness = await mount();
    await harness.db.projects.saveTree(tree({ ownerId: 'someone-else' }) as never);
    const err = await axios.delete<{ error?: string }>(harness.url('/api/trees/t1'), { validateStatus: () => true });
    expect(err.status).toBe(404);
    expect(await harness.db.projects.getTrees()).toHaveLength(1);
  });
});

describe('running a tree on the engine', () => {
  const branch = { id: 'b1', ownerId: TEST_USER.id, treeId: 't1', title: 'B', createdAt: 'now', updatedAt: 'now' };
  const leafOf = (over: Record<string, unknown> = {}) => ({
    id: 'l1', ownerId: TEST_USER.id, branchId: 'b1', title: 'L', status: 'pending',
    createdAt: 'now', updatedAt: 'now', ...over,
  });

  it('starts one run for a planned tree, and reports it running', async () => {
    const harness = await mount();
    await harness.db.projects.saveTree(tree() as never);
    await harness.db.projects.saveBranch(branch as never);
    await harness.db.projects.saveLeaf(leafOf() as never);

    const first = await axios.post(harness.url('/api/trees/t1/run'));
    const second = await axios.post(harness.url('/api/trees/t1/run'));
    const status = await axios.get(harness.url('/api/trees/t1/run'));

    expect(first.status).toBe(202);
    expect(first.data).toMatchObject({ state: 'running' });
    expect(second.data).toMatchObject({ state: 'running' });
    expect(launcher.startGroveRun).toHaveBeenCalledWith(TEST_USER.id, 't1');
    expect(status.data).toMatchObject({ state: 'running' });
  });

  it('says which story waits for the person to allow a call, while its run still waits on it', async () => {
    const asking = vi.fn(async (runId: string) => (runId === 'g~1-leaf-1-executor-1' ? ['c1'] : []));
    const status = { state: 'running' as const, startedAt: 'then', turnId: 'g~1' };
    const harness = await mountRouter({
      prefix: '/api/trees',
      router: (db) => treesRouter({ db, workspaces, runs: new GroveRunService({ store: db, launcher: { ...launcher, groveRunStatus: vi.fn(async () => status) }, asking }), deletion: new GroveDeletionService({ store: db, workflows: { stop: terminate }, workspaces }), order: new GroveOrderService({ store: db.projects }), home: homeFor(db), models: modelsFor(db) }),
    });
    await harness.db.projects.saveTree(tree() as never);
    await harness.db.projects.saveBranch(branch as never);
    await harness.db.projects.saveLeaf(leafOf({ runId: 'g~1-leaf-1' }) as never);
    await harness.db.engine.appendTurnLog({ turnId: 'g~1', ownerId: TEST_USER.id, seq: 1, at: 'now', events: [
      { type: 'run.started', runId: 'g~1-leaf-1', parentRunId: 'g~1', agentId: 'grove-leaf', loopId: 'l', at: 'now' },
      { type: 'run.started', runId: 'g~1-leaf-1-executor-1', parentRunId: 'g~1-leaf-1', agentId: 'executor', loopId: 'l', at: 'now' },
      { type: 'notice', runId: 'g~1-leaf-1-executor-1', level: 'warn', callId: 'c1', tool: 'delete_project', message: 'executor wants to run delete_project on this run: {}', at: 'now' },
      { type: 'notice', runId: 'g~1-leaf-1-executor-1', level: 'warn', callId: 'c0', tool: 'run_command', message: 'allowed already, still running', at: 'now' },
    ] as never });

    const read = await axios.get(harness.url('/api/trees/t1/run'));
    await harness.close();

    expect(read.data).toEqual({ ...status, asking: [{ runId: 'g~1-leaf-1-executor-1', callId: 'c1', tool: 'delete_project', message: 'executor wants to run delete_project on this run: {}', agent: 'executor', leafId: leafOf().id }] });
    expect(asking).toHaveBeenCalledTimes(1);
  });

  it('refuses an empty tree and another owner\'s, and stops a running one', async () => {
    const harness = await mount();
    await harness.db.projects.saveTree(tree() as never);
    await harness.db.projects.saveTree(tree({ id: 't2', ownerId: 'someone-else' }) as never);

    const empty = await axios.post<{ error?: string }>(harness.url('/api/trees/t1/run'), undefined, { validateStatus: () => true });
    expect(empty.status).toBe(409);
    expect(empty.data.error).toMatch(/Nothing is planned/);
    expect((await axios.post(harness.url('/api/trees/t2/run'), undefined, { validateStatus: () => true })).status).toBe(404);
    expect(launcher.startGroveRun).not.toHaveBeenCalled();

    const idle = await axios.post<{ error?: string }>(harness.url('/api/trees/t1/run/stop'), undefined, { validateStatus: () => true });
    expect(idle.status).toBe(409);
    await harness.db.projects.saveBranch(branch as never);
    await harness.db.projects.saveLeaf(leafOf() as never);
    await axios.post(harness.url('/api/trees/t1/run'));
    await axios.post(harness.url('/api/trees/t1/run/stop'));
    expect(launcher.signalGroveRun).toHaveBeenCalledWith('t1', 'stopRun');
  });
});

describe('the models a tree works with', () => {
  it('lists them, keeps a choice for one agent, refuses one that is not yours, and never shows another owner\'s', async () => {
    const harness = await mount();
    await seedTreeTypes(harness.db.projects);
    await harness.db.projects.saveTree(tree() as never);
    await harness.db.projects.saveTree(tree({ id: 't2', ownerId: 'someone-else' }) as never);

    expect((await axios.get(harness.url('/api/trees/t1/models'))).data).toEqual({ rows: [{ agent: 'executor', name: 'Executor', own: { modelId: 'tabby' }, noMachine: true }] });
    const chosen = await axios.put<{ rows: { chosen?: unknown }[] }>(harness.url('/api/trees/t1/models'), { agent: 'executor', modelId: 'tabby' });
    expect(chosen.data.rows[0]?.chosen).toEqual({ modelId: 'tabby' });
    expect((await harness.db.projects.getTrees()).find((entry) => entry.id === 't1')?.models).toEqual({ executor: 'tabby' });

    const refused = await axios.put<{ error?: string }>(harness.url('/api/trees/t1/models'), { agent: 'executor', modelId: 'nope' }, { validateStatus: () => true });
    expect(refused.status).toBe(400);
    expect(refused.data.error).toBe('There is no model nope among yours');
    expect((await axios.get(harness.url('/api/trees/t2/models'), { validateStatus: () => true })).status).toBe(404);
  });
});

describe('making a tree', () => {
  it('gives a tree that produces a service its own project, and an artefact none', async () => {
    homeFails = false;
    const harness = await mount();
    await seedTreeTypes(harness.db.projects);
    const service = await axios.post<Tree>(harness.url('/api/trees'), { name: 'My Shop', type: 'odoo-addons', goal: 'sell things' });
    expect(service.status).toBe(201);
    expect(service.data.projectIds).toEqual([`project-${service.data.id}`]);
    expect((await harness.db.projects.getProjects()).map((project) => project.giteaRepo)).toEqual(['my-shop']);
    expect((await harness.db.projects.getTrees()).find((entry) => entry.id === service.data.id)?.projectIds).toEqual([`project-${service.data.id}`]);

    const paper = await axios.post<Tree>(harness.url('/api/trees'), { name: 'Which queue', type: 'research-paper', goal: 'compare queues' });
    expect(paper.status).toBe(201);
    expect(paper.data.projectIds).toEqual([]);
    expect(await harness.db.projects.getProjects()).toHaveLength(1);
    expect(changed, 'the owner\'s browsers are told about each new tree').toEqual([TEST_USER.id, TEST_USER.id]);
  });

  it('makes no tree when its project cannot be made, and says why', async () => {
    homeFails = true;
    const harness = await mount();
    await seedTreeTypes(harness.db.projects);
    const res = await axios.post<{ error?: string }>(harness.url('/api/trees'), { name: 'My Shop', type: 'odoo-addons', goal: 'sell things' }, { validateStatus: () => true });
    expect(res.status).toBe(502);
    expect(res.data.error).toBe('The tree could not be given its project, so it was not made: Gitea is down');
    expect(await harness.db.projects.getTrees()).toEqual([]);
    expect(changed).toEqual([]);
    homeFails = false;
  });

  it('gives a plan that produces an answer a project with no repository when it starts as one, or when its owner makes it one later', async () => {
    const harness = await mount();
    await seedTreeTypes(harness.db.projects);
    const started = await axios.post<Tree>(harness.url('/api/trees'), { name: 'Which queue', type: 'research-paper', asProject: true });
    expect([started.status, started.data.projectIds]).toEqual([201, [`project-${started.data.id}`]]);
    const alone = await axios.post<Tree>(harness.url('/api/trees'), { name: 'Which cache', type: 'research-paper' });
    expect(alone.data.projectIds).toEqual([]);
    const later = await axios.post<Tree>(harness.url(`/api/trees/${alone.data.id}/project`), {});
    expect([later.status, later.data.projectIds]).toEqual([200, [`project-${alone.data.id}`]]);
    expect((await harness.db.projects.getProjects()).map((project) => [project.name, project.giteaRepo || undefined, project.ownerId]).sort()).toEqual([['Which cache', undefined, TEST_USER.id], ['Which queue', undefined, TEST_USER.id]]);
    expect((await harness.db.projects.getTrees()).find((entry) => entry.id === alone.data.id)?.projectIds).toEqual([`project-${alone.data.id}`]);
    const again = await axios.post<{ error: string }>(harness.url(`/api/trees/${alone.data.id}/project`), {}, { validateStatus: () => true });
    expect([again.status, again.data.error]).toEqual([409, 'Which cache is already a project.']);
  });
});


describe('a tree\'s workspace file', () => {
  const mountWithFile = async () => {
    const repo: Record<string, string> = {};
    const builds: string[] = [];
    h = await mountRouter({
      prefix: '/api/trees',
      router: (db) => {
        const files = new WorkspaceFileService({
          trees: () => db.projects.getTrees(),
          repoOf: async (treeId) => ({ repo: `tree-${treeId}` }),
          read: async (_ownerId, name, path) => repo[`${name}/${path}`],
          write: async (_ownerId, name, path, content) => { repo[`${name}/${path}`] = content; return { changed: true, commit: 'abcdef0123456789' }; },
          branch: 'main',
        });
        const workspaceFile = new TreeWorkspaceService({
          trees: () => db.projects.getTrees(),
          files,
          compose: async (_ownerId, _treeId, file) => ({ plan: { base: 'ubi', installs: [], provides: [], fingerprint: 'f', lines: (file.packages?.pip ?? []).map((name) => ({ install: { via: 'pip' as const, packages: [name] }, from: 'project' })) }, env: [] }),
          published: async () => undefined,
          builds: async () => [],
          startBuild: async (_ownerId, treeId, commit) => { builds.push(`${treeId}@${commit}`); return { started: true, runId: `workspace-build-${treeId}-${commit.slice(0, 12)}` }; },
        });
        return treesRouter({ db, workspaces, runs: new GroveRunService({ store: db, launcher }), deletion: new GroveDeletionService({ store: db, workflows: { stop: terminate }, workspaces }), order: new GroveOrderService({ store: db.projects }), home: homeFor(db), models: modelsFor(db), workspaceFile });
      },
    });
    return { harness: h!, repo, builds };
  };

  it('reads it, saves it to main and starts the build, as the owner only', async () => {
    const { harness, repo, builds } = await mountWithFile();
    await harness.db.projects.saveTree(tree() as never);
    await harness.db.projects.saveTree(tree({ id: 't9', ownerId: 'someone-else' }) as never);

    expect((await axios.get(harness.url('/api/trees/t1/workspace-file'))).data).toMatchObject({ path: '.koala/workspace.json', file: {}, pending: [], builds: [] });
    await expect(axios.get(harness.url('/api/trees/t9/workspace-file'))).rejects.toMatchObject({ response: { status: 404 } });

    const saved = await axios.put(harness.url('/api/trees/t1/workspace-file'), { file: { packages: { pip: ['cowsay'] } } });
    expect(saved.data).toMatchObject({ committed: true, build: { started: true }, composed: { lines: [{ what: 'pip cowsay', from: 'project' }] } });
    expect(JSON.parse(repo['tree-t1/.koala/workspace.json']!)).toEqual({ packages: { pip: ['cowsay'] } });
    expect(builds).toEqual(['t1@abcdef0123456789']);

    await expect(axios.put(harness.url('/api/trees/t1/workspace-file'), { file: { env: [{ name: 'DB_PASSWORD', value: 'x' }] } })).rejects.toMatchObject({ response: { status: 400, data: { error: containing('looks like a secret') } } });
    await expect(axios.put(harness.url('/api/trees/t9/workspace-file'), { file: {} })).rejects.toMatchObject({ response: { status: 404 } });
  });
});

describe('making a tree of a type with versions', () => {
  it('makes it in the default version unless one it offers is asked for, and refuses one it does not offer', async () => {
    const harness = await mount();
    await seedTreeTypes(harness.db.projects);
    const make = (body: Record<string, unknown>) => axios.post<{ version?: string; error?: string }>(harness.url('/api/trees'), { name: 'Shop', type: 'odoo-addons', ...body }, { validateStatus: () => true });

    const fresh = await make({});
    expect(fresh.status).toBe(201);
    expect(fresh.data.version).toBe('20');
    expect((await make({ version: '18' })).data.version).toBe('18');

    const refused = await make({ version: '19' });
    expect(refused.status).toBe(400);
    expect(refused.data.error).toBe('Odoo 19 is not offered; choose 20 or 18.');
    expect((await make({ type: 'api-service', version: '20' })).status).toBe(400);
    expect((await harness.db.projects.getTrees()).map((made) => made.version).sort()).toEqual(['18', '20']);
  });
});
