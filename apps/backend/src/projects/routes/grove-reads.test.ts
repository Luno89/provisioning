import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { TreeWorkspaces } from '../../engine-host/sandboxes/tree-workspaces.js';
import type { TreeModelsService } from '../../models/index.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { projectsOnly } from '../../platform/middleware/projects-only.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import { COLLABORATOR_REACHES } from '../lib/collaborator-reaches.js';
import type { GroveDeletionService } from '../services/GroveDeletionService.js';
import type { GroveOrderService } from '../services/GroveOrderService.js';
import type { GroveRunService } from '../services/GroveRunService.js';
import type { TreeHomeService } from '../services/TreeHomeService.js';
import { collaboratorOn } from '../testing/collaborator.js';
import { branchesRouter } from './branches.js';
import { leavesRouter } from './leaves.js';
import { treesRouter } from './trees.js';

async function annsKoala(on: Parameters<typeof collaboratorOn>[0] = 'p1') {
  const db = memoryDatabase();
  for (const id of ['p1', 'p2']) await db.projects.saveProject({ id, name: id, ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' });
  await db.projects.saveTree({ id: 'shop', ownerId: 'ann', name: 'shop', type: 'api-service', projectIds: ['p1'], createdAt: 't', updatedAt: '2026-02-01' });
  await db.projects.saveTree({ id: 'blog', ownerId: 'ann', name: 'blog', type: 'api-service', projectIds: ['p2'], createdAt: 't', updatedAt: '2026-01-01' });
  await db.projects.saveBranch({ id: 'checkout', ownerId: 'ann', treeId: 'shop', title: 'checkout', createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'posts', ownerId: 'ann', treeId: 'blog', title: 'posts', createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'pay', ownerId: 'ann', branchId: 'checkout', title: 'pay', status: 'pending', createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'write', ownerId: 'ann', branchId: 'posts', title: 'write', status: 'pending', createdAt: 't', updatedAt: 't' });
  const runs = mock<GroveRunService>();
  const deletion = mock<GroveDeletionService>();
  const order = mock<GroveOrderService>();
  const routes = await routesInProcess({
    prefix: '/api', db, user: collaboratorOn(on), claims: { role: 'instance', instanceOwnerId: 'ann' },
    router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann'))
      .use('/trees', treesRouter({ db, workspaces: mock<Pick<TreeWorkspaces, 'state' | 'release'>>(), runs, deletion, order, home: mock<Pick<TreeHomeService, 'home'>>(), models: mock<Pick<TreeModelsService, 'view' | 'set'>>() }))
      .use('/branches', branchesRouter({ db: db.projects, deletion, order }))
      .use('/leaves', leavesRouter({ db: db.projects, runs, deletion })),
  });
  return { routes, runs, deletion, order };
}

const idsOf = (data: unknown) => (data as { id: string }[]).map((entry) => entry.id);

describe('the owner\'s board, for someone the owner put on one project', () => {
  it('shows the trees of that project with their branches and leaves, and none of the owner\'s others', async () => {
    const { routes } = await annsKoala();
    expect(idsOf((await routes.get('/api/trees')).data)).toEqual(['shop']);
    expect(idsOf((await routes.get('/api/branches')).data)).toEqual(['checkout']);
    expect(idsOf((await routes.get('/api/leaves')).data)).toEqual(['pay']);
  });

  it('works the board of their project for them while their role holds work, as the owner\'s, and removes nothing', async () => {
    const { routes, runs, deletion, order } = await annsKoala();
    runs.run.mockResolvedValue({ ok: true, value: { started: true } } as never);
    runs.stop.mockResolvedValue({ ok: true, value: { state: 'stopping' } } as never);
    runs.retryLeaf.mockResolvedValue({ ok: true, value: { id: 'pay' } } as never);
    runs.cancelLeaf.mockResolvedValue({ ok: true, value: { id: 'pay' } } as never);
    order.orderFeatures.mockResolvedValue({ ok: true, value: ['checkout'] } as never);
    order.orderStories.mockResolvedValue({ ok: true, value: ['pay'] } as never);
    expect(await routes.post('/api/trees/shop/run', {})).toMatchObject({ status: 202 });
    expect(await routes.post('/api/trees/shop/run/stop', {})).toMatchObject({ status: 202 });
    expect(await routes.put('/api/trees/shop/order', { branchIds: ['checkout'] })).toMatchObject({ status: 200 });
    expect(await routes.put('/api/branches/checkout/order', { leafIds: ['pay'] })).toMatchObject({ status: 200 });
    expect(await routes.post('/api/leaves/pay/retry', {})).toMatchObject({ status: 200 });
    expect(await routes.post('/api/leaves/pay/cancel', {})).toMatchObject({ status: 200 });
    expect(runs.run).toHaveBeenCalledWith('ann', 'shop');
    expect(runs.stop).toHaveBeenCalledWith('ann', 'shop');
    expect(order.orderFeatures).toHaveBeenCalledWith('ann', 'shop', ['checkout']);
    expect(order.orderStories).toHaveBeenCalledWith('ann', 'checkout', ['pay']);
    expect(runs.retryLeaf).toHaveBeenCalledWith('ann', expect.objectContaining({ id: 'pay' }));
    expect(runs.cancelLeaf).toHaveBeenCalledWith('ann', expect.objectContaining({ id: 'pay' }));
    const refused = { status: 403, data: { error: 'Only the owner of this Koala uses it beyond the projects they share.' } };
    expect(await routes.delete('/api/branches/checkout')).toMatchObject(refused);
    expect(deletion.deleteBranch).not.toHaveBeenCalled();
  });

  it('shows whether their project\'s tree is being worked, whatever their role, and nothing of another project\'s', async () => {
    const { routes, runs } = await annsKoala({ project: 'p1', minus: ['work'] });
    runs.status.mockResolvedValue({ ok: true, value: { state: 'none' } } as never);
    expect(await routes.get('/api/trees/shop/run')).toMatchObject({ status: 200, data: { state: 'none' } });
    expect(runs.status).toHaveBeenCalledWith('ann', 'shop');
    expect(await routes.get('/api/trees/blog/run')).toMatchObject({ status: 404, data: { error: 'Tree not found' } });
    expect(runs.status).toHaveBeenCalledTimes(1);
  });

  it('works nothing on another project\'s board, and says why once their role no longer holds work', async () => {
    const { routes, runs } = await annsKoala();
    expect(await routes.post('/api/trees/blog/run', {})).toMatchObject({ status: 404, data: { error: 'Tree not found' } });
    expect(await routes.post('/api/leaves/write/retry', {})).toMatchObject({ status: 404, data: { error: 'Leaf not found' } });
    const narrowed = await annsKoala({ project: 'p1', minus: ['work'] });
    const why = { status: 403, data: { error: 'Your role on this project does not let you work on its board and plans.' } };
    expect(await narrowed.routes.post('/api/trees/shop/run', {})).toMatchObject(why);
    expect(await narrowed.routes.put('/api/branches/checkout/order', { leafIds: ['pay'] })).toMatchObject(why);
    expect(await narrowed.routes.post('/api/leaves/pay/retry', {})).toMatchObject(why);
    expect(runs.run).not.toHaveBeenCalled();
    expect(narrowed.runs.run).not.toHaveBeenCalled();
    expect(narrowed.runs.retryLeaf).not.toHaveBeenCalled();
  });
});
