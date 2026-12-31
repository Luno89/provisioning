import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { conversationBinding, conversationBound } from './conversation-binding.js';
import { COLLABORATOR_ROLE, type Principal, type ProjectRole } from '../platform/lib/permissions.js';

describe('what a run is told of who is asking in a project\'s channel', () => {
  it('names them by their email, and as someone once another person has that email', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com' } as never);
    await db.projects.saveProjectInfo({ id: 'p1', name: 'shop', ownerId: 'ann' } as never);
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', title: 'shop', messages: [], createdAt: 't', updatedAt: 't' } as never);
    const chat = async (): Promise<string | undefined> => (await conversationBinding(db)('ann', 'channel-p1'))?.chat;
    expect(await chat()).toContain(' ann@example.com is asking you now.');
    await db.accounts.savePersonFromRoot({ id: 'bo', email: 'ann@example.com' }, '2026-12-27T00:00:00.000Z');
    expect(await chat()).toContain(' Someone is asking you now.');
  });

  it('names the collaborator who asks, never the owner in their place', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com' } as never);
    await db.accounts.saveUser({ id: 'bo', email: 'bo@example.com' } as never);
    await db.projects.saveProjectInfo({ id: 'p1', name: 'shop', ownerId: 'ann', roles: [COLLABORATOR_ROLE] } as never);
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', title: 'shop', messages: [], createdAt: 't', updatedAt: 't' } as never);
    const bound = await conversationBinding(db)('ann', 'channel-p1', { kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] });
    expect(bound?.chat).toContain(' bo@example.com is asking you now.');
  });
});

