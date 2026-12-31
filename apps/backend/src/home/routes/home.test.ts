import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { COLLABORATOR_REACHES } from '../../projects/lib/collaborator-reaches.js';
import { DesignService } from '../../projects/services/DesignService.js';
import { TalkService } from '../../projects/services/TalkService.js';
import { userRoom } from '../../engine-host/temporal/stream-worker.js';
import { HOME_CHANGED, type AttentionRead, type HomeView } from '../lib/needs-you.js';
import { quietAttention as quiet } from '../testing/quiet.js';
import { wireHome } from '../wiring/home.js';

const OWNER: HarnessUser = { id: 'dana', email: 'dana@example.com' };
const COLLABORATOR: HarnessUser = { id: 'sam', email: 'sam@example.com', collaboratesOn: ['p1'] };
const INSTANCE = { role: 'instance', instanceOwnerId: OWNER.id } as const;

async function koala(attention: () => Promise<AttentionRead> = async () => quiet) {
  const db = memoryDatabase();
  await db.accounts.saveUser({ id: OWNER.id, email: OWNER.email, emailVerified: true, twoFactorEnabled: false, createdAt: 't' } as never);
  const heard: Array<{ room: string; event: string; said: unknown }> = [];
  const io = { to: (room: string) => ({ emit: (event: string, said: unknown) => heard.push({ room, event, said }) }) };
  const asked: string[] = [];
  const routes = await routesInProcess({
    prefix: '/api',
    db,
    user: OWNER,
    claims: INSTANCE,
    router: () => {
      const api = Router();
      api.use(projectsOnly(COLLABORATOR_REACHES, OWNER.id));
      wireHome({ tenant: { use: (path, router) => api.use(path.replace(/^\/api/, ''), router) }, db, io, attention: { overview: async (viewer) => { asked.push(viewer.id); return attention(); } }, talk: new TalkService({ db }), designs: new DesignService({ db, book: { pagesOf: async () => [], change: async () => { throw new Error('Home changes no design'); } }, notices: { postTo: async () => [] }, changed: () => undefined }) });
      return api;
    },
  });
  return { db, routes, heard, asked };
}

const seed = async (db: ReturnType<typeof memoryDatabase>) => {
  await db.infrastructure.savePendingApproval({ id: 'a1', ownerId: OWNER.id, leafId: 'l1', command: 'npm ci', status: 'pending', createdAt: '2026-12-28T10:01:00Z' });
  await db.infrastructure.savePendingApproval({ id: 'a2', ownerId: 'someone-else', leafId: 'l9', command: 'theirs', status: 'pending', createdAt: '2026-12-28T10:00:00Z' });
  await db.projects.saveTree({ id: 't1', ownerId: OWNER.id, name: 'Shop ERP', type: 'software', createdAt: 'then', updatedAt: 'then' } as never);
  await db.projects.saveBranch({ id: 'b1', ownerId: OWNER.id, treeId: 't1', title: 'Invoices', createdAt: 'then', updatedAt: 'then' });
  await db.projects.saveLeaf({ id: 'l1', ownerId: OWNER.id, branchId: 'b1', title: 'Invoice footer', status: 'claimed', claim: { evidence: 'ran it', at: '2026-12-28T09:00:00Z' }, review: { verdict: 'concern', at: '2026-12-28T09:05:00Z' }, createdAt: 'then', updatedAt: 'then' });
  await db.projects.saveProject({ id: 'p1', ownerId: OWNER.id, name: 'Shop', roles: [] } as never);
  await db.releases.saveOdooRelease({ id: 'r1', ownerId: OWNER.id, projectId: 'p1', pipelineRunId: 'run', commit: 'abcdef123456', image: 'i', state: 'preview', startedAt: 'then', updatedAt: '2026-12-28T08:00:00Z' });
};

