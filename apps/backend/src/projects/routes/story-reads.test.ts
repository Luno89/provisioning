import { Router } from 'express';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GroupDefinition, HostOperation, PlacedNode, Procedure } from '@koala/agent-engine/procedure';
import { DocumentService } from '../../engine/services/DocumentService.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { COLLABORATOR_REACHES } from '../lib/collaborator-reaches.js';
import { StoryReads } from '../services/StoryReads.js';
import { collaboratorOn } from '../testing/collaborator.js';
import { storyReadsRouter } from './story-reads.js';

const ANN: HarnessUser = { id: 'ann', email: 'ann@example.com' };
const BO = collaboratorOn('p1');
const TURN = 'grove-run-shop~a1';
const OTHER_TURN = 'grove-run-blog~b2';
const COMMIT = 'c'.repeat(40);

const node = (id: string, kind: string, settings: Record<string, unknown>, over: Partial<PlacedNode> = {}): PlacedNode => ({ id, kind, settings, position: { x: 0, y: 0 }, ...over });
const procedureOf = (id: string, nodes: PlacedNode[]): Procedure => ({ schema: 2, id, version: '4', name: id, describe: `${id} it`, budget: {}, start: nodes[0]!.id, nodes, wires: [], flow: [], groups: [] });
const operation = (name: string): HostOperation => ({ name, title: name, group: 'g', describe: name, inputs: [], outputs: [], exits: [], settings: { type: 'object', properties: {} }, summary: name, idempotent: true });
const group = (id: string): GroupDefinition => ({ id, title: id, describe: id, inputs: [], outputs: [], exits: [], start: 'one', nodes: [node('one', 'host-op', { operation: 'files.open' })], wires: [], flow: [] });

const WROTE = procedureOf('do-one-task', [node('say', 'text', { text: 'ann\'s own prompt' }), node('mail', 'host-op', { operation: 'mail.send', to: 'ann@example.com' }), node('part', 'group', {}, { group: 'opening' })]);
const started = (runId: string, over: Record<string, unknown> = {}) => [{ ticket: { runId, ownerId: 'ann' }, procedure: WROTE, inputs: { secret: 'an input' }, ...over }];

let app: InProcessRoutes;
let db: ReturnType<typeof memoryDatabase>;
let runs: Record<string, unknown[]>;
let builds: string[];
let files: Record<string, string>;

const as = (user: HarnessUser): InProcessRoutes => {
  app.setUser(user);
  return app;
};

