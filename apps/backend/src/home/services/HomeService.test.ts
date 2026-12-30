import { describe, expect, it } from 'vitest';
import { asPerson } from '../../platform/lib/permissions.js';
import { quietAttention as quiet } from '../testing/quiet.js';
import { HomeService, type HomeDeps } from './HomeService.js';

const approval = (id: string) => ({ id, command: 'ls', createdAt: `then-${id}`, leafId: 'l' });

function home(over: Partial<HomeDeps> = {}) {
  const told: Array<{ ownerId: string; count: number }> = [];
  const service = new HomeService({
    attention: { overview: async () => quiet },
    approvals: { waiting: async () => [] },
    reviews: { waiting: async () => [] },
    releases: { waiting: async () => [] },
    designs: { waiting: async () => [] },
    named: { waiting: async () => [] },
    tell: (ownerId, said) => { told.push({ ownerId, ...said }); },
    now: () => new Date('2026-12-28T10:00:00Z'),
    ...over,
  });
  return { service, told };
}

const dana = asPerson('dana');
const sam = asPerson('sam');

describe('Home, read for one person', () => {
  it('asks every source as the person and answers the lines with their count and when it was read', async () => {
    const asked: string[] = [];
    const { service } = home({
      attention: { overview: async (viewer) => { asked.push(`attention:${viewer.id}`); return quiet; } },
      approvals: { waiting: async (ownerId) => { asked.push(`approvals:${ownerId}`); return [approval('a1')]; } },
      reviews: { waiting: async (ownerId) => { asked.push(`reviews:${ownerId}`); return []; } },
      releases: { waiting: async (ownerId) => { asked.push(`releases:${ownerId}`); return []; } },
      designs: { waiting: async (viewer) => { asked.push(`designs:${viewer.id}`); return []; } },
      named: { waiting: async (viewer) => { asked.push(`named:${viewer.id}`); return []; } },
    });
    const view = await service.view(dana);
    expect(asked.sort()).toEqual(['approvals:dana', 'attention:dana', 'designs:dana', 'named:dana', 'releases:dana', 'reviews:dana']);
    expect(view).toEqual({
      needsYou: { count: 1, lines: [{ id: 'approval:a1', kind: 'approval', approval: approval('a1') }], unread: [] },
      checkedAt: '2026-12-28T10:00:00.000Z',
    });
  });

  it.each([
    ['attention', { attention: { overview: async () => { throw new Error('the clusters did not answer'); } } }, 'what is broken or failed', 'the clusters did not answer', ['approval', 'review']],
    ['approvals', { approvals: { waiting: async () => { throw new Error('mongo is away'); } } }, 'the commands waiting for your yes', 'mongo is away', ['review']],
    ['reviews', { reviews: { waiting: async () => { throw new Error('the board is away'); } } }, 'the stories waiting for your review', 'the board is away', ['approval']],
    ['releases', { releases: { waiting: async () => { throw new Error('the releases are away'); } } }, 'the releases waiting for your yes', 'the releases are away', ['approval', 'review']],
    ['designs', { designs: { waiting: async () => { throw new Error('the designs are away'); } } }, 'the designs waiting for a yes', 'the designs are away', ['approval', 'review']],
    ['named', { named: { waiting: async () => { throw new Error('the talk is away'); } } }, 'the messages that name you', 'the talk is away', ['approval', 'review']],
  ] as const)('names %s as not read when it fails, and still answers what the other sources hold', async (_source, failing, what, why, kinds) => {
    const working: Partial<HomeDeps> = { approvals: { waiting: async () => [approval('a1')] }, reviews: { waiting: async () => [{ leafId: 'l1', title: 'A story', branchId: 'b', treeId: 't', plan: 'Shop', claimedAt: 'then' }] } };
    const { service } = home({ ...working, ...failing });
    const view = await service.view(dana);
    expect(view.needsYou.unread).toEqual([{ what, why }]);
    expect(view.needsYou.lines.map((line) => line.kind)).toEqual(kinds);
    expect(view.needsYou.count).toBe(kinds.length);
  });
});

describe('telling a person that what needs them moved', () => {
  it('tells nobody on the first read, and tells the person their new count when a later read finds a line came or went', async () => {
    let waiting = [approval('a1')];
    const { service, told } = home({ approvals: { waiting: async () => waiting } });
    await service.view(dana);
    expect(told).toEqual([]);
    waiting = [approval('a1'), approval('a2')];
    await service.view(dana);
    expect(told).toEqual([{ ownerId: 'dana', count: 2 }]);
    await service.view(dana);
    expect(told).toEqual([{ ownerId: 'dana', count: 2 }]);
    waiting = [];
    await service.view(dana);
    expect(told).toEqual([{ ownerId: 'dana', count: 2 }, { ownerId: 'dana', count: 0 }]);
  });

  it('tells when one line is replaced by another though the count is the same', async () => {
    let waiting = [approval('a1')];
    const { service, told } = home({ approvals: { waiting: async () => waiting } });
    await service.view(dana);
    waiting = [approval('a2')];
    await service.view(dana);
    expect(told).toEqual([{ ownerId: 'dana', count: 1 }]);
  });

  it('keeps each person\'s own last count, so one person\'s read never tells another', async () => {
    const { service, told } = home({ approvals: { waiting: async (ownerId) => (ownerId === 'dana' ? [approval('a1')] : []) } });
    await service.view(dana);
    await service.view(sam);
    await service.view(dana);
    expect(told).toEqual([]);
  });
});