describe('what a run is told of points', () => {
  it('gives the points of the stories in the plan, the epic and the story it is about while the project uses them, and says nothing of points once it does not', async () => {
    const db = memoryDatabase();
    await db.projects.saveProjectInfo({ id: 'p1', name: 'shop', ownerId: 'ann', usesPoints: true } as never);
    await db.projects.saveTree({ id: 't1', ownerId: 'ann', name: 'Shop plan', type: 'software', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
    await db.projects.saveBranch({ id: 'b1', ownerId: 'ann', treeId: 't1', title: 'Invoices', createdAt: 't', updatedAt: 't' });
    await db.projects.saveLeaf({ id: 'l1', ownerId: 'ann', branchId: 'b1', title: 'Footer', status: 'pending', points: 3, createdAt: 't', updatedAt: 't' });
    for (const [id, about] of Object.entries({ tree: { treeId: 't1' }, feature: { branchId: 'b1' }, story: { leafId: 'l1' } })) {
      await db.engine.saveConversation({ id, ownerId: 'ann', ...about, title: id, messages: [], createdAt: 't', updatedAt: 't' } as never);
    }
    const told = async () => Promise.all(['tree', 'feature', 'story'].map(async (about) => (await conversationBinding(db)('ann', about))?.[about]));
    expect(await told()).toEqual([expect.stringContaining('3 points'), expect.stringContaining('3 points'), expect.stringContaining('Points: 3.')]);
    await db.projects.saveProjectInfo({ id: 'p1', usesPoints: false });
    for (const text of await told()) expect(text).not.toMatch(/point/i);
  });
});

describe('what a run is told of a project\'s designs', () => {
  it('names each design of the project it is about with where it stands, in every kind of room, and none of another project', async () => {
    const db = memoryDatabase();
    for (const id of ['p1', 'p2']) {
      await db.projects.saveProjectInfo({ id, name: id, ownerId: 'ann' } as never);
      await db.projects.saveDesign({ id: `d-${id}`, ownerId: 'ann', projectId: id, conversationId: 'c', leafId: 'l1', title: `Look of ${id}`, options: [{ id: 'o1', name: 'Green', versions: [{ number: 1, by: { kind: 'agent', slug: 'koala' }, at: 't', pages: [] }] }], createdAt: 't', updatedAt: 't' });
    }
    await db.projects.setDesignApproval('ann', 'd-p1', { optionId: 'o1', version: 1, by: 'bo', at: 't' });
    await db.projects.saveTree({ id: 't1', ownerId: 'ann', name: 'Shop plan', type: 'software', projectIds: ['p1'], createdAt: 't', updatedAt: 't' });
    await db.projects.saveBranch({ id: 'b1', ownerId: 'ann', treeId: 't1', title: 'Portal', createdAt: 't', updatedAt: 't' });
    await db.projects.saveLeaf({ id: 'l1', ownerId: 'ann', branchId: 'b1', title: 'Colours', status: 'pending', createdAt: 't', updatedAt: 't' });
    for (const [id, about] of Object.entries({ project: { projectId: 'p1' }, tree: { treeId: 't1' }, story: { leafId: 'l1' } })) {
      await db.engine.saveConversation({ id, ownerId: 'ann', ...about, title: id, messages: [], createdAt: 't', updatedAt: 't' } as never);
      const told = (await conversationBinding(db)('ann', id))?.project;
      expect(told, id).toContain('- “Look of p1” (design d-p1) for the story “Colours”: Green (version 1). Approved: Green, version 1.');
      expect(told, id).not.toContain('Look of p2');
    }
  });
});

describe('what a run is told of a project\'s builds, by who is asking', () => {
  const reviewer: ProjectRole = { id: 'reviewer', name: 'Reviewer', actions: ['message', 'ask'] };
  const on = (id: string, share: { as?: string } = {}): Principal => ({ kind: 'person', id, claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', ...share }] });

  const world = async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com' } as never);
    await db.projects.saveProjectInfo({ id: 'p1', name: 'shop', ownerId: 'ann', roles: [COLLABORATOR_ROLE, reviewer] } as never);
    await db.releases.savePipelineRun({ id: 'run-1', projectId: 'p1', commitSha: 'abcdef1234567890', status: 'success', startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:05:00.000Z' } as never);
    await db.projects.saveTree({ id: 't1', ownerId: 'ann', name: 'Shop plan', type: 'software', projectIds: ['p1'], createdAt: 't', updatedAt: 't' } as never);
    await db.engine.saveConversation({ id: 'channel-p1', ownerId: 'ann', kind: 'channel', projectId: 'p1', title: 'shop', messages: [], createdAt: 't', updatedAt: 't' } as never);
    await db.engine.saveConversation({ id: 'plan-chat', ownerId: 'ann', treeId: 't1', projectId: 'p1', title: 'plan', messages: [], createdAt: 't', updatedAt: 't' } as never);
    return conversationBinding(db);
  };

  it('tells of the last build and what is live when the owner asks, or someone whose role sees builds', async () => {
    const bound = await world();
    for (const asker of [undefined, on('bo')]) {
      expect((await bound('ann', 'channel-p1', asker))?.project).toContain('Last build: success, abcdef12');
      expect((await bound('ann', 'plan-chat', asker))?.project).toContain('Last build: success, abcdef12');
    }
  });

  it('says that what it tells is about builds when there is a build or a release to tell of, and not to someone who is told none or for a project with none', async () => {
    const db = memoryDatabase();
    for (const id of ['p1', 'p2']) {
      await db.projects.saveProjectInfo({ id, name: id, ownerId: 'ann', roles: [COLLABORATOR_ROLE, reviewer] } as never);
      await db.projects.saveTree({ id: `t-${id}`, ownerId: 'ann', name: 'Plan', type: 'software', projectIds: [id], createdAt: 't', updatedAt: 't' } as never);
      await db.engine.saveConversation({ id: `channel-${id}`, ownerId: 'ann', kind: 'channel', projectId: id, title: id, messages: [], createdAt: 't', updatedAt: 't' } as never);
      await db.engine.saveConversation({ id: `plan-${id}`, ownerId: 'ann', treeId: `t-${id}`, projectId: id, title: 'plan', messages: [], createdAt: 't', updatedAt: 't' } as never);
    }
    await db.releases.savePipelineRun({ id: 'run-1', projectId: 'p1', commitSha: 'abcdef1234567890', status: 'success', startedAt: '2026-12-01T10:00:00.000Z' } as never);
    const tells = async (chat: string, asker?: Principal) => (await conversationBound(db)('ann', chat, asker))?.aboutBuilds;
    for (const chat of ['channel-p1', 'plan-p1']) expect([await tells(chat), await tells(chat, on('bo')), await tells(chat, on('cy', { as: 'reviewer' }))], chat).toEqual([true, true, false]);
    for (const chat of ['channel-p2', 'plan-p2']) expect(await tells(chat), chat).toBe(false);
    expect(await conversationBound(db)('ann', 'never')).toBeUndefined();
    expect((await conversationBound(db)('ann', 'plan-p1'))?.given).toEqual(await conversationBinding(db)('ann', 'plan-p1'));
  });

  it('names the project and says nothing of its builds, releases or what is live when the one asking has a role without them', async () => {
    const bound = await world();
    const channel = await bound('ann', 'channel-p1', on('cy', { as: 'reviewer' }));
    expect(channel?.project).toBe('Project "shop" (p1).\nIt has no Grove tree yet: a new tree planned in this conversation is linked to it when the person approves the plan.');
    const plan = await bound('ann', 'plan-chat', on('cy', { as: 'reviewer' }));
    expect(plan?.project).toBe('Project "shop" (p1).');
    expect(plan).toMatchObject({ treeId: 't1', projectId: 'p1' });
  });
});