beforeEach(async () => {
  db = memoryDatabase();
  builds = [];
  files = { [`${COMMIT}:docs/answer.md`]: '# The answer', [`${COMMIT}:.env`]: 'KEY=1', 'main:docs/answer.md': '# Later' };
  runs = {
    'grove-run-shop': started(TURN),
    [`${TURN}-executor-1`]: started(`${TURN}-executor-1`),
    [`${OTHER_TURN}-executor-1`]: started(`${OTHER_TURN}-executor-1`),
  };
  for (const id of ['p1', 'p2']) await db.projects.saveProject({ id, name: id, ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' });
  await db.projects.saveTreeType({ id: 'api-service', ownerId: 'ann', label: 'An API', agent: 'grower' } as never);
  await db.projects.saveTree({ id: 'shop', ownerId: 'ann', name: 'shop', type: 'api-service', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
  await db.projects.saveTree({ id: 'blog', ownerId: 'ann', name: 'blog', type: 'api-service', projectIds: ['p2'], createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'checkout', ownerId: 'ann', treeId: 'shop', title: 'checkout', createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'posts', ownerId: 'ann', treeId: 'blog', title: 'posts', createdAt: 't', updatedAt: 't' });
  const claim = { evidence: 'wrote it', commit: COMMIT, files: ['docs/answer.md'], at: 't' };
  await db.projects.saveLeaf({ id: 'pay', ownerId: 'ann', branchId: 'checkout', title: 'pay', status: 'succeeded', claim, createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'write', ownerId: 'ann', branchId: 'posts', title: 'write', status: 'succeeded', claim, createdAt: 't', updatedAt: 't' });
  await db.engine.saveRunEnded({ runId: `${TURN}-executor-1`, ownerId: 'ann', agentSlug: 'executor', ended: { how: 'finished', at: 't' }, handover: { note: 'it works' } } as never);
  await db.engine.saveRunEnded({ runId: `${OTHER_TURN}-executor-1`, ownerId: 'ann', ended: { how: 'finished', at: 't' } } as never);
  const reads = new StoryReads({
    startedWith: async (workflowId) => runs[workflowId],
    vocabulary: async () => [{ operations: [operation('files.open'), operation('mail.send'), operation('ann.private')], groups: [group('opening'), group('ann-other')] }],
    endings: (ownerId, ids) => db.engine.getRunEndings(ownerId, ids),
    documents: new DocumentService({
      owns: async (ownerId, kind, id) => kind === 'tree' && (await db.projects.getTrees()).some((tree) => tree.id === id && tree.ownerId === ownerId),
      read: async (owner, repo, path, ref) => (files[`${ref}:${path}`] === undefined ? null : { owner, repo, content: files[`${ref}:${path}`]! }),
    }),
    treeTypes: (ownerId) => db.projects.getTreeTypes(ownerId),
    registry: {
      agent: async (_ownerId, slug) => (slug === 'grower' ? { slug, name: 'Grower', procedure: 'ann-grows', persona: 'ann\'s persona' } as never : undefined),
      procedure: async (_ownerId, id) => (id === 'ann-grows' ? { ...procedureOf(id, [node('say', 'text', {})]), name: 'Ann grows' } as never : undefined),
    },
  });
  app = await routesInProcess({
    prefix: '/api', db, user: BO, claims: { role: 'instance', instanceOwnerId: 'ann' },
    router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use(storyReadsRouter({ db: db.projects, reads, aboutBuilds: async (turnId) => builds.includes(turnId) })),
  });
});

const drawingAt = (turn: string, run: string) => `/api/turns/${turn}/runs/${run}/procedure`;

describe('the procedure a project\'s story ran, for whoever is on the project', () => {
  it('draws the run\'s own copy whole for its owner, with only the operations and groups it uses', async () => {
    const { status, data } = await as(ANN).get(drawingAt(TURN, `${TURN}-executor-1`));
    expect(status).toBe(200);
    const drawing = data as { procedure: Procedure; operations: HostOperation[]; groups: GroupDefinition[]; withheld: boolean };
    expect(drawing.procedure).toEqual(WROTE);
    expect(drawing.operations.map((one) => one.name)).toEqual(['files.open', 'mail.send']);
    expect(drawing.groups.map((one) => one.id)).toEqual(['opening']);
    expect(drawing.withheld).toBe(false);
    expect(JSON.stringify(data)).not.toContain('an input');
  });

  it('shows a collaborator its steps and where they lead, and nothing the owner wrote in them', async () => {
    const { status, data } = await as(BO).get(drawingAt(TURN, `${TURN}-executor-1`));
    expect(status).toBe(200);
    expect((data as { procedure: Procedure }).procedure.nodes.map((one) => one.id)).toEqual(['say', 'mail', 'part']);
    expect((data as { withheld: boolean }).withheld).toBe(true);
    expect(JSON.stringify(data)).not.toMatch(/own prompt|ann@example|ann\.private|ann-other|an input/);
  });

  it('draws the plan\'s own run under the name its workflow keeps, and only while that is the run Temporal has', async () => {
    expect(await as(BO).get(drawingAt(TURN, TURN))).toMatchObject({ status: 200 });
    expect(await as(BO).get(drawingAt('grove-run-shop~old', 'grove-run-shop~old'))).toMatchObject({ status: 404, data: { error: 'Koala no longer keeps the steps this run worked by.' } });
  });

  it('has nothing for a run of another project, asked for by its own turn or by theirs', async () => {
    expect(await as(BO).get(drawingAt(OTHER_TURN, `${OTHER_TURN}-executor-1`))).toMatchObject({ status: 404 });
    expect(await as(BO).get(drawingAt(TURN, `${OTHER_TURN}-executor-1`))).toMatchObject({ status: 404, data: { error: 'This work has no such run.' } });
    expect(await as(BO).get(drawingAt('run-of-anns-chat', 'run-of-anns-chat'))).toMatchObject({ status: 404 });
  });

  it('has nothing for a run whose plan was deleted, nor for one that was started for someone else', async () => {
    runs['grove-run-gone'] = started('grove-run-gone~c3');
    expect(await as(BO).get(drawingAt('grove-run-gone~c3', 'grove-run-gone~c3'))).toMatchObject({ status: 404 });
    runs[`${TURN}-executor-1`] = started(`${TURN}-executor-1`, { ticket: { runId: `${TURN}-executor-1`, ownerId: 'cy' } });
    expect(await as(BO).get(drawingAt(TURN, `${TURN}-executor-1`))).toMatchObject({ status: 404 });
  });

  it('is only read: nothing under it can be written, and the owner\'s procedures and agents stay refused', async () => {
    const refused = { status: 403, data: { error: 'Only the owner of this Koala uses it beyond the projects they share.' } };
    expect(await as(BO).put(drawingAt(TURN, `${TURN}-executor-1`), { procedure: WROTE })).toMatchObject(refused);
    expect(await as(BO).post(drawingAt(TURN, `${TURN}-executor-1`), {})).toMatchObject(refused);
    for (const path of ['/api/procedures', '/api/procedures/do-one-task', '/api/agents', '/api/engine/extensions', '/api/documents/tree-shop?path=docs/answer.md']) expect(await as(BO).get(path)).toMatchObject(refused);
  });
});

describe('how the runs of a project\'s work ended', () => {
  const endings = async (user: HarnessUser, turn: string, ids: string) => as(user).get(`/api/turns/${turn}/endings?ids=${ids}`);

  it('is read by whoever is on the project, of that work\'s runs alone, without whose they are', async () => {
    const { status, data } = await endings(BO, TURN, `${TURN}-executor-1,${OTHER_TURN}-executor-1`);
    expect(status).toBe(200);
    expect(data).toEqual({ endings: [{ runId: `${TURN}-executor-1`, agentSlug: 'executor', ended: { how: 'finished', at: 't' }, handover: { note: 'it works' } }] });
    expect((await endings(ANN, TURN, `${TURN}-executor-1`)).data).toEqual(data);
  });

  it('is read of a run no plan started, by the story that names it alone', async () => {
    await db.projects.saveLeaf({ id: 'pay', ownerId: 'ann', branchId: 'checkout', title: 'pay', status: 'failed', runId: 'run-123', createdAt: 't', updatedAt: 't' });
    for (const runId of ['run-123', 'run-456']) await db.engine.saveRunEnded({ runId, ownerId: 'ann', ended: { how: 'finished', at: 't' } } as never);
    expect(await endings(BO, 'run-123', 'run-123,run-456')).toEqual(expect.objectContaining({ status: 200, data: { endings: [{ runId: 'run-123', ended: { how: 'finished', at: 't' } }] } }));
    expect(await endings(BO, 'run-456', 'run-456')).toMatchObject({ status: 404 });
    expect(await endings(BO, 'run', 'run-123')).toMatchObject({ status: 404 });
  });

  it('is not there for another project\'s work, and is refused where the work is a build the person\'s role may not read', async () => {
    expect(await endings(BO, OTHER_TURN, `${OTHER_TURN}-executor-1`)).toMatchObject({ status: 404 });
    builds.push(TURN);
    const narrow = collaboratorOn({ project: 'p1', minus: ['see-builds'] });
    expect(await endings(narrow, TURN, `${TURN}-executor-1`)).toMatchObject({ status: 403 });
    expect(await as(narrow).get(drawingAt(TURN, `${TURN}-executor-1`))).toMatchObject({ status: 403 });
    expect(await endings(BO, TURN, `${TURN}-executor-1`)).toMatchObject({ status: 200 });
  });
});

describe('a document a story wrote', () => {
  const document = (user: HarnessUser, leaf: string, path: string) => as(user).get(`/api/leaves/${leaf}/document?path=${encodeURIComponent(path)}`);

  it('opens as it was when the story finished, for whoever is on the project', async () => {
    for (const user of [BO, ANN]) expect(await document(user, 'pay', 'docs/answer.md')).toMatchObject({ status: 200, data: { content: '# The answer', ref: COMMIT, path: 'docs/answer.md' } });
  });

  it('is no way to a file the story did not write, nor to another project\'s story', async () => {
    expect(await document(BO, 'pay', '.env')).toMatchObject({ status: 404, data: { error: 'This story wrote no .env.' } });
    expect(await document(BO, 'write', 'docs/answer.md')).toMatchObject({ status: 404 });
    expect(await document(BO, 'nowhere', 'docs/answer.md')).toMatchObject({ status: 404 });
  });
});

describe('what works a project\'s plan', () => {
  it('names the kind, the agent and its procedure to whoever is on the project, and nothing of what they hold', async () => {
    const { status, data } = await as(BO).get('/api/trees/shop/worked-by');
    expect(status).toBe(200);
    expect(data).toEqual({ kind: 'An API', agent: { slug: 'grower', name: 'Grower' }, procedure: { id: 'ann-grows', name: 'Ann grows' } });
    expect((await as(ANN).get('/api/trees/shop/worked-by')).data).toEqual(data);
  });

  it('is not there for another project\'s plan', async () => {
    expect(await as(BO).get('/api/trees/blog/worked-by')).toMatchObject({ status: 404, data: { error: 'There is no such plan.' } });
    expect(await as(ANN).get('/api/trees/nowhere/worked-by')).toMatchObject({ status: 404 });
  });

  it('says which agent is missing when the kind names one the owner no longer has', async () => {
    await db.projects.saveTreeType({ id: 'api-service', ownerId: 'ann', label: 'An API', agent: 'retired' } as never);
    expect((await as(BO).get('/api/trees/shop/worked-by')).data).toEqual({ kind: 'An API', agent: { slug: 'retired' } });
  });
});
