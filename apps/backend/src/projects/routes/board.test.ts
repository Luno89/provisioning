import { beforeEach, describe, expect, it } from 'vitest';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { projectReachIn } from '../lib/project-reach.js';
import { GroveItemService } from '../services/GroveItemService.js';
import { ANN, annsKoala, BO, CY, LEE, type AnnsKoala } from '../testing/talk-world.js';
import { boardRouter } from './board.js';

let db: AnnsKoala['db'];
let app: AnnsKoala['app'];
let told: string[];

const NO_WORK = 'Your role on this project does not let you work on its board and plans.';

const as = (user: HarnessUser) => {
  app.setUser(user);
  return app;
};
const answered = async (sent: Promise<{ status: number; data: unknown }>) => {
  const { status, data } = await sent;
  return { status, data };
};
const pointsOf = async (id: string) => (await db.projects.getLeaves()).find((leaf) => leaf.id === id)?.points;

beforeEach(async () => {
  told = [];
  let made = 0;
  ({ db, app } = await annsKoala((held, reached) => reached.use('/', boardRouter({
    db: held.projects,
    items: new GroveItemService({ store: held.projects, newId: () => `made-${++made}`, now: () => 'stamped' }),
    projectReach: projectReachIn(held.projects),
    changed: (ownerId) => { told.push(ownerId); },
  }))));
  await db.projects.saveTree({ id: 't2', ownerId: 'ann', name: 'Garden', type: 'software', projectIds: ['p2'], createdAt: 't', updatedAt: 't' });
  await db.projects.saveBranch({ id: 'b1', ownerId: 'ann', treeId: 't1', title: 'Invoices', createdAt: 't', updatedAt: 't' });
  await db.projects.saveLeaf({ id: 'l1', ownerId: 'ann', branchId: 'b1', title: 'Footer', status: 'running', runId: 'run-1', createdAt: 't', updatedAt: 't' });
  await db.projects.saveProjectInfo({ id: 'p1', usesPoints: true });
});

describe('making an epic by hand', () => {
  it('adds it to the project\'s plan as the owner\'s, for the owner and for whoever works the board, and tells the pages that are open', async () => {
    expect(await answered(as(BO).post('/api/trees/t1/epics', { title: '  Branding ' }))).toEqual({ status: 201, data: { id: 'made-1', ownerId: 'ann', treeId: 't1', title: 'Branding', createdAt: 'stamped', updatedAt: 'stamped' } });
    expect((await as(ANN).post('/api/trees/t1/epics', { title: 'Reports' })).status).toBe(201);
    expect((await db.projects.getBranches()).map((branch) => branch.title)).toEqual(['Invoices', 'Branding', 'Reports']);
    expect(told).toEqual(['ann', 'ann']);
  });

  it('refuses one with no name or a name too long, someone whose role does not work the board, and hides another project\'s plan', async () => {
    expect(await answered(as(BO).post('/api/trees/t1/epics', { title: ' ' }))).toEqual({ status: 400, data: { error: 'Give the epic a name.' } });
    expect(await answered(as(BO).post('/api/trees/t1/epics', { title: 'x'.repeat(201) }))).toEqual({ status: 400, data: { error: 'A name has at most 200 characters.' } });
    expect(await answered(as(LEE).post('/api/trees/t1/epics', { title: 'Mine' }))).toEqual({ status: 403, data: { error: NO_WORK } });
    expect(await answered(as(CY).post('/api/trees/t1/epics', { title: 'Mine' }))).toEqual({ status: 404, data: { error: 'There is no such plan.' } });
    expect((await as(ANN).post('/api/trees/nope/epics', { title: 'Mine' })).status).toBe(404);
    expect(await db.projects.getBranches()).toHaveLength(1);
    expect(told).toEqual([]);
  });
});