describe('GET /api/home', () => {
  it('answers the owner what needs them from every source, as the owner, with where each line leads', async () => {
    const { db, routes, asked } = await koala();
    await seed(db);
    const answer = await routes.get<HomeView>('/api/home');
    expect(answer.status).toBe(200);
    expect(asked).toEqual([OWNER.id]);
    expect(answer.data.needsYou.count).toBe(3);
    expect(answer.data.needsYou.unread).toEqual([]);
    expect(answer.data.needsYou.lines).toEqual([
      { id: 'approval:a1', kind: 'approval', approval: { id: 'a1', leafId: 'l1', command: 'npm ci', createdAt: '2026-12-28T10:01:00Z' } },
      { id: 'review:l1', kind: 'review', story: { leafId: 'l1', title: 'Invoice footer', branchId: 'b1', treeId: 't1', plan: 'Shop ERP', claimedAt: '2026-12-28T09:00:00Z' }, opens: { kind: 'story', treeId: 't1', branchId: 'b1', leafId: 'l1' } },
      { id: 'release:r1', kind: 'release', release: { id: 'r1', projectId: 'p1', project: 'Shop', commit: 'abcdef123456', since: '2026-12-28T08:00:00Z' }, opens: { kind: 'project', id: 'p1', tab: 'releases' } },
    ]);
  });

  it('has a line for a message that names the owner until they have read it', async () => {
    const { db, routes } = await koala();
    await db.projects.saveProject({ id: 'p1', ownerId: OWNER.id, name: 'Shop', roles: [] } as never);
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: OWNER.id, title: 'Shop', kind: 'channel', projectId: 'p1', messages: [{ id: 'm1', role: 'user', author: { kind: 'person', id: 'sam' }, content: '@dana can you look?', at: '2026-12-28T10:00:00Z' }], createdAt: 't', updatedAt: 't' });
    const lines = async () => (await routes.get<HomeView>('/api/home')).data.needsYou.lines;
    expect(await lines()).toMatchObject([{ id: 'named:channel-p1:m1', kind: 'named', message: { said: '@dana can you look?', project: 'Shop' }, opens: { kind: 'room', projectId: 'p1', room: 'general' } }]);
    await db.engine.markRoomRead({ personId: OWNER.id, conversationId: 'channel-p1', through: 1, at: 'now' });
    expect(await lines()).toEqual([]);
  });

  it('has a line for a design until someone on its project approves it', async () => {
    const { db, routes } = await koala();
    await db.projects.saveProject({ id: 'p1', ownerId: OWNER.id, name: 'Shop', roles: [] } as never);
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: OWNER.id, title: 'Shop', kind: 'channel', projectId: 'p1', messages: [], createdAt: 't', updatedAt: 't' });
    await db.projects.saveDesign({ id: 'd1', ownerId: OWNER.id, projectId: 'p1', conversationId: 'channel-p1', title: 'Portal', options: [], createdAt: 't', updatedAt: 't' });
    const lines = async () => (await routes.get<HomeView>('/api/home')).data.needsYou.lines;
    expect(await lines()).toEqual([{ id: 'design:d1', kind: 'design', design: { designId: 'd1', title: 'Portal', projectId: 'p1', project: 'Shop', room: 'general', roomTitle: '# general', since: 't' }, opens: { kind: 'room', projectId: 'p1', room: 'general' } }]);
    await db.projects.setDesignApproval(OWNER.id, 'd1', { optionId: 'o1', version: 1, by: 'sam', at: 't' });
    expect(await lines()).toEqual([]);
  });

  it('refuses someone who is only on a project, saying Home is the owner\'s, and reads nothing for them', async () => {
    const { db, routes, asked } = await koala();
    await seed(db);
    const answer = await routes.get('/api/home', { user: COLLABORATOR });
    expect(answer.status).toBe(403);
    expect(answer.data).toEqual({ error: 'Only the owner of this Koala uses it beyond the projects they share.' });
    expect(asked).toEqual([]);
  });

  it('refuses a request with no session', async () => {
    const { routes } = await koala();
    expect((await routes.get('/api/home', { user: null })).status).toBe(401);
  });

  it('names the source that failed in its answer instead of failing or answering nothing', async () => {
    const { db, routes } = await koala(async () => { throw new Error('the clusters did not answer'); });
    await seed(db);
    const answer = await routes.get<HomeView>('/api/home');
    expect(answer.status).toBe(200);
    expect(answer.data.needsYou.unread).toEqual([{ what: 'what is broken or failed', why: 'the clusters did not answer' }]);
    expect(answer.data.needsYou.count).toBe(3);
  });

  it('tells the owner\'s open pages, and nobody else, when a later read finds the count moved', async () => {
    const { db, routes, heard } = await koala();
    await seed(db);
    await routes.get('/api/home');
    expect(heard).toEqual([]);
    await db.infrastructure.savePendingApproval({ id: 'a1', ownerId: OWNER.id, leafId: 'l1', command: 'npm ci', status: 'approved', createdAt: '2026-12-28T10:01:00Z', decidedAt: 'now' });
    await routes.get('/api/home');
    expect(heard).toEqual([{ room: userRoom(OWNER.id), event: HOME_CHANGED, said: { count: 2 } }]);
  });
});