describe('adding a story by hand', () => {
  it('puts it last in its epic\'s backlog with its goal, starting nothing, for whoever works the board', async () => {
    expect(await answered(as(BO).post('/api/branches/b1/stories', { title: ' VAT number ', body: ' On every page ' }))).toEqual({
      status: 201,
      data: { id: 'made-1', ownerId: 'ann', branchId: 'b1', title: 'VAT number', body: 'On every page', status: 'pending', createdAt: 'stamped', updatedAt: 'stamped' },
    });
    expect((await db.projects.getLeaves()).map((leaf) => [leaf.title, leaf.status])).toEqual([['Footer', 'running'], ['VAT number', 'pending']]);
    expect(told).toEqual(['ann']);
  });

  it('keeps a story with no goal as one with none', async () => {
    expect((await as(BO).post('/api/branches/b1/stories', { title: 'Credit notes', body: '  ' })).data).not.toHaveProperty('body');
  });

  it('refuses one with no name or a goal too long, someone whose role does not work the board, and hides another project\'s epic', async () => {
    expect(await answered(as(BO).post('/api/branches/b1/stories', {}))).toEqual({ status: 400, data: { error: 'Give the story a name.' } });
    expect(await answered(as(BO).post('/api/branches/b1/stories', { title: 'x', body: 'y'.repeat(4001) }))).toEqual({ status: 400, data: { error: 'A goal has at most 4000 characters.' } });
    expect(await answered(as(LEE).post('/api/branches/b1/stories', { title: 'Mine' }))).toEqual({ status: 403, data: { error: NO_WORK } });
    expect(await answered(as(CY).post('/api/branches/b1/stories', { title: 'Mine' }))).toEqual({ status: 404, data: { error: 'There is no such epic.' } });
    expect((await as(ANN).post('/api/branches/nope/stories', { title: 'Mine' })).status).toBe(404);
    expect(await db.projects.getLeaves()).toHaveLength(1);
    expect(told).toEqual([]);
  });
});

describe('a story\'s points', () => {
  it('are set, changed and taken away by whoever works the board, touching nothing else of a story being worked', async () => {
    expect(await answered(as(BO).put('/api/leaves/l1/points', { points: 5 }))).toEqual({ status: 200, data: { points: 5 } });
    expect((await db.projects.getLeaves())[0]).toEqual({ id: 'l1', ownerId: 'ann', branchId: 'b1', title: 'Footer', status: 'running', runId: 'run-1', points: 5, createdAt: 't', updatedAt: 't' });
    expect((await as(ANN).put('/api/leaves/l1/points', { points: 0 })).status).toBe(200);
    expect(await pointsOf('l1')).toBe(0);
    expect(await answered(as(BO).put('/api/leaves/l1/points', { points: null }))).toEqual({ status: 200, data: { points: null } });
    expect((await db.projects.getLeaves())[0]).not.toHaveProperty('points');
    expect(told).toEqual(['ann', 'ann', 'ann']);
  });

  it('are a whole number from 0 to 100', async () => {
    for (const points of [-1, 1.5, 101, '3', undefined]) {
      expect(await answered(as(BO).put('/api/leaves/l1/points', { points }))).toEqual({ status: 400, data: { error: 'Points are a whole number from 0 to 100, or none.' } });
    }
    expect(await pointsOf('l1')).toBeUndefined();
  });

  it('are refused while the project uses none, to a role that does not work the board, and hide another project\'s story', async () => {
    expect(await answered(as(LEE).put('/api/leaves/l1/points', { points: 5 }))).toEqual({ status: 403, data: { error: NO_WORK } });
    expect(await answered(as(CY).put('/api/leaves/l1/points', { points: 5 }))).toEqual({ status: 404, data: { error: 'There is no such story.' } });
    expect((await as(ANN).put('/api/leaves/nope/points', { points: 5 })).status).toBe(404);
    await db.projects.saveProjectInfo({ id: 'p1', usesPoints: false });
    expect(await answered(as(BO).put('/api/leaves/l1/points', { points: 5 }))).toEqual({ status: 409, data: { error: 'This project uses no points. Turn them on first.' } });
    expect(await pointsOf('l1')).toBeUndefined();
    expect(told).toEqual([]);
  });
});

describe('whether a project uses points', () => {
  it('is switched by whoever works the board, and the numbers already set stay for when it is on again', async () => {
    await as(BO).put('/api/leaves/l1/points', { points: 3 });
    expect(await answered(as(BO).put('/api/projects/p1/points', { on: false }))).toEqual({ status: 200, data: { on: false } });
    expect((await db.projects.getProjects()).find((project) => project.id === 'p1')?.usesPoints).toBe(false);
    expect(await pointsOf('l1')).toBe(3);
    expect((await as(ANN).put('/api/projects/p1/points', { on: true })).data).toEqual({ on: true });
    expect(told).toEqual(['ann', 'ann', 'ann']);
  });

  it('is refused to a role that does not work the board, for anything but on or off, and hidden for another project', async () => {
    expect(await answered(as(LEE).put('/api/projects/p1/points', { on: false }))).toEqual({ status: 403, data: { error: NO_WORK } });
    expect((await as(CY).put('/api/projects/p1/points', { on: false })).status).toBe(404);
    expect(await answered(as(BO).put('/api/projects/p1/points', { on: 'yes' }))).toEqual({ status: 400, data: { error: 'Say whether points are on: true or false.' } });
    expect((await db.projects.getProjects()).find((project) => project.id === 'p1')?.usesPoints).toBe(true);
    expect(told).toEqual([]);
  });
});
